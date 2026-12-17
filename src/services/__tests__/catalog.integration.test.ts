import { db, setSetting } from '../../../test/support/database';
import * as registry from '../sources/registry';
import * as staging from '../sources/staging';
import * as metadata from '../metadata';
import axios from 'axios';

jest.mock('axios', () => ({ get: jest.fn() }));
const get = jest.mocked(axios.get);

it('imports a catalogue once, publishes staged rows and preserves them after an empty refresh', async () => {
    const source = {
        id: 'sample',
        kind: 'xmltv',
        label: 'Sample',
        provides: ['guide'],
        enabled: true,
        priority: 5,
        fetch: { url: 'https://example.org/guide.xml' },
    };
    const summary = await registry.importSources([source, source, {}]);
    expect(summary).toMatchObject({ added: 1, skipped: 1 });
    expect(summary.errors).toHaveLength(1);
    expect(await registry.getSourceDescriptor('sample')).toMatchObject({ label: 'Sample' });
    expect(await registry.exportSources()).toContainEqual(expect.objectContaining({ id: 'sample' }));
    expect(await registry.setSourceEnabled('sample', false)).toBe(true);
    expect(await registry.setSourcePriority('sample', 9)).toBe(true);
    await staging.beginStaging('sample');
    const row = { name: 'Sports', xmltvId: 'sport.us', lang: 'en', site: 'example.org', siteId: '123' };
    await staging.stageRows('sample', 'sample', [row]);
    expect(await staging.commitStaging('sample')).toMatchObject({ swapped: true, staged: 1 });
    expect(await staging.commitStaging('sample')).toMatchObject({ swapped: false, previousRows: 1 });
    await registry.recordSourceSync('sample', { status: 'success', rows: 1 });
    await registry.recordSourceSync('sample', { status: 'failed', error: 'Connection lost' });
    expect(await registry.listSources()).toContainEqual(
        expect.objectContaining({
            key: 'sample',
            enabled: false,
            priority: 9,
            lastSyncStatus: 'failed',
            lastError: 'Connection lost',
        })
    );
    await staging.stageRows('sample', 'sample', [row]);
    expect(await staging.clearAllStaging()).toBe(1);
    await db.execute("INSERT INTO epg_programs (source,title) VALUES ('sample','Sports')");
    expect(await registry.removeSource('sample')).toMatchObject({ removed: true });
    expect(await registry.getSourceDescriptor('sample')).toBeNull();
    expect(await registry.removeSource('sample')).toMatchObject({ removed: false });
    expect((await db.execute("SELECT * FROM epg_programs WHERE source='sample'")).rows).toHaveLength(0);
});

it('reconciles playlist additions and removals without requiring a restart', async () => {
    const urls = ['https://example.org/live.m3u', 'https://example.org/news.m3u'];
    const playlists = async () => (await registry.listSources()).filter((s) => s.key.startsWith('playlist:'));
    await registry.syncPlaylistSources(urls);
    expect(await playlists()).toHaveLength(2);
    await registry.syncPlaylistSources([urls[0]]);
    expect(await playlists()).toHaveLength(1);
    await registry.syncPlaylistSources([]);
    expect(await playlists()).toHaveLength(0);
});

it('enriches listings with manual overrides, caches hits and misses and supports refresh', async () => {
    const show = { id: 17, genres: ['Comedy'], rating: { average: 8.2 } };
    get.mockImplementation(async (_, config) => {
        if (config?.params.q === 'unknown') throw { response: { status: 404 } };
        return { data: show };
    });
    await setSetting('metadata_enrichment_enabled', 'false');
    expect(await metadata.isEnrichmentEnabled()).toBe(false);
    await db.execute(
        "INSERT INTO metadata_overrides (title_normalized,tvmaze_id,genres) VALUES ('local',23,'Drama')"
    );
    for (const title of ['Local', 'Sitcom', 'Unknown', 'X']) {
        await db.execute({
            sql: "INSERT INTO epg_programs (channel_id,title,enriched,start,stop) VALUES ('tv',?,0,?,'20300102000000 +0000')",
            args: [title, title],
        });
    }
    expect((await metadata.enrichProgramsWithMetadata()).enriched).toBe(0);
    await setSetting('metadata_enrichment_enabled', 'true');
    expect((await metadata.enrichProgramsWithMetadata()).enriched).toBe(2);
    expect(await metadata.getEnrichmentStats()).toMatchObject({
        cachedShows: 2,
        enrichedPrograms: 4,
        pendingPrograms: 0,
    });
    const listings = (await db.execute('SELECT title,category FROM epg_programs')).rows;
    expect(listings).toContainEqual(expect.objectContaining({ title: 'Local', category: 'Drama' }));
    expect(listings).toContainEqual(expect.objectContaining({ title: 'Sitcom', category: 'Comedy' }));
    await db.execute('UPDATE epg_programs SET enriched=0');
    await metadata.enrichProgramsWithMetadata('tv');
    expect(get).toHaveBeenCalledTimes(2);
    expect((await metadata.enrichProgramsWithMetadata()).totalPrograms).toBe(0);
    await setSetting('metadata_enrichment_enabled', 'false');
    await metadata.refreshImdbData();
    expect(await metadata.getEnrichmentStats()).toMatchObject({ cachedShows: 0, pendingPrograms: 4 });
});

it('distinguishes lookup failures from missing titles', async () => {
    get.mockResolvedValueOnce({ data: [{ show: { id: 4 } }] }).mockRejectedValue(new Error('offline'));
    expect(await metadata.searchTVMazeShows('query')).toEqual([{ id: 4 }]);
    expect(await metadata.searchTVMazeShows('query')).toEqual([]);
    await expect(metadata.searchTVMaze('query')).rejects.toThrow('offline');
});
