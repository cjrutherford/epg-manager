import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';

jest.mock('../../db', () => ({ DB_DIR: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'stream-stall-')) }));
jest.mock('../../events', () => ({ emitLog: jest.fn() }));
jest.mock('child_process', () => ({ spawn: jest.fn() }));

jest.useFakeTimers();
const { StreamManager } = require('../stream') as typeof import('../stream');
const { spawn } = require('child_process');
const { DB_DIR } = require('../../db');

afterAll(() => {
    StreamManager.stopAll();
    fs.rmSync(DB_DIR, {recursive:true, force:true});
    jest.useRealTimers();
});

it('restarts a frozen playlist despite keepalives and ignores late exits from the replaced encoder', async () => {
    const encoders: any[] = [];
    spawn.mockImplementation(() => {
        const encoder = Object.assign(new EventEmitter(), {kill:jest.fn(), exitCode:null});
        encoders.push(encoder);
        const dir = path.join(StreamManager.streamsDir, 'news');
        fs.writeFileSync(path.join(dir, 'index0.ts'), 'segment');
        fs.writeFileSync(path.join(dir, 'index.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:4\n');
        return encoder;
    });
    const tune = () => StreamManager.startStream('news', 'https://example.org/live');
    await tune();
    const manifest = path.join(StreamManager.streamsDir, 'news', 'index.m3u8');
    const age = (seconds: number) => fs.utimesSync(manifest, new Date(), new Date(Date.now() - seconds * 1000));
    age(20);
    await tune();
    expect(encoders).toHaveLength(1);
    age(45);
    StreamManager.keepAlive('news');
    await tune();
    expect(encoders[0].kill).toHaveBeenCalledWith('SIGKILL');
    encoders[0].emit('close');
    await tune();
    expect(encoders).toHaveLength(2);
    fs.writeFileSync(manifest, '#EXTM3U\n#EXT-X-TARGETDURATION:15\n');
    age(45);
    StreamManager.cleanup();
    expect(encoders[1].kill).not.toHaveBeenCalled();
    age(65);
    StreamManager.cleanup();
    expect(encoders[1].kill).toHaveBeenCalled();
});

it('isolates pending viewers from a replacement and shares the new encoder', async () => {
    const encoder = () => Object.assign(new EventEmitter(), {kill:jest.fn(), exitCode:null});
    const first = encoder(), second = encoder();
    spawn.mockClear().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const tune = () => StreamManager.startStream('sports', 'https://example.org/live');
    const waiting = expect(tune()).rejects.toThrow('replaced');
    first.emit('close');
    const viewers = [tune(), tune()];
    const dir = path.join(StreamManager.streamsDir, 'sports');
    fs.writeFileSync(path.join(dir, 'index0.ts'), 'segment');
    fs.writeFileSync(path.join(dir, 'index.m3u8'), '#EXTM3U\n');
    await jest.advanceTimersByTimeAsync(500);
    await waiting;
    expect(await Promise.all(viewers)).toEqual(Array(2).fill('/files/streams/sports/index.m3u8'));
    expect(second.kill).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(2);
});

it('rejects unsafe stream directories before spawning', async () => {
    for (const id of ['..', '.', '../channel', 'a/b', 'a\\b', '']) {
        await expect(StreamManager.startStream(id, 'https://example.org')).rejects.toThrow('Invalid stream ID');
    }
});

it('uses HLS input options only for playlists and retries transient HTTP failures on both formats', async () => {
    spawn.mockClear().mockImplementation((_cmd: string, args: string[]) => {
        const manifest = args[args.length - 1];
        fs.writeFileSync(path.join(path.dirname(manifest), 'index0.ts'), 'segment');
        fs.writeFileSync(manifest, '#EXTM3U\n');
        return Object.assign(new EventEmitter(), {kill:jest.fn(), exitCode:null});
    });
    await StreamManager.startStream('transport', 'http://example.org/stream.ts');
    await StreamManager.startStream('playlist', 'http://example.org/stream.m3u8?token=fixture');
    const [direct, playlist] = spawn.mock.calls.map((call: any[]) => call[1]);
    expect(direct).not.toContain('-http_persistent');
    expect(playlist).toContain('-http_persistent');
    for (const args of [direct, playlist]) {
        expect(args[args.indexOf('-reconnect_on_http_error') + 1]).toBe('429,5xx');
        expect(args[args.indexOf('-hls_flags') + 1]).toContain('omit_endlist');
    }
});
