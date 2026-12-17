import { db, DB_DIR } from '../../../test/support/database';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fork } from 'child_process';
import * as grab from '../grabber';

jest.mock('../patch-axios', () => ({}));
jest.mock('child_process', () => ({ fork: jest.fn() }));
jest.mock('../site-config', () => ({ loadSiteConfig: async () => ({}) }));
jest.mock('epg-grabber', () => ({
    EPGGrabber: class {
        grab(...args: unknown[]) {
            return mockDownload(...args);
        }
    },
    Channel: class {
        constructor(data: object) {
            Object.assign(this, data);
        }
    },
}));
const mockDownload = jest.fn();
const site = 'fixture.test';
const station = { xmltvId: 'test.us', site_id: 'test', lang: 'en' };
const schedule = (_: unknown, date: any) => [
    { start: date.toISOString(), stop: date.add(1, 'day').toISOString(), titles: [{ value: 'Live' }] },
];

beforeAll(async () => {
    const dir = join(DB_DIR, 'iptv-org-epg/sites', site);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, site + '.config.js'), 'module.exports = {}');
    await db.execute(
        "INSERT INTO sources(key,provider,site,label,enabled,grab_capable) VALUES ('fixture','iptv-org','fixture.test','Test',1,1)"
    );
    await db.execute(
        "INSERT INTO epg_source_channels VALUES ('fixture','iptv-org','Test','test.us','en','fixture.test','test')"
    );
});

it('tracks successes and partial failures separately, preserving the successful station', async () => {
    mockDownload.mockImplementationOnce(schedule).mockRejectedValueOnce(new Error('offline'));
    const rows = await grab.grabSiteBatchInProcess(
        site,
        [station, { ...station, xmltvId: 'missing.us' }],
        '1',
        true
    );
    expect(rows[0]).toMatchObject({ success: true, programCount: 1 });
    expect(rows[1]).toMatchObject({ success: false });
    expect(rows[1].missingDates).toHaveLength(1);
    expect((await db.execute("SELECT * FROM epg_programs WHERE channel_id='test.us'")).rows).toMatchObject([
        { title: 'Live' },
    ]);
});

it('cools down failing sites and allows a forced retry with a single channel', async () => {
    await db.execute({
        sql: 'INSERT OR REPLACE INTO site_status(site,failure_count,last_attempt) VALUES (?,4,?)',
        args: [site, Date.now()],
    });
    expect((await grab.grabSiteBatchInProcess(site, [station], '1'))[0].skipped).toBe(true);
    expect(await grab.grabChannelInProcess(station.xmltvId, '1')).toBe(false);
    mockDownload.mockImplementationOnce(schedule);
    expect(await grab.grabChannelInProcess(station.xmltvId, '1', true)).toBe(true);
    mockDownload.mockResolvedValueOnce([]);
    expect(await grab.grabChannelInProcess(station.xmltvId, '1')).toBe(false);
    expect(await grab.grabChannelInProcess('unknown.us', '1')).toBe(false);
    expect(await grab.grabSiteBatchInProcess('no-config', [station], '1')).toMatchObject([
        { success: false },
    ]);
});

it('restores only auto-disabled channels and deduplicates requests', async () => {
    await db.execute(
        "INSERT INTO channels(id, name, matched_epg_id,enabled) VALUES ('a','Test','test.us',0),('b','Other','other.us',0)"
    );
    await grab.recordChannelGrabResult('test.us', false);
    await db.execute("UPDATE channel_grab_status SET auto_disabled=1 WHERE xmltv_id='test.us'");
    expect(await grab.getAutoDisabledChannels()).toMatchObject([{ name: 'Test' }]);
    expect(await grab.reEnableChannels(['test.us', 'test.us', 'other.us'])).toBe(1);
    expect(await grab.getAutoDisabledChannels()).toEqual([]);
    expect((await db.execute("SELECT enabled FROM channels WHERE id='b'")).rows[0].enabled).toBe(0);
});

describe.each(['batch', 'channel'])('%s worker', (kind) => {
    const launch = () =>
        kind === 'batch' ? grab.grabSiteBatch(site, [station], '1') : grab.grabChannel('test.us', '1');
    function child() {
        const proc = Object.assign(new EventEmitter(), { kill: jest.fn() });
        (fork as jest.Mock).mockReturnValueOnce(proc);
        return proc;
    }
    it('returns the worker result and ignores a late exit', async () => {
        const proc = child(),
            pending = launch();
        const results = kind === 'batch' ? [{ xmltvId: 'test.us', success: true }] : true;
        proc.emit('message', { success: true, results });
        proc.emit('exit', 0);
        expect(await pending).toEqual(results);
        expect(grab.activeGrabProcesses.size).toBe(0);
    });
    it('propagates worker failures, crashes and startup errors', async () => {
        for (const [event, data] of [
            ['message', { success: false, error: 'bad config' }],
            ['exit', 1],
            ['error', new Error('spawn failed')],
        ] as const) {
            const proc = child(),
                pending = launch();
            proc.emit(event, data);
            await expect(pending).rejects.toThrow();
            expect(grab.activeGrabProcesses.size).toBe(0);
        }
    });
    it('terminates an unresponsive worker', async () => {
        jest.useFakeTimers();
        try {
            const proc = child(),
                pending = launch();
            const result = expect(pending).rejects.toThrow(/timed out/);
            jest.advanceTimersByTime(600000);
            await result;
            expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
            expect(grab.activeGrabProcesses.size).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });
});
