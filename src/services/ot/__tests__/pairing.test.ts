import express from 'express';
import { createClient } from '@libsql/client';
import { createPublicKey, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, OtConnection } from '../connection';
import { hiddenFromGuests, mountHiddenRecordings } from '../hidden-recordings';
import { fingerprint } from '../installation-key';
import { mountOtPairing } from '../pairing';
import { initViewerStore, mountViewers } from '../viewer-session';

const ISSUER = 'https://ot.test';
const ORIGIN = 'https://tv.example';
const DEVICE = 'urn:ietf:params:oauth:grant-type:device_code';

type Call = { url: string; body: URLSearchParams; headers: Record<string, string> };

function claims(jws: string) {
    const [h, p, s] = jws.split('.');
    return { header: JSON.parse(Buffer.from(h, 'base64url').toString()), payload: JSON.parse(Buffer.from(p, 'base64url').toString()), input: h + '.' + p, sig: s };
}

function memoryStore() {
    const data = new Map<string, string>();
    return { data, get: async (k: string) => data.get(k) ?? null, set: async (k: string, v: string) => void data.set(k, v) };
}

function installation(extra: object = {}) {
    return { token_type: 'tuner_installation', installation: { server_id: 'srv-1', issuer: ISSUER, origin: ORIGIN, listed: false, owner: { handle: 'ada' }, ...extra } };
}

