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
