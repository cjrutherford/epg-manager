import { change, syncSchema } from './sync';
import { mountPlaybackProof } from './playback-proof';
import type { Client } from '@libsql/client';
import type { Express, Request, RequestHandler } from 'express';
import { authorize, Connection, digest, exchange, nonce, OtConnection } from './connection';
import { mountWhenConnected } from './hot';
import { mountPairing, pairingSchema } from './viewer-pairing';
import { ViewerActivity } from '../viewer-activity';
import { StreamManager } from '../stream';
import {
    accessSchema,
    Admission,
    mountAccessAdmin,
    ownerViewer,
    publicRoute,
    RateLimiter,
    streamStart,
    type AccessOptions,
} from './access';

export async function initViewerStore(db: Client) {
    await db.batch(
        [
            ...syncSchema,
            'CREATE TABLE IF NOT EXISTS viewer_sessions (hash TEXT PRIMARY KEY, viewer TEXT NOT NULL, expires INTEGER NOT NULL)',
            pairingSchema,
            ...accessSchema,
            'CREATE TABLE IF NOT EXISTS viewer_preferences (viewer TEXT, kind TEXT, channel TEXT, active INTEGER, edited INTEGER, PRIMARY KEY(viewer,kind,channel))',
            'CREATE TABLE IF NOT EXISTS viewer_recordings (recording INTEGER PRIMARY KEY REFERENCES scheduled_recordings(id) ON DELETE CASCADE, owner TEXT NOT NULL)',
            'CREATE TABLE IF NOT EXISTS viewer_shares (recording INTEGER REFERENCES viewer_recordings(recording) ON DELETE CASCADE, viewer TEXT, PRIMARY KEY(recording,viewer))',
        ],
        'write'
    );
}

function cookie(req: Request, name: string) {
    return (req.headers.cookie || '')
        .split(';')
        .map((s) => s.trim())
        .find((s) => s.startsWith(name + '='))
        ?.slice(name.length + 1);
}

export function mountViewers(
    app: Express,
    db: Client,
    connected: Connection | null | OtConnection,
    admin: (req: Request) => boolean,
    options: AccessOptions & { anonymousStreams?: number } = {}
) {
    const ot = connected instanceof OtConnection ? connected : OtConnection.fixed(connected);
    const admission = new Admission(db, ot);
    mountAccessAdmin(
        app,
        db,
        ot,
        (req, res, next) => (admin(req) ? next() : res.status(401).json({ error: 'Unauthorized' })),
        admission,
        options
    );
    // Answered here while no viewer layer is active. Once connected the router below takes over.
    app.get('/api/viewer/session', (_, res, next) => {
        if (ot.viewer()) return next();
        res.set('Cache-Control', 'no-store').json({ mode: 'standalone' });
    });
    mountWhenConnected(app, ot, (o) => o.viewer(), (app, config) => mountConnected(app, db, config, admin, ot, admission, options.anonymousStreams));
}

