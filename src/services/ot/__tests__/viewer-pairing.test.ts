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

async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'td-pair-'));
    const db = createClient({ url: 'file:' + join(dir, 'test.db') });
    const app = express();
    app.use(express.json());
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    await db.batch([
        'CREATE TABLE channels(id TEXT PRIMARY KEY, enabled INTEGER, name TEXT, url TEXT, matched_epg_id TEXT)',
        'CREATE TABLE manual_overrides(channel_id TEXT,epg_id TEXT)',
        "INSERT INTO channels VALUES('one',1,'News','local-source','news.test')",
        "CREATE TABLE scheduled_recordings(id INTEGER PRIMARY KEY AUTOINCREMENT,channel_id TEXT, channel_name TEXT, stream_url TEXT, program_title TEXT, start_time TEXT, end_time TEXT, filename TEXT, status TEXT DEFAULT 'scheduled', file_size INTEGER)",
    ]);
    await initViewerStore(db);
    const cancelled: number[] = [],
        stopped: number[] = [];
    mountViewers(app, db, { issuer: origin, origin, serverId: 'a', listed: false }, () => false);
    mountViewerDvr(app, db, async () => {}, {
        cancel: async (id) => {
            cancelled.push(id);
            await db.execute({ sql: 'DELETE FROM scheduled_recordings WHERE id=?', args: [id] });
        },
        stop: async (id) => {
            stopped.push(id);
        },
    });
    const session = async (user: string) => {
        const id = randomUUID();
        await db.execute({
            sql: 'INSERT INTO viewer_sessions VALUES(?,?,?)',
            args: [digest(JSON.stringify([origin, 'a', id])), digest(user), Date.now() + 60000],
        });
        return id;
    };
    const post = (path: string, body: object, headers: Record<string, string> = {}, method = 'POST') =>
        fetch(origin + path, {
            method,
            headers: { 'content-type': 'application/json', ...headers },
            body: method === 'DELETE' ? undefined : JSON.stringify(body),
        });
    const cleanup = () => {
        server.close();
        db.close();
        rmSync(dir, { recursive: true, force: true });
    };
    return { db, origin, session, post, cleanup, cancelled, stopped };
}

