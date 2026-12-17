import { DB_DIR } from '../../../test/support/database';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import AdmZip from 'adm-zip';
import axios from 'axios';
import { createAdapterContext, createProbeContext, registerBuiltInAdapters, getAdapter } from '../sources';
import { loadValidators } from '../sources/fetcher';
import type { SourceDescriptor } from '../sources/descriptor';
import { bundleAdapter, bundleTargetDir } from '../sources/adapters/bundle';
import { scraperRepoAdapter } from '../sources/adapters/scraper-repo';
import { m3uAdapter, toChannelRow } from '../sources/adapters/m3u';
import { xmltvAdapter } from '../sources/adapters/xmltv';

jest.mock('axios', () => ({ get: jest.fn() }));
const get = jest.mocked(axios.get);
const source: SourceDescriptor = {
    id: 'testing',
    kind: 'm3u',
    label: 'Test',
    enabled: true,
    priority: 1,
    provides: ['channels'],
    fetch: { url: 'https://example.org/test' },
};
async function collect<T>(input: AsyncIterable<T>) {
    const rows: T[] = [];
    for await (const row of input) rows.push(row);
    return rows;
}
const playlist =
    '#EXTM3U\n#EXTINF:-1 tvg-id="a" tvg-logo="logo",News\nhttps://example.org/a\n#EXTINF:-1,Sports\nhttps://example.org/b\n';
function respond(data: Buffer | string, stream = false) {
    const body = Buffer.from(data);
    get.mockResolvedValueOnce({
        data: stream ? Readable.from([body]) : body,
        status: 200,
        headers: { etag: 'new' },
    });
}
function unchanged() {
    get.mockResolvedValueOnce({ status: 304, headers: {} });
}

it('commits validators only after a completed import and never while probing', async () => {
    registerBuiltInAdapters();
    registerBuiltInAdapters();
    expect(getAdapter('m3u')).toBe(m3uAdapter);
    const probe = createProbeContext('test');
    respond(playlist);
    const result = await m3uAdapter.probe(source, probe);
    expect(result.counts.channels).toBe(2);
    expect(result.warnings.join()).toContain('1 of 2');
    await probe.commitValidators();
    const ctx = createAdapterContext('test');
    respond(playlist, true);
    expect(await collect(m3uAdapter.fetchLineup!(source, ctx))).toHaveLength(2);
    expect((await loadValidators('test')).etag).toBeNull();
    await ctx.commitValidators();
    expect((await loadValidators('test')).etag).toBe('new');
    unchanged();
    expect(await collect(m3uAdapter.fetchLineup!(source, ctx))).toEqual([]);
    expect(ctx.lastFetchNotModified).toBe(true);
    expect(get.mock.calls.at(-1)?.[1]?.headers).toMatchObject({ 'If-None-Match': 'new' });
    unchanged();
    expect((await m3uAdapter.probe(source, probe)).warnings.join()).toMatch(/no change/);
});

it('filters local playlists by reviewed identity and reports missing metadata', async () => {
    const ctx = createProbeContext('local');
    const local = { ...source, fetch: { url: '/files/local.m3u', includeChannels: ['name:Sports'] } };
    writeFileSync(join(DB_DIR, 'local.m3u'), playlist);
    expect(await collect(m3uAdapter.fetchLineup!(local, ctx))).toMatchObject([{ name: 'Sports' }]);
    expect((await m3uAdapter.probe(local, ctx)).warnings).toHaveLength(2);
    local.fetch.includeChannels = ['id:absent'];
    expect((await m3uAdapter.probe(local, ctx)).ok).toBe(false);
    local.fetch.url = '/files/../outside';
    expect((await m3uAdapter.probe(local, ctx)).error?.message).toMatch(/outside/);
    expect(toChannelRow(null)).toMatchObject({ name: 'Unknown Channel', url: '' });
});

it.each([bundleAdapter, m3uAdapter, xmltvAdapter])('reports missing URL for $kind', async (adapter) => {
    const empty = { ...source, fetch: {} };
    const ctx = createProbeContext('missing');
    expect((await adapter.probe(empty, ctx)).ok).toBe(false);
    if (adapter.fetchLineup) await expect(collect(adapter.fetchLineup(empty, ctx))).rejects.toThrow(/url/);
});