function mountConnected(
    app: Express,
    db: Client,
    config: Connection,
    admin: (req: Request) => boolean,
    ot: OtConnection,
    admission: Admission,
    anonymousStreams = Number(process.env.TD_OT_ANON_STREAMS_PER_MIN) || 20
) {
    const limiter = new RateLimiter(anonymousStreams);
    const activity = new ViewerActivity();
    const sessionHash = (token: string) => digest(JSON.stringify([config.issuer, config.serverId, token]));
    const options = {
        httpOnly: true,
        secure: config.origin.startsWith('https:'),
        sameSite: 'lax' as const,
        path: '/',
    };
    const pending = new Map<string, { verifier: string; state: string; expires: number; channel: string; next?: string }>();
    const flow = 'td_signin';
    const name = 'td_viewer';
    const handle =
        (fn: RequestHandler): RequestHandler =>
        (req, res, next) => {
            Promise.resolve(fn(req, res, next)).catch(() =>
                res.status(503).json({ error: 'Viewer service unavailable' })
            );
        };
    app.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        if (
            !['GET', 'HEAD'].includes(req.method) &&
            cookie(req, name) &&
            req.headers.origin !== config.origin
        ) {
            return res.sendStatus(403);
        }
        next();
    });
    app.get('/api/auth/ot/start', (req, res) => {
        for (const [k, v] of pending) if (v.expires <= Date.now()) pending.delete(k);
        if (pending.size >= 512) return res.sendStatus(429);
        const browser = nonce(),
            state = nonce(),
            verifier = nonce();
        const channel = typeof req.query.channel === 'string' ? req.query.channel.slice(0, 256) : '';
        const next = req.query.next === 'link' ? 'link' : undefined;
        pending.set(browser, { state, verifier, channel, next, expires: Date.now() + 600000 });
        res.cookie(flow, browser, { ...options, maxAge: 600000 });
        res.redirect(authorize(config, state, verifier));
    });
    app.get(
        '/api/auth/ot/callback',
        handle(async (req, res) => {
            res.set('Referrer-Policy', 'no-referrer');
            const browser = cookie(req, flow) || '';
            const entry = pending.get(browser);
            pending.delete(browser);
            res.clearCookie(flow, options);
            if (
                !entry ||
                entry.expires <= Date.now() ||
                entry.state !== req.query.state ||
                typeof req.query.code !== 'string' ||
                !req.query.code
            )
                return res.redirect(303, '/watch?signin=failed');
            let identity;
            try {
                identity = await exchange(config, req.query.code, entry.verifier);
            } catch {
                return res.redirect(303, '/watch?signin=failed');
            }
            const { viewer, generation, name: display, moderator } = identity;
            const session = nonce(),
                maxAge = 24 * 3600000;
            await db.batch(
                [
                    generation
                        ? {
                              sql: `INSERT INTO viewer_grants(viewer,installation,generation) VALUES(?,?,?)
                ON CONFLICT(viewer) DO UPDATE SET generation=excluded.generation,cursor=''
                WHERE viewer_grants.generation!=excluded.generation`,
                              args: [
                                  viewer,
                                  digest(JSON.stringify([config.issuer, config.serverId])),
                                  generation,
                              ],
                          }
                        : { sql: 'DELETE FROM viewer_grants WHERE viewer=?', args: [viewer] },
                    {
                        sql: 'DELETE FROM viewer_sessions WHERE expires <= ? OR hash = ?',
                        args: [Date.now(), sessionHash(cookie(req, name) || '')],
                    },
                    {
                        sql: 'INSERT INTO viewer_sessions(hash,viewer,expires) VALUES(?,?,?)',
                        args: [sessionHash(session), viewer, Date.now() + maxAge],
                    },
                ],
                'write'
            );
            // OT vouches for moderators in the signed identity, and the owner is matched by account id.
            if (moderator) await admission.trust(viewer, display);
            else if (viewer === ownerViewer(ot)) await admission.trust(viewer, display || ot.owner || '');
            else await admission.status(viewer, display);
            res.cookie(name, session, { ...options, maxAge });
            if (entry.next === 'link') return res.redirect(303, '/watch/link');
            res.redirect(
                303,
                '/watch' + (entry.channel ? '?channel=' + encodeURIComponent(entry.channel) : '')
            );
        })
    );
    app.use(
        handle(async (req, res, next) => {
            // The header carries a device token. Unlike the cookie it is never sent
            // ambiently, so the cross-site origin check above does not apply to it.
            const header = req.headers['x-viewer-session'];
            const token = (typeof header === 'string' && header) || cookie(req, name);
            if (token) {
                const hash = sessionHash(token);
                const session = (
                    await db.execute({
                        sql: 'SELECT viewer,expires FROM viewer_sessions WHERE hash=? AND expires>?',
                        args: [hash, Date.now()],
                    })
                ).rows[0];
                if (session)
                    Object.assign(res.locals, {
                        viewer: session.viewer,
                        hash,
                        expires: Number(session.expires),
                    });
            }
            next();
        })
    );
    mountPairing(app, db, config.origin, sessionHash, handle);
    app.get(
        '/api/viewer/session',
        handle(async (_, res) => {
            const access = ot.access();
            // Only a private server needs the answer, and asking records a pending request.
            const approval =
                access === 'private' && res.locals.viewer
                    ? await admission.status(res.locals.viewer)
                    : undefined;
            res.json({
            mode: 'connected',
            access,
            approval,
            origin: config.origin,
            authenticated: !!res.locals.viewer,
            expires: res.locals.expires,
            viewer: res.locals.viewer,
            serverId: config.serverId,
            listed: config.listed,
            issuer: config.issuer,
            chat: !!ot.keyFile(),
            });
        })
    );
    app.post(
        '/api/viewer/logout',
        handle(async (_, res) => {
            if (res.locals.hash) {
                await db.execute({
                    sql: 'DELETE FROM viewer_sessions WHERE hash=?',
                    args: [res.locals.hash],
                });
                activity.endSession(res.locals.hash);
            }
            res.clearCookie(name, options);
            res.sendStatus(204);
        })
    );
    // Guard the entire API including aliases, exports, segment requests and range reads.
    app.use(
        handle(async (req, res, next) => {
            if (
                /^\/api\/(auth(|\/logout|\/status)|health|has-data|version)\/?$/i.test(req.path) ||
                admin(req)
            )
                return next();
            const level = ot.access();
            if (!res.locals.viewer) {
                // Public servers admit anonymous visitors to read-only watch routes only.
                if (level === 'public' && publicRoute(req)) {
                    if (streamStart(req, (id) => StreamManager.isActive(id))) {
                        const wait = limiter.hit(req.ip || 'unknown');
                        if (wait) {
                            res.set('Retry-After', String(wait));
                            return res.status(429).json({ error: 'Too many stream starts. Try again shortly.' });
                        }
                    }
                    return next();
                }
                return res.status(401).json({ error: 'Viewer sign-in required' });
            }
            if (level === 'private') {
                const approval = await admission.status(res.locals.viewer);
                if (approval !== 'approved')
                    return res.status(403).json({ error: 'access_pending', status: approval });
            }
            next();
        })
    );
    const active = mountPlaybackProof(app, db, config, ot.keyFile());
    app.post(
        '/api/viewer/activity',
        handle(async (req, res) => {
            const { viewer, hash, expires } = res.locals;
            if (!viewer) return res.sendStatus(403);
            const { player, channel } = req.body;
            if (typeof player !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(player))
                return res.sendStatus(400);
            if (channel !== null && typeof channel !== 'string') return res.sendStatus(400);
            activity.update(
                hash + ':' + player,
                viewer,
                channel && active(hash, channel) ? channel : null,
                expires
            );
            res.json(activity.counts());
        })
    );
    app.get(
        '/api/viewer/state/:kind',
        handle(async (req, res) => {
            const { viewer } = res.locals;
            if (!viewer) return res.sendStatus(403);
            const result = await db.execute({
                sql: 'SELECT item,value,edited FROM viewer_state WHERE viewer=? AND kind=? ORDER BY edited DESC LIMIT 200',
                args: [viewer, req.params.kind],
            });
            res.json(
                result.rows.map((row) => ({
                    item: row.item,
                    value: JSON.parse(String(row.value)),
                    edited: row.edited,
                }))
            );
        })
    );
    app.post(
        '/api/viewer/state/:kind',
        handle(async (req, res) => {
            const { viewer } = res.locals;
            if (!viewer) return res.sendStatus(403);
            const { item, title, at, seconds, active, resolves } = req.body;
            if (
                typeof item !== 'string' ||
                !item ||
                item.length > 512 ||
                typeof title !== 'string' ||
                title.length > 300
            )
                return res.sendStatus(400);
            const kind = req.params.kind;
            if (kind === 'reminder' && typeof active === 'boolean' && Number.isSafeInteger(at)) {
                await db.execute(change(viewer, kind, item, { title, at, active }));
            } else if (
                kind === 'progress' &&
                Number.isFinite(seconds) &&
                seconds >= 0 &&
                (!resolves || (Array.isArray(resolves) && resolves.every((id) => typeof id === 'string')))
            ) {
                await db.execute(change(viewer, kind, item, { title, seconds, resolves }));
            } else if (kind === 'history') {
                await db.execute(change(viewer, kind, item, { title, at: Date.now() }));
            } else return res.sendStatus(400);
            res.sendStatus(204);
        })
    );
    for (const kind of ['favorites', 'hidden']) {
        const url = '/api/channels/' + kind;
        app.get(
            url,
            handle(async (_, res) => {
                if (!res.locals.viewer) return res.sendStatus(403);
                const rows = await db.execute({
                    sql: 'SELECT channel FROM viewer_preferences WHERE viewer=? AND kind=? AND active=1 ORDER BY edited DESC',
                    args: [res.locals.viewer, kind],
                });
                res.json(rows.rows.map((row) => row.channel));
            })
        );
        const edit = handle(async (req, res) => {
            if (!res.locals.viewer) return res.sendStatus(403);
            const channel = req.params.id ?? req.body.channel_id;
            if (typeof channel !== 'string' || !channel) return res.sendStatus(400);
            const time = Date.now(),
                enabled = req.method === 'POST';
            const key =
                kind === 'favorites' &&
                (
                    await db.execute({
                        sql: 'SELECT COALESCE(m.epg_id,c.matched_epg_id) AS epg FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id WHERE c.id=?',
                        args: [channel],
                    })
                ).rows[0]?.epg;
            await db.batch(
                [
                    {
                        sql: 'INSERT OR REPLACE INTO viewer_preferences(viewer,kind,channel,active,edited) VALUES(?,?,?,?,?)',
                        args: [res.locals.viewer, kind, channel, enabled ? 1 : 0, time],
                    },
                    ...(key
                        ? [change(res.locals.viewer, 'favorite', String(key), { active: enabled }, time)]
                        : []),
                ],
                'write'
            );
            res.json({ success: true });
        });
        app.post(url, edit);
        app.delete(url + '/:id', edit);
    }
}
