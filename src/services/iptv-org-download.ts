import axios from 'axios';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { emitLog, emitProgress } from '../events';

export async function downloadArchive(url: string, path: string, phase: 'playlist' | 'metadata', cancel?: AbortSignal) {
    const label = phase === 'playlist' ? 'IPTV-ORG playlists' : 'IPTV-ORG metadata';
    const deadline = AbortSignal.timeout(5 * 60_000);
    const signal = cancel ? AbortSignal.any([cancel, deadline]) : deadline;
    let received = 0;
    let total = 0;
    const report = () => {
        const size = (received / 1048576).toFixed(1);
        const message = received ? `Downloading ${label} (${size} MB)` : `Waiting for ${label} download...`;
        emitProgress(message, total ? received : 0, total || 1, phase);
        emitLog(message);
    };
    report();
    const timer = setInterval(report, 10_000);
    try {
        const response = await axios.get(url, { responseType: 'stream', timeout: 120_000, signal });
        total = Number(response.headers['content-length']) || 0;
        // A truncated response can close without ever finishing the file writer.
        const writing = pipeline(response.data, createWriteStream(path), { signal });
        response.data.on('data', (chunk: Buffer) => { received += chunk.length; });
        await writing;
        emitProgress(`Extracting ${label}...`, 0, 1, phase);
    } catch (error) {
        if (deadline.aborted) throw new Error(`${label} download timed out after 5 minutes`);
        throw error;
    } finally {
        clearInterval(timer);
    }
}
