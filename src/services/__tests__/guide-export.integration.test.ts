import { db, DB_DIR } from '../../../test/support/database';
import * as jobs from '../../job';
import { eventBus } from '../../events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import axios from 'axios';
import { processEpg, generatePlaylistAndEpg, buildLocalPlaylist, cleanupEpgData } from '../epg';

jest.mock('axios', () => jest.fn());
jest.mock('../iptv-org', () => ({ updateIptvOrgData: jest.fn() }));

const guide = `<tv>
<channel id="news"><display-name>News Network</display-name><icon src="station"/></channel>
<channel id="other"><display-name>Other</display-name></channel>
<programme channel="news" start="20990101000000 +0000" stop="20990101010000 +0000">
<title>Nightly</title><sub-title>Review</sub-title><desc>Roundup</desc><category>News</category>
<category>Local</category><episode-num system="onscreen">S01E01</episode-num>
<rating><value>G</value></rating><icon src="poster"/></programme>
<programme channel="news" start="20990101010000 +0000" stop="20990101020000 +0000"><title>Next</title></programme>
</tv>`;

it('imports local and compressed listings, matches channels and exports a consistent XMLTV and M3U pair', async () => {
    await db.execute(`INSERT INTO channels(id,name,tvg_id,url,channel_number,enabled,tvg_logo,group_title) VALUES
        ('a','Station','news','https://example.org/a',1,1,'logo','Local'),
        ('b','News Network',NULL,'https://example.org/b',2,1,NULL,NULL),
        ('c','Different','other','https://example.org/c',3,1,NULL,NULL),
        ('d','Unlisted','unknown','https://example.org/d',4,1,NULL,NULL),
        ('e','Disabled','news','https://example.org/e',5,0,NULL,NULL)`);
    await db.execute("INSERT INTO manual_overrides(channel_id,epg_id) VALUES ('c','news')");
    const local = join(DB_DIR, 'fixture.xml');
    writeFileSync(local, guide);
    expect(await processEpg([local], { skipJob: true, skipIptvUpdate: true })).toMatchObject({ news: 2 });
    const compressed = gzipSync(guide);
    (axios as unknown as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
        headers: { 'content-length': compressed.length },
        data: Readable.from([compressed]),
    });
    expect(
        await processEpg(['https://example.org/broken', 'https://example.org/feed.xml.gz'], {
            skipJob: true,
            skipMatching: true,
        })
    ).toMatchObject({ news: 2 });
    const stats = await generatePlaylistAndEpg();
    expect(stats.playlistCount).toBe(3);
    const playlist = readFileSync(join(DB_DIR, 'playlist.m3u'), 'utf8');
    expect(playlist).toContain('tvg-chno="1"');
    expect(playlist).toContain('https://example.org/c');
    expect(playlist).not.toMatch(/Disabled|Unlisted/);
    // Public/viewer copy: same channels, but only this server's stream endpoint.
    const publicList = await buildLocalPlaylist('https://tv.example');
    expect(publicList.match(/#EXTINF/g)).toHaveLength(3);
    expect(publicList).toContain('https://tv.example/api/channel/a/stream\n');
    expect(publicList).toContain('tvg-chno="1"');
    expect(publicList).not.toContain('example.org');
    const xml = readFileSync(join(DB_DIR, 'epg.xml'), 'utf8');
    expect(gunzipSync(readFileSync(join(DB_DIR, 'epg.xml.gz'))).toString()).toBe(xml);
    expect(xml.match(/<channel id="news"/g)).toHaveLength(1);
    expect(xml).toContain('<sub-title>Review</sub-title>');
    expect(xml).toContain('S01E01');
    expect(xml.match(/<programme /g)).toHaveLength(stats.epgPrograms);
});

it('removes expired and orphan listings but retains active feed data for rematching', async () => {
    await db.execute(
        "INSERT INTO sources(key,provider,site,label,enabled) VALUES ('keep','fixture','test','Test',1)"
    );
    await db.execute(`INSERT INTO epg_programs(channel_id,source,start,stop,title) VALUES
        ('orphan','gone','20990101000000 +0000','20990101010000 +0000','Gone'),
        ('unmatched','keep','20990101000000 +0000','20990101010000 +0000','Keep'),
        ('expired','keep','20010101000000 +0000','20010101010000 +0000','Past')`);
    expect(await cleanupEpgData()).toMatchObject({ expiredRemoved: 1, orphanedRemoved: 1 });
    expect(await cleanupEpgData()).toMatchObject({ expiredRemoved: 0, orphanedRemoved: 0 });
    expect((await db.execute("SELECT title FROM epg_programs WHERE source='keep'")).rows).toMatchObject([
        { title: 'Keep' },
    ]);
});

it('persists progress, cancellation and completion across job state reloads', async () => {
    const id = await jobs.startJob('grab');
    eventBus.emit('progress', { phase: 'grab', current: 4, total: 10 });
    await jobs.requestJobCancel();
    expect(jobs.getJobStatus()).toMatchObject({ running: true, cancelRequested: true });
    const stats = {
        channelsProcessed: 1,
        programsProcessed: 4,
        channelsMatched: 1,
        totalChannels: 1,
        filesGenerated: ['epg.xml'],
        customGrabCount: 1,
    };
    await jobs.completeJob(stats);
    jobs.currentJob.stats = null;
    jobs.currentJob.progress = null;
    await jobs.loadLastJobStateOnBoot();
    expect(jobs.getJobStatus()).toMatchObject({
        id,
        running: false,
        stats,
        progress: { grab: { current: 4 } },
    });
});

it('runs queued work after a failing job and respects removal of waiting jobs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    jobs.registerJobRunner('grab', async () => {
        await gate;
        throw Error('offline');
    });
    const next = jest.fn(async () => {});
    jobs.registerJobRunner('rebuild', next);
    jobs.requestJob('grab');
    expect(jobs.currentQueuedJob()?.kind).toBe('grab');
    jobs.requestJob('rebuild');
    const [waiting] = jobs.getJobStatus().queuedJobs!;
    expect(jobs.cancelQueuedJob(waiting.id)?.kind).toBe('rebuild');
    jobs.requestJob('guide_refresh');
    expect(jobs.clearJobQueue()).toHaveLength(1);
    jobs.requestJob('rebuild');
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledTimes(1);
    expect(jobs.currentQueuedJob()).toBeNull();
});
