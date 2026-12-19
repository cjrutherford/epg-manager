import { createPublicKey, sign } from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { Connection, OtConnection, nonce } from './connection';
import { loadOrCreateKey } from './installation-key';

/** @deprecated Superseded by pairing (pairing.ts). Kept for one release. */
export function mountRegistration(
    app: Express,
    admin: RequestHandler,
    dir: string,
    config: Connection | null | OtConnection
) {
    const holder = config instanceof OtConnection ? config : OtConnection.fixed(config);
    const issuer =
        holder.get()?.issuer || process.env.TD_OT_REGISTRATION_ISSUER || 'https://optimistic-tanuki.com';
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
        const current = holder.get();
        res.set('Deprecation', 'true');
        res.set('Cache-Control', 'no-store').json({
            issuer,
            connected: !!current,
            serverId: current?.serverId,
            listed: current?.listed,
        });
    });
    app.post('/api/ot/registration', admin, (req, res) => {
        if (holder.get()) return res.sendStatus(409);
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
            const key = loadOrCreateKey(dir);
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
        res.set('Cache-Control', 'no-store').set('Deprecation', 'true').json(challenge);
    });
}
