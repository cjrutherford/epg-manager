import { createClient } from '@libsql/client';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { digest } from '../connection';
import { initViewerStore, mountViewers } from '../viewer-session';
import { mountRegistration } from '../registration';

test('one-time OT sign-in binds the browser and installation, survives issuer outage and expires locally', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-oauth-'));
    const db = createClient({ url: 'file:' + join(dir, 'test.db') });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const app = express();
    app.use(express.json(), express.urlencoded({ extended: false }));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        await initViewerStore(db);
        let challenge = '';
        let available = true;
        app.post('/api/oauth/token', (req, res) => {
            if (
                !available ||
                !challenge ||
                req.body.code !== 'accepted' ||
                digest(req.body.code_verifier) !== challenge
            )
                return res.sendStatus(403);
            const iat = Math.floor(Date.now() / 1000);
            const claims = {
                iss: origin,
                sub: 'alice',
                aud: 'tuner-daemon',
                client_id: 'tuner-daemon',
                server_id: 'example',
                consent: true,
                sync_generation: 'first',
                iat,
                exp: iat + 60,
            };
            const data = [{ kid: 'ot', alg: 'EdDSA', typ: 'JWT' }, claims]
                .map((v) => Buffer.from(JSON.stringify(v)).toString('base64url'))
                .join('.');
            res.json({
                scope: 'tuner-daemon',
                access_token: data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url'),
            });
        });
        app.get('/api/oauth/jwks.json', (_, res) =>
            res.json({
                keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'ot', use: 'sig', alg: 'EdDSA' }],
            })
        );
        mountRegistration(app, (_, __, next) => next(), dir, null);
        mountViewers(app, db, { issuer: origin, origin, serverId: 'example', listed: false }, () => false);
        app.get('/api/guide', (_, res) => res.json({ ok: true }));
        const registration = await fetch(origin + '/api/ot/registration', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ origin: 'https://tv.example', listed: false }),
        });
        const registrationUrl = new URL(((await registration.json()) as { url: string }).url);
        const proof = await fetch(
            origin + '/api/ot/registration/' + registrationUrl.searchParams.get('challenge')
        );
        expect(await proof.json()).toMatchObject({ listed: false, publicKey: { crv: 'Ed25519' } });
        const start = await fetch(origin + '/api/auth/ot/start?channel=live', { redirect: 'manual' });
        const url = new URL(start.headers.get('location')!);
        challenge = url.searchParams.get('code_challenge')!;
        const callback =
            origin + '/api/auth/ot/callback?code=accepted&state=' + url.searchParams.get('state');
        const headers = { cookie: start.headers.get('set-cookie')!.split(';')[0] };
        const signed = await fetch(callback, { redirect: 'manual', headers });
        expect(signed.headers.get('location')).toBe('/watch?channel=live');
        expect((await fetch(callback, { redirect: 'manual', headers })).headers.get('location')).toBe(
            '/watch?signin=failed'
        );
        const session = signed.headers.getSetCookie().find((h) => h.startsWith('td_viewer='))!;
        expect(session).toContain('HttpOnly');
        available = false;
        const guide = () => fetch(origin + '/api/guide', { headers: { cookie: session.split(';')[0] } });
        expect((await guide()).status).toBe(200);
        const viewerHeaders = { cookie: session.split(';')[0], origin, 'Content-Type': 'application/json' };
        const post = (path: string, body: object, source = origin) =>
            fetch(origin + '/api/viewer/' + path, {
                method: 'POST',
                headers: { ...viewerHeaders, origin: source },
                body: JSON.stringify(body),
            });
        const episode = { item: 'episode-1', title: 'Pilot' };
        expect((await post('state/history', episode, 'https://other.example')).status).toBe(403);
        for (const [kind, value] of Object.entries({
            history: {},
            progress: { seconds: 0, resolves: ['revision-1', 'revision-2'] },
            reminder: { active: false, at: 123 },
        })) {
            const path = 'state/' + kind;
            expect((await post(path, { ...episode, ...value })).status).toBe(204);
            const read = await fetch(origin + '/api/viewer/' + path, { headers: viewerHeaders });
            expect(await read.json()).toMatchObject([
                { item: episode.item, value: { title: 'Pilot', ...value } },
            ]);
        }
        for (const invalid of [
            { item: null },
            { item: '' },
            { item: 'x'.repeat(513) },
            { title: false },
            { title: 'x'.repeat(301) },
            { seconds: -1 },
            { seconds: '10' },
            { resolves: 'id' },
            { resolves: [1] },
        ]) {
            expect((await post('state/progress', { ...episode, seconds: 5, ...invalid })).status).toBe(400);
        }
        expect((await post('state/progress', { ...episode, seconds: 5 })).status).toBe(204);
        expect((await post('state/reminder', { ...episode, active: true, at: 0.5 })).status).toBe(400);
        expect((await post('state/reminder', { ...episode, at: 1 })).status).toBe(400);
        expect((await post('state/unknown', episode)).status).toBe(400);
        for (const invalid of [{}, { player: 'bad id' }, { player: 'web', channel: 1 }]) {
            expect((await post('activity', invalid)).status).toBe(400);
        }
        // A keepalive without media reads must never count as a viewer.
        for (const channel of ['news', null]) {
            const activity = await post('activity', { player: 'web', channel });
            expect(await activity.json()).toEqual({});
        }
        await db.execute('UPDATE viewer_sessions SET expires=0');
        expect((await guide()).status).toBe(401);
        expect((await db.execute('SELECT generation FROM viewer_grants')).rows[0].generation).toBe('first');
    } finally {
        server.close();
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
