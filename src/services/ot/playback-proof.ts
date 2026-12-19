import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Client } from '@libsql/client';
import type { Express } from 'express';
import type { Connection } from './connection';

export function installationSigner(file: string, serverId: string) {
    const key = createPrivateKey(readFileSync(file));
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 installation key');
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: serverId })).toString(
        'base64url'
    );
    return (audience: string, data: object) => {
        const iat = Math.floor(Date.now() / 1000);
        const payload = { ...data, iss: serverId, aud: audience, iat, exp: iat + 30, jti: randomUUID() };
        const input = header + '.' + Buffer.from(JSON.stringify(payload)).toString('base64url');
        return input + '.' + sign(null, Buffer.from(input), key).toString('base64url');
    };
}

// Only successful media reads count as evidence. A keepalive alone cannot admit a viewer.
export function mountPlaybackProof(
    app: Express,
    db: Client,
    config: Connection,
    keyFile = process.env.TD_OT_KEY_FILE
) {
    const seen = new Map<string, number>();
    let signer: ReturnType<typeof installationSigner> | null = null;
    try {
        if (keyFile) signer = installationSigner(keyFile, config.serverId);
    } catch {
        // An unreadable key only disables chat proofs.
    }
    app.get('/files/streams/:id/:segment', (req, res, next) => {
        if (res.locals.viewer && req.params.segment.endsWith('.ts')) {
            const key = JSON.stringify([res.locals.hash, req.params.id]);
            res.once('finish', () => {
                if (res.statusCode === 200 || res.statusCode === 206) seen.set(key, Date.now() + 30000);
            });
        }
        next();
    });
    const prune = setInterval(() => {
        for (const [key, end] of seen) if (end <= Date.now()) seen.delete(key);
    }, 30000);
    prune.unref();
    function active(session: string, channel: string) {
        return (seen.get(JSON.stringify([session, channel])) || 0) > Date.now();
    }
    app.post('/api/viewer/playback-proof', async (req, res) => {
        const { viewer, hash } = res.locals;
        const channel = req.body.channel;
        if (!signer || !viewer || typeof channel !== 'string' || !active(hash, channel))
            return res.sendStatus(403);
        try {
            const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + ' +0000';
            const data = await db.execute({
                sql: `SELECT p.start, p.stop FROM channels c
                LEFT JOIN manual_overrides m ON m.channel_id=c.id
                LEFT JOIN epg_programs p ON p.channel_id=COALESCE(m.epg_id,c.matched_epg_id)
                AND p.start<=? AND p.stop>? WHERE c.id=? AND c.enabled=1 ORDER BY p.start DESC LIMIT 1`,
                args: [stamp, stamp, channel],
            });
            if (!data.rows.length) return res.sendStatus(404);
            const { start, stop } = data.rows[0];
            res.json({ proof: signer('tuner-room', { viewer, channel, start, stop, session: hash }) });
        } catch {
            res.sendStatus(503);
        }
    });
    return active;
}
