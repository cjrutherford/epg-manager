import { createClient } from '@libsql/client';
import { generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { installationSigner, mountPlaybackProof } from '../playback-proof';

test('only recent successful segment reads authorize a signed room proof for that session and channel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-proof-'));
    const file = join(dir, 'key.pem');
    const db = createClient({ url: 'file:' + join(dir, 'proof.db') });
    const app = express();
    const server = app.listen(0, '127.0.0.1');
    const previous = process.env.TD_OT_KEY_FILE;
    try {
        await once(server, 'listening');
        const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
        const format = { type: 'pkcs8', format: 'pem' } as const;
        writeFileSync(file, generateKeyPairSync('x25519').privateKey.export(format));
        expect(() => installationSigner(file, 'tv')).toThrow('Ed25519');
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        writeFileSync(file, privateKey.export(format));
        process.env.TD_OT_KEY_FILE = file;
        app.use(express.json(), (req, res, next) => {
            res.locals.hash = req.header('session');
            if (res.locals.hash) res.locals.viewer = 'alice';
            next();
        });
        const active = mountPlaybackProof(app, db, { origin, issuer: origin, serverId: 'tv', listed: false });
        app.get('/files/streams/:id/:segment', (req, res) => res.sendStatus(Number(req.query.status)));
        const read = (status: number, segment = '1.ts', session = 'a') =>
            fetch(origin + '/files/streams/news/' + segment + '?status=' + status, { headers: { session } });
        const proof = (channel: unknown, session = 'a') =>
            fetch(origin + '/api/viewer/playback-proof', {
                method: 'POST',
                headers: { session, 'Content-Type': 'application/json' },
                body: JSON.stringify({ channel }),
            });
        await read(200, 'index.m3u8');
        await read(404);
        await read(200, '1.ts', '');
        expect((await proof('news')).status).toBe(403);
        await read(206);
        expect(active('a', 'news')).toBe(true);
        expect((await proof('news', 'b')).status).toBe(403);
        expect((await proof('news', '')).status).toBe(403);
        expect((await proof('sports')).status).toBe(403);
        expect((await proof(123)).status).toBe(403);
        expect((await proof('news')).status).toBe(503);
        await db.batch([
            'CREATE TABLE channels(id TEXT, enabled INTEGER, matched_epg_id TEXT)',
            'CREATE TABLE manual_overrides(channel_id TEXT, epg_id TEXT)',
            'CREATE TABLE epg_programs(channel_id TEXT, start TEXT, stop TEXT)',
        ]);
        expect((await proof('news')).status).toBe(404);
        await db.execute("INSERT INTO channels VALUES('news',1,NULL)");
        await read(200, '2.ts', 'b');
        const result = await proof('news', 'b');
        const token = ((await result.json()) as { proof: string }).proof;
        const [header, payload, signature] = token.split('.');
        expect(
            verify(null, Buffer.from(header + '.' + payload), publicKey, Buffer.from(signature, 'base64url'))
        ).toBe(true);
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
        expect(claims).toMatchObject({
            aud: 'tuner-room',
            iss: 'tv',
            session: 'b',
            channel: 'news',
            viewer: 'alice',
            start: null,
            stop: null,
        });
        expect(claims.exp - claims.iat).toBe(30);
        jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);
        expect(active('b', 'news')).toBe(false);
    } finally {
        jest.restoreAllMocks();
        if (previous === undefined) delete process.env.TD_OT_KEY_FILE;
        else process.env.TD_OT_KEY_FILE = previous;
        server.close();
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