it('inspects archives without publishing and handles wrapped and flat directories', async () => {
    const descriptor: SourceDescriptor = { ...source, kind: 'bundle' };
    const ctx = createAdapterContext('bundle');
    const archive = new AdmZip();
    archive.addFile('wrapped/us.m3u', Buffer.from(playlist));
    respond(archive.toBuffer());
    expect((await bundleAdapter.probe(descriptor, ctx)).counts.channels).toBe(1);
    expect(existsSync(bundleTargetDir(descriptor))).toBe(false);
    respond(archive.toBuffer());
    expect(await collect(bundleAdapter.fetchLineup!(descriptor, ctx))).toHaveLength(2);
    archive.addFile('second.m3u8', Buffer.from(playlist));
    respond(archive.toBuffer());
    expect(await collect(bundleAdapter.fetchLineup!(descriptor, ctx))).toHaveLength(4);
    unchanged();
    expect(await collect(bundleAdapter.fetchLineup!(descriptor, ctx))).toHaveLength(0);
    unchanged();
    expect((await bundleAdapter.probe(descriptor, ctx)).ok).toBe(true);
    respond('bad');
    expect((await bundleAdapter.probe(descriptor, ctx)).ok).toBe(false);
    respond(new AdmZip().toBuffer());
    expect((await bundleAdapter.probe(descriptor, ctx)).warnings.join()).toMatch(/no playlist/i);
    expect(() => bundleTargetDir({ ...descriptor, id: '../bad' })).toThrow(/outside/);
});

it('distinguishes a missing scraper repo, missing station files and a complete catalogue', async () => {
    const descriptor: SourceDescriptor = { ...source, id: 'iptv-org:site', kind: 'scraper-repo' };
    const ctx = createProbeContext('fixture');
    const repo = scraperRepoAdapter;
    expect((await repo.probe(descriptor, ctx)).error?.code).toBe('REPO_MISSING');
    await expect(repo.syncCatalog!(descriptor, ctx)).rejects.toThrow(/downloaded/);
    const sites = join(DB_DIR, 'iptv-org-epg/sites');
    mkdirSync(sites, { recursive: true });
    expect((await repo.syncCatalog!(descriptor, ctx)).warnings).toHaveLength(1);
    expect((await repo.probe(descriptor, ctx)).warnings.length).toBeGreaterThan(0);
    mkdirSync(join(sites, 'site'));
    writeFileSync(
        join(sites, 'site/site.channels.xml'),
        '<channels><channel xmltv_id="a" site="site" site_id="1">News</channel></channels>'
    );
    expect((await repo.probe(descriptor, ctx)).ok).toBe(true);
    expect((await repo.syncCatalog!(descriptor, ctx)).rows).toMatchObject([{ xmltvId: 'a', name: 'News' }]);
    expect(await collect(repo.fetchGuide!(descriptor, [], { days: 1 }, ctx))).toEqual([]);
});

const xml = `<tv><channel id="a"><display-name>News</display-name></channel><channel id="b"><display-name>Local</display-name></channel>
<programme channel="a" start="20990101010000 +0000" stop="20990101020000 +0000"><title>A</title></programme>
<programme channel="b" start="20990101010000 +0000" stop="20990101020000 +0000"><title>B</title></programme></tv>`;
it('uses a fresh sample for XMLTV probing and shares a full feed between catalogue and selected listings', async () => {
    const descriptor: SourceDescriptor = {
        ...source,
        kind: 'xmltv',
        provides: ['guide'],
        coverage: { languages: ['fr'] },
    };
    const ctx = createAdapterContext('guide');
    respond('<tv/>');
    expect((await xmltvAdapter.probe(descriptor, ctx)).warnings).toHaveLength(2);
    respond(xml);
    expect((await xmltvAdapter.probe(descriptor, ctx)).ok).toBe(true);
    respond(xml);
    const listing = await xmltvAdapter.syncCatalog!(descriptor, ctx);
    expect(listing.rows[0]).toMatchObject({ lang: 'fr', xmltvId: 'a' });
    const refs = [{ site: 'site', siteId: 'a', xmltvId: 'a', lang: 'fr' }];
    expect(await collect(xmltvAdapter.fetchGuide!(descriptor, refs, { days: 1 }, ctx))).toMatchObject([
        { title: 'A' },
    ]);
    await ctx.commitValidators();
    expect((await loadValidators('guide')).etag).toBe('new');
    unchanged();
    expect((await xmltvAdapter.probe(descriptor, ctx)).warnings.join()).toMatch(/no change/);
    const mapped = { ...descriptor, fetch: { ...descriptor.fetch, channelMap: { a: 'station' } } };
    const stream = createProbeContext('map');
    respond(xml, true);
    expect(await collect(xmltvAdapter.fetchGuide!(mapped, [], { days: 1 }, stream))).toHaveLength(1);
    const cached = createAdapterContext('guide');
    unchanged();
    expect((await xmltvAdapter.syncCatalog!(mapped, cached)).notModified).toBe(true);
    expect(await collect(xmltvAdapter.fetchGuide!(mapped, [], { days: 1 }, cached))).toEqual([]);
});
