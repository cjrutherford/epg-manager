import { db, DB_DIR } from '../../../test/support/database';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { gzipSync } from 'node:zlib';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import axios from 'axios';
import AdmZip from 'adm-zip';
import { eventBus } from '../../events';
import { updateIptvOrgData } from '../iptv-org';
import { updateIptvOrgPlaylists } from '../iptv-org-playlists';
import { fetchSource, fetchSourceStream, saveValidators, loadValidators } from '../sources/fetcher';

jest.mock('axios', () => ({ get: jest.fn() }));
const get = jest.mocked(axios.get);
function archive(files: Record<string, string>) {
    const zip = new AdmZip();
    for (const [file, content] of Object.entries(files))
        zip.addFile('snapshot/' + file, Buffer.from(content));
    const data = zip.toBuffer();
    get.mockResolvedValueOnce({ headers: { 'content-length': data.length }, data: Readable.from([data]) });
}

it('publishes parsed sites and keeps the last usable catalogue and preferences across an empty refresh', async () => {
    const files = {
        'node_modules/.fixture': '',
        'sites/sample.org/sample.channels.xml':
            '<channels><channel xmltv_id="news.us" site="sample.org" site_id="12" lang="en">News</channel></channels>',
        'sites/empty.org/README': 'empty',
    };
    await db.execute(`INSERT INTO sources
        (key,provider,site,label,kind,provides,grab_capable,imported_rows,last_sync_status,last_sync_at)
        VALUES ('playlist:us','iptv-org','local','US','m3u','channels',0,1561,'success',123)`);
    archive(files);
    await updateIptvOrgData();
    expect((await db.execute("SELECT * FROM sources WHERE site='sample.org'")).rows[0]).toMatchObject({
        kind: 'scraper-repo', provides: 'guide', imported_rows: 1, last_sync_status: 'success',
    });
    expect((await db.execute("SELECT * FROM sources WHERE key='playlist:us'")).rows[0]).toMatchObject({
        imported_rows: 1561, last_sync_status: 'success', last_error: null, last_sync_at: 123,
    });
    const channels = async () =>
        (await db.execute("SELECT * FROM epg_source_channels WHERE site='sample.org'")).rows;
    expect(await channels()).toMatchObject([{ xmltv_id: 'news.us', site_id: '12', name: 'News' }]);
    await db.execute("UPDATE sources SET priority=72,enabled=0 WHERE site='sample.org'");
    archive({ ...files, 'sites/sample.org/sample.channels.xml': '<channels/>' });
    await updateIptvOrgData();
    expect(await channels()).toHaveLength(1);
    expect((await db.execute("SELECT * FROM sources WHERE site='sample.org'")).rows[0]).toMatchObject({
        priority: 72,
        enabled: 0,
    });
    expect(existsSync(join(DB_DIR, 'temp-download.zip'))).toBe(false);
});

it('replaces a playlist archive only after successful extraction', async () => {
    archive({ 'countries/us.m3u': '#EXTM3U' });
    await updateIptvOrgPlaylists();
    get.mockResolvedValueOnce({ headers: {}, data: Readable.from(['bad archive']) });
    await expect(updateIptvOrgPlaylists()).rejects.toThrow();
    expect(readFileSync(join(DB_DIR, 'iptv-org-playlists/countries/us.m3u'), 'utf8')).toBe('#EXTM3U');
    expect(existsSync(join(DB_DIR, 'temp-playlists.zip'))).toBe(false);
});

it('rejects a broken archive stream and cleans up the partial file', async () => {
    const data = Readable.from((async function* () {
        yield Buffer.from('partial');
        throw new Error('connection reset');
    })());
    get.mockResolvedValueOnce({ headers: {}, data });
    await expect(updateIptvOrgPlaylists()).rejects.toThrow('connection reset');
    expect(existsSync(join(DB_DIR, 'temp-playlists.zip'))).toBe(false);
});

it('cancels a stalled download even when no content length was sent', async () => {
    const controller = new AbortController();
    const data = new PassThrough();
    get.mockResolvedValueOnce({ headers: {}, data });
    const pending = updateIptvOrgPlaylists(controller.signal);
    data.write('partial');
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(data.destroyed).toBe(true);
    expect(existsSync(join(DB_DIR, 'temp-playlists.zip'))).toBe(false);
});

