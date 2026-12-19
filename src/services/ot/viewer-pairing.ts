import { randomBytes } from 'node:crypto';
import type { Client } from '@libsql/client';
import type { Express, RequestHandler } from 'express';
import { digest, nonce } from './connection';

// Unambiguous alphabet: no 0/O/1/I. 32 symbols so a byte masks cleanly.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const LIFETIME = 600000;
const SESSION_LIFETIME = 24 * 3600000;
const MAX_PENDING = 512;

export const pairingSchema =
    'CREATE TABLE IF NOT EXISTS viewer_pairs (user_hash TEXT PRIMARY KEY, device_hash TEXT NOT NULL UNIQUE, viewer TEXT, expires INTEGER NOT NULL)';

function newUserCode() {
    const bytes = randomBytes(8);
    let out = '';
    for (const b of bytes) {
        out += ALPHABET[b & 31];
    }
    return out;
}

export function normalizeUserCode(value: unknown) {
    return typeof value === 'string' ? value.toUpperCase().replace(/[\s-]/g, '') : '';
}

export function mountPairing(
    app: Express,
    db: Client,
    origin: string,
    hash: (token: string) => string,
    handle: (fn: RequestHandler) => RequestHandler
) {
    const hashed = (v: string) => digest('pair:' + v);
    app.post(
        '/api/viewer/pair/start',
        handle(async (_, res) => {
            const now = Date.now();
            await db.execute({ sql: 'DELETE FROM viewer_pairs WHERE expires <= ?', args: [now] });
            const count = Number(
                (await db.execute('SELECT COUNT(*) AS n FROM viewer_pairs')).rows[0]?.n ?? 0
            );
            if (count >= MAX_PENDING) return res.sendStatus(429);
            const user = newUserCode();
            const device = nonce();
            await db.execute({
                sql: 'INSERT INTO viewer_pairs(user_hash,device_hash,viewer,expires) VALUES(?,?,NULL,?)',
                args: [hashed(user), hashed(device), now + LIFETIME],
            });
            res.json({
                user_code: user.slice(0, 4) + '-' + user.slice(4),
                device_code: device,
                verify_url: origin + '/watch/link',
                expires_in: LIFETIME / 1000,
                interval: 5,
            });
        })
    );
    app.post(
        '/api/viewer/pair/approve',
        handle(async (req, res) => {
            const { viewer } = res.locals;
            if (!viewer) return res.status(401).json({ error: 'Sign in to approve a device' });
            const code = normalizeUserCode(req.body?.user_code);
            if (!/^[2-9A-Z]{8}$/.test(code)) return res.status(400).json({ error: 'Invalid code' });
            const result = await db.execute({
                sql: 'UPDATE viewer_pairs SET viewer=? WHERE user_hash=? AND viewer IS NULL AND expires>?',
                args: [viewer, hashed(code), Date.now()],
            });
            if (!result.rowsAffected)
                return res.status(404).json({ error: 'Code not found or expired' });
            res.json({ success: true });
        })
    );
    app.post(
        '/api/viewer/pair/poll',
        handle(async (req, res) => {
            const device = req.body?.device_code;
            if (typeof device !== 'string' || !device || device.length > 128)
                return res.status(400).json({ error: 'Invalid device code' });
            const now = Date.now();
            const dh = hashed(device);
            // Consume atomically so an approved pair can be redeemed once.
            const taken = (
                await db.execute({
                    sql: 'DELETE FROM viewer_pairs WHERE device_hash=? AND viewer IS NOT NULL AND expires>? RETURNING viewer',
                    args: [dh, now],
                })
            ).rows[0];
            if (taken) {
                const token = nonce();
                await db.batch(
                    [
                        { sql: 'DELETE FROM viewer_sessions WHERE expires <= ?', args: [now] },
                        {
                            sql: 'INSERT INTO viewer_sessions(hash,viewer,expires) VALUES(?,?,?)',
                            args: [hash(token), taken.viewer as string, now + SESSION_LIFETIME],
                        },
                    ],
                    'write'
                );
                return res.json({
                    status: 'approved',
                    session_token: token,
                    expires: now + SESSION_LIFETIME,
                });
            }
            const row = (
                await db.execute({
                    sql: 'SELECT expires FROM viewer_pairs WHERE device_hash=?',
                    args: [dh],
                })
            ).rows[0];
            if (row && Number(row.expires) > now) return res.json({ status: 'pending' });
            if (row) await db.execute({ sql: 'DELETE FROM viewer_pairs WHERE device_hash=?', args: [dh] });
            res.json({ status: 'expired' });
        })
    );
}
