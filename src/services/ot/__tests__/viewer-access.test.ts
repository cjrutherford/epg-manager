import express from 'express';
import { createClient } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { digest } from '../connection';
import { initViewerStore, mountViewers } from '../viewer-session';
import { mountViewerDvr } from '../viewer-dvr';

test('viewer sessions isolate preferences and enforce ownership on both recording routes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-viewer-'));
    const db = createClient({ url: 'file:' + join(dir, 'test.db') });
    const app = express();
    app.use(express.json());
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        await db.batch([
            'CREATE TABLE channels(id TEXT PRIMARY KEY, enabled INTEGER, name TEXT, url TEXT, matched_epg_id TEXT)',
            'CREATE TABLE manual_overrides(channel_id TEXT,epg_id TEXT)',
            "INSERT INTO channels VALUES('one',1,'News','local-source','news.test')",
            "CREATE TABLE scheduled_recordings(id INTEGER PRIMARY KEY AUTOINCREMENT,channel_id TEXT, channel_name TEXT, stream_url TEXT, program_title TEXT, start_time TEXT, end_time TEXT, filename TEXT, status TEXT DEFAULT 'scheduled', file_size INTEGER)",
        ]);
        await initViewerStore(db);
        await initViewerStore(db);
        mountViewers(app, db, { issuer: origin, origin, serverId: 'a', listed: false }, () => false);
        mountViewerDvr(app, db, async () => {});
        app.get(
            ['/api/dvr/stream/:filename', '/files/recordings/:filename', '/files/streams/news/part.ts'],
            (_, res) => res.sendStatus(200)
        );
        const a = randomUUID(),
            b = randomUUID();
        for (const id of [a, b]) {
            await db.execute({
                sql: 'INSERT INTO viewer_sessions VALUES(?,?,?)',
                args: [digest(JSON.stringify([origin, 'a', id])), digest('user' + id), Date.now() + 60000],
            });
        }
        function call(path: string, session: string, body?: object) {
            return fetch(origin + path, {
                method: body ? 'POST' : 'GET',
                headers: { cookie: 'td_viewer=' + session, origin, 'content-type': 'application/json' },
                body: JSON.stringify(body),
                redirect: 'manual',
            });
        }
        expect((await call('/files/streams/news/part.ts', 'unknown')).status).toBe(401);
        const begin = await call('/api/auth/ot/start', a);
        const state = new URL(begin.headers.get('location')!).searchParams.get('state');
        const flow = begin.headers.get('set-cookie')!.split(';')[0];
        const callback = (value: string) =>
            fetch(origin + '/api/auth/ot/callback?code=x&state=' + value, {
                headers: { cookie: flow },
                redirect: 'manual',
            });
        expect((await callback('wrong')).headers.get('location')).toBe('/watch?signin=failed');
        expect((await callback(state!)).headers.get('location')).toBe('/watch?signin=failed');
        await call('/api/channels/favorites', a, { channel_id: 'one' });
        expect(await (await call('/api/channels/favorites', a)).json()).toEqual(['one']);
        expect(await (await call('/api/channels/favorites', b)).json()).toEqual([]);
        const job = {
            channel_id: 'one',
            program_title: 'News',
            stream_url: 'ignored',
            start_time: new Date().toISOString(),
            end_time: new Date(Date.now() + 60000).toISOString(),
        };
        expect((await call('/api/dvr', a, job)).status).toBe(200);
        expect((await call('/api/dvr', a, job)).status).toBe(409);
        expect((await db.execute('SELECT stream_url FROM scheduled_recordings')).rows[0].stream_url).toBe(
            'local-source'
        );
        await db.execute("UPDATE scheduled_recordings SET filename='one.mp4'");
        const share = (allow: boolean) =>
            call('/api/viewer/recordings/1/share', a, { allow, recipient: digest('user' + b) });
        for (const path of ['/files/recordings/one.mp4', '/api/dvr/stream/one.mp4']) {
            expect((await call(path, a)).status).toBe(200);
            expect((await call(path, b)).status).toBe(404);
            await share(true);
            expect((await call(path, b)).status).toBe(200);
            await share(false);
            expect((await call(path, b)).status).toBe(404);
        }
        await call('/api/viewer/logout', a, {});
        expect((await call('/files/streams/news/part.ts', a)).status).toBe(401);
    } finally {
        server.close();
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