it('stops a blocked scraper install and preserves the previous working copy', async () => {
    const current = join(DB_DIR, 'iptv-org-epg');
    mkdirSync(current, { recursive: true });
    writeFileSync(join(current, 'previous'), 'working');
    archive({ 'sites/sample.org/README': 'new' });
    const bin = join(DB_DIR, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    const original = process.env.PATH;
    const controller = new AbortController();
    const onProgress = ({ message }: { message: string }) => {
        if (message.startsWith('Installing IPTV-ORG')) setImmediate(() => controller.abort());
    };
    eventBus.on('progress', onProgress);
    try {
        process.env.PATH = bin + ':' + original;
        await updateIptvOrgData(controller.signal);
        expect(controller.signal.aborted).toBe(true);
        expect(readFileSync(join(current, 'previous'), 'utf8')).toBe('working');
        expect(existsSync(join(DB_DIR, 'temp-extract'))).toBe(false);
    } finally {
        process.env.PATH = original;
        eventBus.off('progress', onProgress);
    }
});

it('honours validators, limits and compression for local files and streams', async () => {
    const path = join(DB_DIR, 'sample.xml.gz');
    writeFileSync(path, gzipSync('listings'));
    const read = await fetchSource(path, { gzip: true });
    expect(read.body?.toString()).toBe('listings');
    expect(await fetchSource(path, { lastModified: read.lastModified })).toMatchObject({ status: 304 });
    await expect(fetchSource(path, { maxBytes: 1 })).rejects.toThrow(/cap/);
    const stream = await fetchSourceStream(path, { gzip: true });
    expect(await text(stream.stream!)).toBe('listings');
    expect(await fetchSourceStream(path, { lastModified: stream.lastModified })).toMatchObject({
        status: 304,
    });
});

it('round trips HTTP validators and decodes both transfer modes', async () => {
    const url = 'https://example.org/schedules.xml.gz';
    const data = gzipSync('listings');
    const headers = { etag: 'abc', 'last-modified': 'yesterday' };
    expect((await loadValidators('sample')).etag).toBeNull();
    get.mockResolvedValueOnce({ status: 200, data, headers });
    const read = await fetchSource(url, { gzip: true });
    expect(read.body?.toString()).toBe('listings');
    await saveValidators('sample', { etag: read.etag!, lastModified: read.lastModified! });
    const validators = await loadValidators('sample');
    expect(validators).toEqual({ etag: 'abc', lastModified: 'yesterday' });
    get.mockResolvedValueOnce({ status: 304, headers }).mockResolvedValueOnce({ status: 304, headers });
    expect((await fetchSource(url, validators)).notModified).toBe(true);
    expect((await fetchSourceStream(url, validators)).notModified).toBe(true);
    get.mockResolvedValueOnce({ status: 200, data: Readable.from([data]), headers });
    const stream = await fetchSourceStream(url, { gzip: true });
    expect(await text(stream.stream!)).toBe('listings');
    get.mockResolvedValueOnce({ status: 200, data, headers });
    await expect(fetchSource(url, { maxBytes: 1 })).rejects.toThrow(/cap/);
});

it('waits for Retry-After, retries a connection reset and stops on a permanent failure', async () => {
    jest.useFakeTimers();
    try {
        const url = 'https://example.org/list';
        get.mockClear()
            .mockRejectedValueOnce({ response: { status: 503, headers: { 'retry-after': '2' } } })
            .mockRejectedValueOnce({ code: 'ECONNRESET' })
            .mockResolvedValueOnce({ status: 200, headers: {}, data: Buffer.from('ok') });
        const pending = fetchSource(url);
        await jest.advanceTimersByTimeAsync(1999);
        expect(get).toHaveBeenCalledTimes(1);
        await jest.runAllTimersAsync();
        expect((await pending).body?.toString()).toBe('ok');
        expect(get).toHaveBeenCalledTimes(3);
        get.mockRejectedValueOnce({ response: { status: 404 } });
        await expect(fetchSource(url)).rejects.toMatchObject({ response: { status: 404 } });
        expect(get).toHaveBeenCalledTimes(4);
    } finally {
        jest.useRealTimers();
    }
});

it('reopens an interrupted gzip guide and commits only the successful validators', async () => {
    const { createAdapterContext } = await import('../sources/index.js');
    const { xmltvAdapter } = await import('../sources/adapters/xmltv.js');
    const ctx = createAdapterContext('interrupted');
    const stream = new PassThrough();
    const body = gzipSync('<tv><channel id="one"><display-name>News</display-name></channel></tv>');
    get.mockClear().mockResolvedValueOnce({status: 200, headers: {etag:'partial'}, data: stream})
        .mockResolvedValueOnce({status: 200, headers: {etag:'complete'}, data: Readable.from([body])});
    const pending = xmltvAdapter.syncCatalog!({
        id: 'interrupted', label: 'News', kind: 'xmltv', provides: ['guide'], enabled: true, priority: 1,
        fetch: {url: 'https://example.org/news.xml.gz', channelMap: {one:'local'}, compression:'gzip'}
    }, ctx);
    stream.once('resume', () => {
        stream.write(body.subarray(0, 12));
        stream.destroy(Object.assign(new Error('reset'), {code:'ECONNRESET'}));
    });
    expect((await pending).rows).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
    expect((await loadValidators('interrupted')).etag).toBeNull();
    await ctx.commitValidators();
    expect((await loadValidators('interrupted')).etag).toBe('complete');
});

it('stops an idle compressed body and propagates timeout to the parser', async () => {
    const stream = new PassThrough();
    get.mockResolvedValueOnce({status: 200, headers: {}, data: stream});
    const result = await fetchSourceStream('https://example.org/idle.gz', {gzip:true,timeoutMs:25});
    await expect(text(result.stream!)).rejects.toMatchObject({code:'ETIMEDOUT'});
    expect(stream.destroyed).toBe(true);
});
