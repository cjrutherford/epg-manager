import { db, setSetting } from '../../../test/support/database';
import { EventEmitter } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'child_process';
import * as dvr from '../../recorder';

jest.mock('child_process', () => ({ spawn: jest.fn() }));
const run = spawn as jest.Mock;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const time = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
const file = dvr.getRecordingFilePath;

async function book(name: string, status = 'scheduled', start = -1, end = 60, channel = 'one') {
    const r = await db.execute({
        sql: `INSERT INTO scheduled_recordings(channel_id,program_title,start_time,end_time,stream_url,status,filename)
            VALUES (?,?,?,?,'https://old.invalid',?,?)`,
        args: [channel, name, time(start), time(end), status, name + '.mp4'],
    });
    return Number(r.lastInsertRowid);
}
async function read(id: number) {
    return (await db.execute({ sql: 'SELECT * FROM scheduled_recordings WHERE id=?', args: [id] })).rows[0];
}
function encoder() {
    const proc = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: jest.fn() });
    run.mockReturnValueOnce(proc);
    return proc;
}

beforeAll(async () => {
    await setSetting('dvr_min_free_gb', '0.00001');
    await db.execute(
        "INSERT INTO channels(id,name,url,enabled) VALUES ('one','One','https://new.invalid',1),('two','Two','https://two.invalid',0)"
    );
});

it('recovers partial files on restart, concatenates in a separate process and explains missing data', async () => {
    const single = await book('single', 'recording');
    const multi = await book('multi', 'recording');
    const lost = await book('lost', 'recording');
    writeFileSync(file('single.mp4.part1'), 'single');
    for (const n of [1, 2]) writeFileSync(file('multi.mp4.part' + n), 'part');
    run.mockImplementationOnce((_, args: string[]) => {
        const child = new EventEmitter();
        expect(args).toContain('concat');
        writeFileSync(args[args.length - 1], 'partpart');
        setImmediate(() => child.emit('close', 0));
        return child;
    });
    await dvr.cleanupStaleRecordings();
    expect(await read(single)).toMatchObject({ status: 'completed', file_size: 6 });
    expect(await read(multi)).toMatchObject({ status: 'completed', file_size: 8 });
    expect(existsSync(file('multi.mp4.part2'))).toBe(false);
    expect(await read(lost)).toMatchObject({
        status: 'failed',
        error_message: expect.stringMatching(/restarted|stopped/),
    });
});

it('handles late starts, expired windows and disabled channels without capturing the wrong stream', async () => {
    const missed = await book('expired', 'scheduled', -120, -90);
    const future = await book('future', 'scheduled', 60, 90);
    const disabled = await book('disabled', 'scheduled', -1, 60, 'two');
    const active = await book('late');
    const child = encoder();
    const countBefore = run.mock.calls.length;
    await Promise.all([dvr.checkScheduledRecordings(), dvr.checkScheduledRecordings()]);
    expect(run.mock.calls).toHaveLength(countBefore + 1);
    expect(run.mock.calls.at(-1)[1]).not.toContain('-http_persistent');
    expect((await read(active)).status).toBe('recording');
    expect((await read(missed)).status).toBe('missed');
    expect((await read(future)).status).toBe('scheduled');
    expect((await read(disabled)).error_message).toMatch(/disabled/);
    expect(run.mock.calls.at(-1)[1]).toContain('https://new.invalid');
    writeFileSync(file('late.mp4.part1'), 'clip');
    await dvr.stopRecording(active);
    expect(child.kill).toHaveBeenCalledWith('SIGINT');
    child.emit('close', 255);
    await turn();
    expect(await read(active)).toMatchObject({ status: 'completed', file_size: 4 });
});

it('rejects expired or low-space starts before launching ffmpeg', async () => {
    const expired = await book('old', 'scheduled', -120, -90);
    const full = await book('full');
    await setSetting('dvr_min_free_gb', '999999999');
    try {
        await dvr.startRecording(expired);
        await dvr.startRecording(full);
        await turn();
        expect((await read(expired)).status).toBe('missed');
        expect((await read(full)).error_message).toMatch(/free space/);
    } finally {
        await setSetting('dvr_min_free_gb', '0.00001');
    }
});

it.each([true, false])('handles permanent provider rejection and partial capture (%s)', async (captured) => {
    const name = 'denied' + captured;
    const id = await book(name);
    const child = encoder();
    await dvr.startRecording(id);
    await turn();
    if (captured) writeFileSync(file(name + '.mp4.part1'), 'kept');
    child.stderr.emit('data', Buffer.from('HTTP error 403 Forbidden'));
    child.emit('close', 1);
    await turn();
    expect((await read(id)).status).toBe(captured ? 'completed' : 'failed');
    expect((await read(id)).error_message).toBeTruthy();
});

it('cancels a capture, deletes parts and ignores a late exit', async () => {
    const id = await book('cancel');
    const child = encoder();
    await dvr.startRecording(id);
    await turn();
    const part = file('cancel.mp4.part1');
    writeFileSync(part, 'cancel');
    await dvr.cancelRecording(id);
    child.emit('close', 255);
    await turn();
    expect(await read(id)).toBeUndefined();
    expect(existsSync(part)).toBe(false);
});

it('prunes old completed files only when retention is enabled', async () => {
    const id = await book('prune', 'completed', -90000, -80000);
    const path = file('prune.mp4');
    writeFileSync(path, 'old');
    await setSetting('dvr_retention_mode', 'off');
    expect(await dvr.applyRetentionPolicy()).toBe(0);
    await setSetting('dvr_retention_mode', 'age');
    expect(await dvr.applyRetentionPolicy()).toBe(1);
    expect(existsSync(path)).toBe(false);
    expect(await read(id)).toBeUndefined();
    expect(dvr.getVolumeUsage().totalBytes).toBeGreaterThan(0);
});

it('follows manual guide mappings and does not schedule disabled channels or duplicate listings', async () => {
    await db.execute("INSERT INTO manual_overrides(channel_id,epg_id) VALUES ('one','manual')");
    await db.execute(
        "INSERT INTO dvr_series_rules(channel_id,series_title,scope) VALUES ('one','Series','guide')"
    );
    for (const id of ['manual', 'two'])
        await db.execute({
            sql: "INSERT INTO epg_programs(channel_id,title,start,stop,sub_title,episode_num,icon) VALUES (?,'Series',?,?,'Pilot','S01E01','poster')",
            args: [id, time(90), time(120)],
        });
    expect(await dvr.autoScheduleSeriesRules()).toBe(1);
    expect(await dvr.autoScheduleSeriesRules()).toBe(0);
    expect(
        (await db.execute("SELECT * FROM scheduled_recordings WHERE program_title='Series'")).rows
    ).toMatchObject([
        {
            channel_id: 'one',
            channel_name: 'One',
            stream_url: 'https://new.invalid',
            thumbnail: 'poster',
            sub_title: 'Pilot',
        },
    ]);
});

it('starts one scheduler and drains an active process before shutdown', async () => {
    dvr.startRecordingScheduler();
    dvr.startRecordingScheduler();
    await turn();
    dvr.stopRecordingScheduler();
    const id = await book('drain');
    const child = encoder();
    child.kill.mockImplementation(() => child.emit('close', 255));
    await dvr.startRecording(id);
    await turn();
    writeFileSync(file('drain.mp4.part1'), 'partial');
    expect(await dvr.drainRecordings()).toEqual({ drained: 1, timedOut: false });
    expect((await read(id)).status).toBe('completed');
    expect(await dvr.drainRecordings()).toEqual({ drained: 0, timedOut: false });
});
