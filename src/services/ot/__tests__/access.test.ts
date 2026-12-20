import express from 'express';
import { createClient } from '@libsql/client';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, originLabel, OtConnection, validName } from '../connection';
import { loadOrCreateKey } from '../installation-key';
import { RateLimiter, reportInstallation, streamStart } from '../access';
import { StreamManager } from '../../stream';
import { initViewerStore, mountViewers } from '../viewer-session';

const SERVER = 'srv';

function memoryStore() {
    const data = new Map<string, string>();
    return { data, get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v) };
}

async function harness(extraEnv: NodeJS.ProcessEnv = {}, respond: (url: string, init: any) => Response = () => Response.json({ ok: true })) {
    const dir = mkdtempSync(join(tmpdir(), 'td-access-'));
    const db = createClient({ url: 'file:' + join(dir, 'test.db') });
    await initViewerStore(db);
    loadOrCreateKey(dir);
    const app = express();
    app.use(express.json());
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const store = memoryStore();
    const ot = new OtConnection({
        env: { TD_OT_ISSUER: origin, TD_OT_SERVER_ID: SERVER, TD_PUBLIC_ORIGIN: origin, TD_OT_KEY_FILE: join(dir, 'ot-installation.pem'), ...extraEnv },
        store,
    });
    const sent: { url: string; init: any }[] = [];
    const fake = (async (url: string, init: any) => {
        sent.push({ url, init });
        return respond(url, init);
    }) as unknown as typeof fetch;
    mountViewers(app, db, ot, (req) => req.headers['x-admin'] === '1', { fetch: fake, anonymousStreams: 2 });
    for (const path of ['/api/guide', '/api/dvr', '/api/viewer/state/history', '/playlist.m3u', '/epg.xml', '/files/streams/x/index.m3u8', '/files/streams/x/seg.ts', '/api/channel/x/stream', '/files/recordings/a.mp4', '/api/viewer/activity'])
        app.all(path, (_, res) => res.sendStatus(200));
    const login = async (name: string) => {
        const token = 'token-' + name;
        const viewer = digest('user-' + name);
        await db.execute({ sql: 'INSERT INTO viewer_sessions VALUES(?,?,?)', args: [digest(JSON.stringify([origin, SERVER, token])), viewer, Date.now() + 60000] });
        return { viewer, call: (path: string, init: any = {}) => call(path, { ...init, headers: { cookie: 'td_viewer=' + token, ...init.headers } }) };
    };
    const call = (path: string, init: any = {}) =>
        fetch(origin + path, { ...init, headers: { origin, 'content-type': 'application/json', ...init.headers } });
    const admin = (path: string, init: any = {}) => call(path, { ...init, headers: { 'x-admin': '1', ...init.headers } });
    return {
        ot, db, origin, call, admin, login, store, sent, dir,
        close: () => {
            server.close();
            db.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}

const status = async (r: Promise<Response>) => (await r).status;

describe('access gate', () => {
    test('members (default): anonymous is refused everywhere, any signed-in viewer is allowed', async () => {
        const h = await harness();
        try {
            expect(h.ot.access()).toBe('members');
            expect(await status(h.call('/api/guide'))).toBe(401);
            expect(await status(h.call('/playlist.m3u'))).toBe(401);
            const a = await h.login('a');
            expect(await status(a.call('/api/guide'))).toBe(200);
            expect(await status(a.call('/api/dvr'))).toBe(200);
            expect((await (await h.call('/api/viewer/session')).json()).access).toBe('members');
        } finally {
            h.close();
        }
    });

    test('public: anonymous may use read-only watch routes only', async () => {
        const h = await harness({ TD_OT_ACCESS: 'public' });
        try {
            for (const path of ['/api/guide', '/playlist.m3u', '/epg.xml', '/files/streams/x/seg.ts', '/api/channel/x/stream'])
                expect(await status(h.call(path))).toBe(200);
            for (const path of ['/api/dvr', '/files/recordings/a.mp4', '/api/viewer/state/history'])
                expect(await status(h.call(path))).toBe(401);
            expect(await status(h.call('/api/guide', { method: 'POST', body: '{}' }))).toBe(401);
            expect(await status(h.call('/api/viewer/activity', { method: 'POST', body: '{}' }))).toBe(401);
            const session = await (await h.call('/api/viewer/session')).json();
            expect(session).toMatchObject({ access: 'public', authenticated: false });
            const a = await h.login('a');
            expect(await status(a.call('/api/dvr'))).toBe(200);
            // Anonymous playback never yields a chat proof, signed-in playback is unchanged.
            expect(await status(h.call('/api/viewer/playback-proof', { method: 'POST', body: '{"channel":"x"}' }))).toBe(401);
        } finally {
            h.close();
        }
    });

    test('a manifest counts as a start only when no encoder is running', () => {
        expect(streamStart({ path: '/api/channel/x/stream' }, () => true)).toBe(true);
        expect(streamStart({ path: '/files/streams/x/index.m3u8' }, () => true)).toBe(false);
        expect(streamStart({ path: '/files/streams/x/index.m3u8' }, () => false)).toBe(true);
        expect(streamStart({ path: '/files/streams/x/seg.ts' }, () => false)).toBe(false);
    });

    test('public: anonymous stream starts are rate limited per IP, segments are not', async () => {
        const h = await harness({ TD_OT_ACCESS: 'public' });
        try {
            // Manifest refreshes of a channel that is already playing are not starts.
            const running = jest.spyOn(StreamManager, 'isActive').mockReturnValue(true);
            for (let i = 0; i < 50; i++) expect(await status(h.call('/files/streams/x/index.m3u8'))).toBe(200);
            running.mockRestore();
            expect(await status(h.call('/api/channel/x/stream'))).toBe(200);
            expect(await status(h.call('/api/channel/x/stream'))).toBe(200);
            const limited = await h.call('/api/channel/x/stream');
            expect(limited.status).toBe(429);
            expect(limited.headers.get('retry-after')).toBeTruthy();
            expect(await status(h.call('/files/streams/x/seg.ts'))).toBe(200);
            const a = await h.login('a');
            expect(await status(a.call('/files/streams/x/index.m3u8'))).toBe(200);
        } finally {
            h.close();
        }
    });

    test('private: unknown viewers become pending, approval and denial are honoured, owner is always allowed', async () => {
        const h = await harness({ TD_OT_ACCESS: 'private' });
        try {
            h.ot.ownerId = 'owner-sub';
            const a = await h.login('a');
            const denied = await a.call('/api/guide');
            expect(denied.status).toBe(403);
            expect(await denied.json()).toMatchObject({ error: 'access_pending' });
            expect(await status(h.call('/api/guide'))).toBe(401);
            expect((await (await a.call('/api/viewer/session')).json()).approval).toBe('pending');
            const listed = await (await h.admin('/api/ot/access/viewers')).json();
            expect(listed).toEqual([expect.objectContaining({ viewer: a.viewer, status: 'pending' })]);
            expect(await status(h.call('/api/ot/access/viewers'))).toBe(401);

            await h.admin('/api/ot/access/viewers/' + a.viewer, { method: 'POST', body: JSON.stringify({ status: 'approved' }) });
            expect(await status(a.call('/api/guide'))).toBe(200);
            await h.admin('/api/ot/access/viewers/' + a.viewer, { method: 'POST', body: JSON.stringify({ status: 'denied' }) });
            const again = await a.call('/api/guide');
            expect(again.status).toBe(403);
            expect(await again.json()).toMatchObject({ status: 'denied' });
            await h.admin('/api/ot/access/viewers/' + a.viewer, { method: 'DELETE' });
            expect((await (await h.admin('/api/ot/access/viewers')).json()).length).toBe(0);

            // Owner: matched by the OT account id, no approval row needed.
            const ownerViewer = digest(JSON.stringify([h.origin, SERVER, 'owner-sub']));
            await h.db.execute({ sql: 'INSERT INTO viewer_sessions VALUES(?,?,?)', args: [digest(JSON.stringify([h.origin, SERVER, 'owner-token'])), ownerViewer, Date.now() + 60000] });
            const owner = await fetch(h.origin + '/api/dvr', { headers: { cookie: 'td_viewer=owner-token' } });
            expect(owner.status).toBe(200);
        } finally {
            h.close();
        }
    });

    test('admin passes at every level', async () => {
        for (const level of ['private', 'members', 'public']) {
            const h = await harness({ TD_OT_ACCESS: level });
            try {
                expect(await status(h.admin('/api/dvr'))).toBe(200);
            } finally {
                h.close();
            }
        }
    });
});

describe('settings and installation sync', () => {
    test('access hot-applies, validates, is stored, and reports to OT', async () => {
        const h = await harness();
        try {
            expect(await status(h.call('/api/ot/access'))).toBe(401);
            expect(await status(h.admin('/api/ot/access', { method: 'PUT', body: JSON.stringify({ access: 'bogus' }) }))).toBe(400);
            const put = await h.admin('/api/ot/access', { method: 'PUT', body: JSON.stringify({ access: 'public', name: ' teevee ' }) });
            expect(await put.json()).toMatchObject({ access: 'public', name: 'teevee', report: 'ok' });
            expect(h.store.data.get('ot.access')).toBe('public');
            expect(await status(h.call('/api/guide'))).toBe(200);
            const sent = h.sent[0];
            expect(sent.url).toBe(h.origin + '/api/tuner/v1/installation');
            expect(JSON.parse(sent.init.body)).toEqual({ access: 'public', name: 'teevee' });
            const jwt = sent.init.headers.Authorization.replace('Bearer ', '').split('.')[1];
            expect(JSON.parse(Buffer.from(jwt, 'base64url').toString())).toMatchObject({ aud: 'tuner-admin', iss: SERVER });
            expect(await status(h.admin('/api/ot/access', { method: 'PUT', body: JSON.stringify({ name: 'x'.repeat(61) }) }))).toBe(400);
        } finally {
            h.close();
        }
    });

    test('TD_OT_ACCESS overrides and locks the stored setting', async () => {
        const h = await harness({ TD_OT_ACCESS: 'private' });
        try {
            const state = await (await h.admin('/api/ot/access')).json();
            expect(state).toMatchObject({ access: 'private', locked: true });
            expect(await status(h.admin('/api/ot/access', { method: 'PUT', body: JSON.stringify({ access: 'public' }) }))).toBe(409);
            expect(h.ot.access()).toBe('private');
        } finally {
            h.close();
        }
    });

    test('a 404 from OT is kept locally and flagged as unsupported', async () => {
        const h = await harness({}, () => new Response('{}', { status: 404 }));
        try {
            const res = await h.admin('/api/ot/access', { method: 'PUT', body: JSON.stringify({ access: 'public' }) });
            expect(res.status).toBe(200);
            expect(await res.json()).toMatchObject({ access: 'public', report: 'unsupported' });
            expect(h.ot.access()).toBe('public');
        } finally {
            h.close();
        }
    });

    test('reportInstallation sends only provided fields and survives network failure', async () => {
        const h = await harness({}, () => {
            throw new Error('down');
        });
        try {
            expect(await reportInstallation(h.ot, { access: 'private' }, (async () => { throw new Error('down'); }) as any)).toBe('failed');
            expect(await reportInstallation(new OtConnection())).toBe('skipped');
        } finally {
            h.close();
        }
    });

    test('server name defaults to the first label of the origin, never the host name', () => {
        expect(originLabel('https://teevee.example.org')).toBe('teevee');
        expect(originLabel('https://192.168.1.4')).toBe('');
        expect(originLabel('')).toBe('');
        expect(validName('  ')).toBeUndefined();
        const ot = new OtConnection({ env: { TD_OT_ISSUER: 'https://ot.test', TD_OT_SERVER_ID: 'a', TD_PUBLIC_ORIGIN: 'https://teevee.example.org' } });
        expect(ot.name()).toBe('teevee');
    });

    test('custom name wins and persists across load', async () => {
        const store = memoryStore();
        const ot = new OtConnection({ store });
        await ot.setName('Living room');
        await ot.setAccess('private');
        const fresh = new OtConnection({ store });
        await fresh.load();
        expect(fresh.name()).toBe('Living room');
        expect(fresh.access()).toBe('private');
    });

    test('RateLimiter resets after its window', () => {
        let t = 0;
        const limiter = new RateLimiter(1, 1000, () => t);
        expect(limiter.hit('a')).toBe(0);
        expect(limiter.hit('a')).toBeGreaterThan(0);
        t = 1001;
        expect(limiter.hit('a')).toBe(0);
    });
});
