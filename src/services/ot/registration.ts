import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Express, RequestHandler } from 'express';
import { Connection, nonce } from './connection';

export function mountRegistration(
    app: Express,
    admin: RequestHandler,
    dir: string,
    current: Connection | null
) {
    const issuer =
        current?.issuer || process.env.TD_OT_REGISTRATION_ISSUER || 'https://optimistic-tanuki.com';
    let challenge:
        | {
              id: string;
              origin: string;
              listed: boolean;
              expires: number;
              publicKey: object;
              signature: string;
          }
        | undefined;
    app.get('/api/ot/installation', admin, (_, res) => {
        res.set('Cache-Control', 'no-store').json({
            issuer,
            connected: !!current,
            serverId: current?.serverId,
            listed: current?.listed,
        });
    });
    app.post('/api/ot/registration', admin, (req, res) => {
        if (current) return res.sendStatus(409);
        try {
            const origin = new URL(req.body.origin);
            if (
                origin.origin !== req.body.origin ||
                origin.protocol !== 'https:' ||
                new URL(issuer).origin !== issuer ||
                new URL(issuer).protocol !== 'https:' ||
                typeof req.body.listed !== 'boolean'
            )
                return res.sendStatus(400);
            const path = join(dir, 'ot-installation.pem');
            if (!existsSync(path)) {
                const key = generateKeyPairSync('ed25519').privateKey.export({
                    format: 'pem',
                    type: 'pkcs8',
                });
                writeFileSync(path, key, { flag: 'wx', mode: 0o600 });
            }
            const key = readFileSync(path);
            const publicKey = createPublicKey(key).export({ format: 'jwk' });
            const id = nonce(),
                expires = Date.now() + 600000;
            const data = JSON.stringify([issuer, origin.origin, id, req.body.listed, expires]);
            challenge = {
                id,
                expires,
                origin: origin.origin,
                listed: req.body.listed,
                publicKey,
                signature: sign(null, Buffer.from(data), key).toString('base64url'),
            };
            const params = new URLSearchParams({ origin: origin.origin, challenge: id });
            res.set('Cache-Control', 'no-store').json({ url: issuer + '/tuner/register?' + params });
        } catch {
            res.status(400).json({ error: 'Unable to prepare installation registration' });
        }
    });
    app.get('/api/ot/registration/:id', (req, res) => {
        if (!challenge || challenge.expires <= Date.now() || challenge.id !== req.params.id)
            return res.sendStatus(404);
        res.set('Cache-Control', 'no-store').json(challenge);
    });
}