test('device pairing: start, approve, poll, expiry and single use', async () => {
    const t = await setup();
    try {
        const start = await (await t.post('/api/viewer/pair/start', {})).json();
        expect(start.user_code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
        expect(start.verify_url).toBe(t.origin + '/watch/link');
        expect(start.expires_in).toBe(600);
        expect(start.interval).toBe(5);
        const stored = JSON.stringify((await t.db.execute('SELECT * FROM viewer_pairs')).rows);
        expect(stored).not.toContain(start.device_code);
        expect(stored).not.toContain(start.user_code.replace('-', ''));

        const poll = async () => (await t.post('/api/viewer/pair/poll', { device_code: start.device_code })).json();
        expect((await poll()).status).toBe('pending');

        const cookie = await t.session('alice');
        const browser = { cookie: 'td_viewer=' + cookie, origin: t.origin };
        // Anonymous approval is rejected.
        expect((await t.post('/api/viewer/pair/approve', { user_code: start.user_code })).status).toBe(401);
        expect((await t.post('/api/viewer/pair/approve', { user_code: 'AAAA-AAAA' }, browser)).status).toBe(404);
        // Lower case and missing dash are tolerated.
        const ok = await t.post('/api/viewer/pair/approve', { user_code: start.user_code.toLowerCase().replace('-', '') }, browser);
        expect(ok.status).toBe(200);
        // Single use approval.
        expect((await t.post('/api/viewer/pair/approve', { user_code: start.user_code }, browser)).status).toBe(404);

        const done = await poll();
        expect(done.status).toBe('approved');
        expect(typeof done.session_token).toBe('string');
        const rows = await t.db.execute({
            sql: 'SELECT viewer,expires FROM viewer_sessions WHERE hash=?',
            args: [digest(JSON.stringify([t.origin, 'a', done.session_token]))],
        });
        expect(rows.rows[0].viewer).toBe(digest('alice'));
        expect(Number(rows.rows[0].expires) - Date.now()).toBeGreaterThan(23 * 3600000);
        // Consumed: a second poll cannot redeem it again.
        expect((await poll()).status).toBe('expired');

        // Header token acts as the viewer, and cookie-less POST needs no origin.
        const me = await (await fetch(t.origin + '/api/viewer/session', { headers: { 'x-viewer-session': done.session_token } })).json();
        expect(me.authenticated).toBe(true);
        expect(me.viewer).toBe(digest('alice'));
        // Logout revokes the header token.
        expect((await t.post('/api/viewer/logout', {}, { 'x-viewer-session': done.session_token })).status).toBe(204);
        const after = await fetch(t.origin + '/api/viewer/session', { headers: { 'x-viewer-session': done.session_token } });
        expect((await after.json()).authenticated).toBe(false);

        // Expired codes are rejected.
        const old = await (await t.post('/api/viewer/pair/start', {})).json();
        await t.db.execute('UPDATE viewer_pairs SET expires=1');
        expect((await t.post('/api/viewer/pair/approve', { user_code: old.user_code }, browser)).status).toBe(404);
        expect((await t.post('/api/viewer/pair/poll', { device_code: old.device_code })).status).toBe(200);
        const again = await (await t.post('/api/viewer/pair/poll', { device_code: old.device_code })).json();
        expect(again.status).toBe('expired');
        expect((await t.post('/api/viewer/pair/poll', {})).status).toBe(400);
    } finally {
        t.cleanup();
    }
});

test('CSRF guard still blocks cookie POSTs without a matching origin', async () => {
    const t = await setup();
    try {
        const cookie = await t.session('alice');
        const start = await (await t.post('/api/viewer/pair/start', {})).json();
        const headers = { cookie: 'td_viewer=' + cookie };
        expect((await t.post('/api/viewer/pair/approve', { user_code: start.user_code }, headers)).status).toBe(403);
        expect(
            (await t.post('/api/viewer/pair/approve', { user_code: start.user_code }, { ...headers, origin: 'http://evil.test' })).status
        ).toBe(403);
        expect((await t.post('/api/viewer/logout', {}, headers)).status).toBe(403);
    } finally {
        t.cleanup();
    }
});

test('viewers cancel only their own recordings', async () => {
    const t = await setup();
    try {
        const a = await t.session('alice'),
            b = await t.session('bob');
        const as = (s: string) => ({ cookie: 'td_viewer=' + s, origin: t.origin });
        const job = (offset: number) => ({
            channel_id: 'one',
            program_title: 'News',
            start_time: new Date(Date.now() + offset).toISOString(),
            end_time: new Date(Date.now() + offset + 60000).toISOString(),
        });
        expect((await t.post('/api/dvr', job(1000), as(a))).status).toBe(200);
        expect((await t.post('/api/dvr', job(900000), as(a))).status).toBe(200);
        const del = (id: number, s: string) => t.post('/api/viewer/recordings/' + id, {}, as(s), 'DELETE');
        expect((await del(1, b)).status).toBe(404);
        expect((await del(99, a)).status).toBe(404);
        expect(t.cancelled).toEqual([]);
        expect((await del(1, a)).status).toBe(200);
        expect(t.cancelled).toEqual([1]);
        await t.db.execute("UPDATE scheduled_recordings SET status='recording' WHERE id=2");
        expect((await del(2, b)).status).toBe(404);
        expect((await del(2, a)).status).toBe(200);
        expect(t.stopped).toEqual([2]);
        await t.db.execute("UPDATE scheduled_recordings SET status='completed' WHERE id=2");
        expect((await del(2, a)).status).toBe(409);
        expect((await t.post('/api/viewer/recordings/2', {}, {}, 'DELETE')).status).toBe(401);
    } finally {
        t.cleanup();
    }
});