async function harness(
    respond: (call: Call) => { status?: number; body: object } | Promise<{ status?: number; body: object }>,
    env: NodeJS.ProcessEnv = {}
) {
    const dir = mkdtempSync(join(tmpdir(), 'td-pair-'));
    const store = memoryStore();
    const ot = new OtConnection({ env, store, keyFile: join(dir, 'ot-installation.pem') });
    const calls: Call[] = [];
    const sleeps: number[] = [];
    let clock = 1_000_000;
    const fakeFetch = (async (url: string, init: any) => {
        const call = { url, body: new URLSearchParams(String(init?.body ?? '')), headers: init?.headers ?? {} };
        calls.push(call);
        const { status = 200, body } = await respond(call);
        return new Response(status === 204 ? null : JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    const app = express();
    app.use(express.json());
    const pairing = mountOtPairing(app, (_, __, next) => next(), {
        ot,
        dir,
        env: { TD_OT_REGISTRATION_ISSUER: ISSUER, ...env },
        fetch: fakeFetch,
        now: () => clock,
        sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
        },
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const api = (path: string, body?: object) =>
        fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    return {
        ot, store, calls, sleeps, api, base, pairing, app, dir,
        close: () => { server.close(); rmSync(dir, { recursive: true, force: true }); },
    };
}

function checkProof(jws: string, publicKey: string, codeHash?: string) {
    const { header, payload, input, sig } = claims(jws);
    expect(header.alg).toBe('EdDSA');
    expect(payload).toMatchObject({ aud: 'tuner-pair', iss: ISSUER, public_key: publicKey });
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(60);
    expect(Buffer.from(payload.nonce, 'base64url').length).toBeGreaterThanOrEqual(16);
    if (codeHash) expect(payload.code_hash).toBe(codeHash);
    else expect(payload.code_hash).toBeUndefined();
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
    expect(verify(null, Buffer.from(input), key, Buffer.from(sig, 'base64url'))).toBe(true);
    return payload;
}

const startReply = { device_code: 'dev-secret', user_code: 'ABCD2345', verification_uri: ISSUER + '/pair', verification_uri_complete: ISSUER + '/pair?c=ABCD2345', expires_in: 600, interval: 5 };

describe('device pairing', () => {
    test('happy path: pending, slow_down, then connected and live without restart', async () => {
        const replies = [{ status: 400, body: { error: 'authorization_pending' } }, { status: 400, body: { error: 'slow_down' } }, { body: installation() }];
        const h = await harness((call) => (call.url.endsWith('/device/code') ? { body: startReply } : replies.shift()!));
        const app = h.app;
        mountViewers(app, createClient({ url: 'file:' + join(h.dir, 'v.db') }), h.ot, () => false);
        try {
            expect(await (await h.api('/api/viewer/session')).json()).toEqual({ mode: 'standalone' });
            const started = await (await h.api('/api/ot/connect/device', { listed: true, name: 'Den TV', origin: ORIGIN })).json();
            expect(started).toMatchObject({ user_code: 'ABCD2345', verification_uri_complete: startReply.verification_uri_complete, expires_in: 600 });
            const key = (await (await h.api('/api/ot/key')).json()).public_key;
            expect(started.fingerprint).toBe(fingerprint(key));
            expect(started.fingerprint).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/);
            await h.pairing.idle();

            const [start, ...tokens] = h.calls;
            expect(start.url).toBe(ISSUER + '/api/oauth/device/code');
            expect(Object.fromEntries(start.body)).toMatchObject({ client_id: 'tuner-daemon', install: '1', client_name: 'Den TV', origin: ORIGIN, public_key: key, listed: 'true' });
            checkProof(start.body.get('proof')!, key);
            expect(tokens).toHaveLength(3);
            for (const t of tokens) {
                expect(t.url).toBe(ISSUER + '/api/oauth/token');
                expect(t.body.get('grant_type')).toBe(DEVICE);
                expect(t.body.get('device_code')).toBe('dev-secret');
                checkProof(t.body.get('proof')!, key, digest('dev-secret'));
            }
            expect(h.sleeps).toEqual([5000, 5000, 10000]);
            expect(h.ot.get()).toEqual({ issuer: ISSUER, origin: ORIGIN, serverId: 'srv-1', listed: false });
            expect(h.store.data.get('ot.server_id')).toBe('srv-1');
            expect((await (await h.api('/api/ot/connect/status')).json()).status).toBe('connected');
            const session = await (await h.api('/api/viewer/session')).json();
            expect(session).toMatchObject({ mode: 'connected', origin: ORIGIN, serverId: 'srv-1' });
        } finally {
            h.close();
        }
    });

    test.each([
        ['denied', { status: 400, body: { error: 'access_denied' } }, 'access_denied'],
        ['server expired', { status: 400, body: { error: 'expired_token' } }, 'expired'],
    ])('%s ends in error and stores nothing', async (_, reply, reason) => {
        const h = await harness((call) => (call.url.endsWith('/device/code') ? { body: startReply } : reply));
        try {
            await h.api('/api/ot/connect/device', { listed: false });
            await h.pairing.idle();
            expect(await (await h.api('/api/ot/connect/status')).json()).toMatchObject({ status: 'error', reason });
            expect(h.ot.get()).toBeNull();
            expect(h.calls[0].body.has('origin')).toBe(false);
        } finally {
            h.close();
        }
    });

    test('stops polling at local expiry', async () => {
        const h = await harness((call) => (call.url.endsWith('/device/code') ? { body: { ...startReply, expires_in: 12 } } : { status: 400, body: { error: 'authorization_pending' } }));
        try {
            await h.api('/api/ot/connect/device', { listed: false });
            await h.pairing.idle();
            expect((await (await h.api('/api/ot/connect/status')).json()).reason).toBe('expired');
            expect(h.calls.length).toBeLessThanOrEqual(4);
        } finally {
            h.close();
        }
    });

    test('rejects a result that does not match the request', async () => {
        const h = await harness((call) => (call.url.endsWith('/device/code') ? { body: startReply } : { body: installation({ issuer: 'https://evil.test' }) }));
        try {
            await h.api('/api/ot/connect/device', { listed: false });
            await h.pairing.idle();
            expect(h.ot.get()).toBeNull();
        } finally {
            h.close();
        }
    });
});

describe('browser redirect', () => {
    async function begin(h: Awaited<ReturnType<typeof harness>>) {
        const { url } = await (await h.api('/api/ot/connect/redirect', { origin: ORIGIN, listed: false, name: 'Den TV' })).json();
        return new URL(url);
    }

    test('builds the authorize URL and rejects a non-https origin', async () => {
        const h = await harness(() => ({ body: {} }));
        try {
            expect((await h.api('/api/ot/connect/redirect', { origin: 'http://tv.example', listed: false })).status).toBe(400);
            const url = await begin(h);
            const q = url.searchParams;
            expect(url.origin + url.pathname).toBe(ISSUER + '/api/oauth/authorize');
            expect(Object.fromEntries(q)).toMatchObject({ response_type: 'code', client_id: 'tuner-daemon', install: '1', redirect_uri: ORIGIN + '/api/ot/connect/callback', code_challenge_method: 'S256', client_name: 'Den TV', origin: ORIGIN, listed: 'false' });
            checkProof(q.get('proof')!, q.get('public_key')!);
        } finally {
            h.close();
        }
    });

    test('callback exchanges the code with a code_hash proof, connects, and rejects replay', async () => {
        const h = await harness((call) => ({ body: installation() }));
        try {
            const q = (await begin(h)).searchParams;
            const state = q.get('state')!;
            const cb = await fetch(h.base + `/api/ot/connect/callback?code=the-code&state=${state}`, { redirect: 'manual' });
            expect(cb.status).toBe(303);
            expect(cb.headers.get('location')).toBe('/admin/settings?ot=connected');
            const [exchange] = h.calls;
            expect(exchange.url).toBe(ISSUER + '/api/oauth/token');
            expect(Object.fromEntries(exchange.body)).toMatchObject({ grant_type: 'authorization_code', code: 'the-code', redirect_uri: ORIGIN + '/api/ot/connect/callback', client_id: 'tuner-daemon' });
            expect(digest(exchange.body.get('code_verifier')!)).toBe(q.get('code_challenge'));
            checkProof(exchange.body.get('proof')!, q.get('public_key')!, digest('the-code'));
            expect(h.ot.get()?.serverId).toBe('srv-1');
            expect((await (await h.api('/api/ot/connect/status')).json()).status).toBe('connected');
            const replay = await fetch(h.base + `/api/ot/connect/callback?code=the-code&state=${state}`, { redirect: 'manual' });
            expect(replay.headers.get('location')).toBe('/admin/settings?ot=error&reason=invalid_state');
            expect(h.calls).toHaveLength(1);
        } finally {
            h.close();
        }
    });

    test('state mismatch and error returns never reach OT; the real state stays usable only until used', async () => {
        const h = await harness(() => ({ body: installation() }));
        try {
            const state = (await begin(h)).searchParams.get('state')!;
            const bad = await fetch(h.base + '/api/ot/connect/callback?code=x&state=wrong', { redirect: 'manual' });
            expect(bad.headers.get('location')).toBe('/admin/settings?ot=error&reason=invalid_state');
            const denied = await fetch(h.base + `/api/ot/connect/callback?error=access_denied&state=${state}`, { redirect: 'manual' });
            expect(denied.headers.get('location')).toBe('/admin/settings?ot=error&reason=access_denied');
            expect(await (await h.api('/api/ot/connect/status')).json()).toMatchObject({ status: 'error', reason: 'access_denied' });
            expect(h.calls).toHaveLength(0);
            expect(h.ot.get()).toBeNull();
        } finally {
            h.close();
        }
    });
});

describe('environment and disconnect', () => {
    const env = { TD_OT_ISSUER: ISSUER, TD_PUBLIC_ORIGIN: ORIGIN, TD_OT_SERVER_ID: 'env-id', TD_OT_KEY_FILE: '/nonexistent' };

    test('env overrides the database and is read-only', async () => {
        const h = await harness(() => ({ body: {} }), env);
        try {
            await h.store.set('ot.issuer', 'https://other.test');
            await h.store.set('ot.server_id', 'db-id');
            await h.ot.load();
            expect(h.ot.get()?.serverId).toBe('env-id');
            expect(h.ot.managed).toBe(true);
            expect(await (await h.api('/api/ot/connection')).json()).toMatchObject({ connected: true, managed: true, serverId: 'env-id' });
            expect((await h.api('/api/ot/connect/device', { listed: false })).status).toBe(409);
            expect((await h.api('/api/ot/disconnect', {})).status).toBe(409);
        } finally {
            h.close();
        }
    });

    test('database configuration loads on boot', async () => {
        const store = memoryStore();
        for (const [k, v] of Object.entries({ issuer: ISSUER, server_id: 'db-id', origin: '', listed: 'false' })) await store.set('ot.' + k, v);
        const ot = new OtConnection({ store });
        await ot.load();
        expect(ot.get()).toEqual({ issuer: ISSUER, origin: '', serverId: 'db-id', listed: false });
        expect(ot.viewer()).toBeNull();
    });

    test('disconnect calls OT, clears config, and hides viewer recordings from guests', async () => {
        const h = await harness((call) => (call.url.endsWith('/device/code') ? { body: startReply } : call.url.endsWith('/disconnect') ? { status: 204, body: {} } : { body: installation() }));
        const db = createClient({ url: 'file:' + join(h.dir, 'v.db') });
        try {
            await db.batch(["CREATE TABLE scheduled_recordings(id INTEGER PRIMARY KEY, filename TEXT)", "INSERT INTO scheduled_recordings VALUES(1,'mine.mp4'),(2,'admin.mp4')"]);
            await initViewerStore(db);
            await db.execute("INSERT INTO viewer_recordings VALUES(1,'viewer')");
            let marker = false;
            mountHiddenRecordings(h.app, db, hiddenFromGuests(h.ot, () => marker, (req) => req.headers['x-admin'] === '1'));
            h.app.get('/files/recordings/:filename', (_, res) => res.sendStatus(200));
            const get = (name: string, admin = false) => fetch(h.base + '/files/recordings/' + name, { headers: admin ? { 'x-admin': '1' } : {} }).then((r) => r.status);

            await h.api('/api/ot/connect/device', { listed: false, origin: ORIGIN });
            await h.pairing.idle();
            marker = true;
            expect(h.ot.get()).not.toBeNull();
            expect(await get('mine.mp4')).toBe(200);

            const res = await (await h.api('/api/ot/disconnect', {})).json();
            expect(res.success).toBe(true);
            const call = h.calls.find((c) => c.url.endsWith('/api/tuner/v1/disconnect'))!;
            const token = claims(String(call.headers.Authorization).slice(7));
            expect(token.payload).toMatchObject({ aud: 'tuner-admin', iss: 'srv-1' });
            expect(h.ot.get()).toBeNull();
            expect(h.store.data.get('ot.server_id')).toBe('');
            expect(await get('mine.mp4')).toBe(404);
            expect(await get('admin.mp4')).toBe(200);
            expect(await get('mine.mp4', true)).toBe(200);
            expect(await (await h.api('/api/viewer/session')).status).toBe(404); // no viewer routes mounted in this app
        } finally {
            h.close();
        }
    });

    test('disconnect still clears when OT is unreachable', async () => {
        let first = true;
        const h = await harness((call) => {
            if (call.url.endsWith('/device/code')) return { body: startReply };
            if (call.url.endsWith('/disconnect')) throw new Error('offline');
            first = false;
            return { body: installation() };
        });
        try {
            await h.api('/api/ot/connect/device', { listed: false, origin: ORIGIN });
            await h.pairing.idle();
            const res = await (await h.api('/api/ot/disconnect', {})).json();
            expect(res.warning).toBeTruthy();
            expect(h.ot.get()).toBeNull();
            expect(first).toBe(false);
        } finally {
            h.close();
        }
    });
});
