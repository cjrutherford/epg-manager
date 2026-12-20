import type { Client } from '@libsql/client';
import type { Express, Request, RequestHandler } from 'express';
import { type Access, digest, type OtConnection, validAccess, validName } from './connection';
import { installationSigner } from './playback-proof';

export const accessSchema = [
    `CREATE TABLE IF NOT EXISTS viewer_access (
        viewer TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied')),
        created INTEGER NOT NULL,
        updated INTEGER NOT NULL
    )`,
];

export type Approval = 'approved' | 'pending' | 'denied';

/**
 * Read-only routes an anonymous visitor may use when access is "public".
 * Everything else (DVR, recordings, activity, social, hidden recordings and any
 * write) still needs a signed-in viewer, because it is simply not listed here.
 */
const PUBLIC_READ = [
    /^\/api\/guide\/?$/,
    /^\/api\/categories\/?$/,
    /^\/api\/channel\/[^/]+\/(programs|stream)\/?$/,
    /^\/api\/stream\/keepalive\/[^/]+\/?$/,
    /^\/files\/streams\//,
    /^\/(files\/)?(playlist|channels)\.m3u\/?$/,
    /^\/(files\/)?(epg|guide)\.xml(\.gz)?\/?$/,
];
// Only the entry point counts: players re-fetch index.m3u8 every few seconds while watching.
const STREAM_START = /^\/api\/channel\/[^/]+\/stream\/?$/;
const MANIFEST = /^\/files\/streams\/([^/]+)\/index\.m3u8$/;

export const publicRoute = (req: Pick<Request, 'method' | 'path'>) =>
    ['GET', 'HEAD'].includes(req.method) && PUBLIC_READ.some((re) => re.test(req.path));
/**
 * Whether a request starts an encoder. The channel stream route always does; the
 * live manifest only when nothing is running yet, so playlist refreshes of an
 * already playing channel are not counted.
 */
export const streamStart = (req: Pick<Request, 'path'>, running: (id: string) => boolean = () => true) => {
    if (STREAM_START.test(req.path)) return true;
    const manifest = MANIFEST.exec(req.path);
    return !!manifest && !running(decodeURIComponent(manifest[1]));
};

/** Fixed-window per-key counter. Small and in-memory: a restart simply forgives everyone. */
export class RateLimiter {
    private windows = new Map<string, { count: number; end: number }>();
    constructor(
        private limit: number,
        private windowMs = 60000,
        private now: () => number = Date.now
    ) {}
    /** Returns 0 when allowed, otherwise the seconds until the window resets. */
    hit(key: string) {
        const t = this.now();
        if (this.windows.size > 5000) for (const [k, w] of this.windows) if (w.end <= t) this.windows.delete(k);
        const w = this.windows.get(key);
        if (!w || w.end <= t) {
            this.windows.set(key, { count: 1, end: t + this.windowMs });
            return 0;
        }
        if (w.count >= this.limit) return Math.ceil((w.end - t) / 1000);
        w.count++;
        return 0;
    }
}

/** The viewer id the owner will have, derived exactly as sign-in derives it. */
export function ownerViewer(ot: OtConnection) {
    const config = ot.get();
    return config && ot.ownerId ? digest(JSON.stringify([config.issuer, config.serverId, ot.ownerId])) : null;
}

/**
 * Decides whether a signed-in viewer may use a "private" server and records a
 * pending request when they are unknown. The owner (by OT account id) and
 * moderators are always allowed. Approved viewers are cached briefly.
 */
export class Admission {
    private cache = new Map<string, { status: Approval; until: number }>();
    constructor(
        private db: Client,
        private ot: OtConnection,
        private now: () => number = Date.now
    ) {}

    invalidate() {
        this.cache.clear();
    }

    /** Called at sign-in for identities OT vouches for as owner or moderator. */
    async trust(viewer: string, name: string) {
        await this.db.execute({
            sql: `INSERT INTO viewer_access(viewer,name,status,created,updated) VALUES(?,?,'approved',?,?)
                ON CONFLICT(viewer) DO UPDATE SET status='approved', name=excluded.name, updated=excluded.updated`,
            args: [viewer, name, this.now(), this.now()],
        });
        this.invalidate();
    }

    async status(viewer: string, name = ''): Promise<Approval> {
        if (viewer === ownerViewer(this.ot)) return 'approved';
        const hit = this.cache.get(viewer);
        if (hit && hit.until > this.now()) return hit.status;
        const t = this.now();
        await this.db.execute({
            sql: `INSERT INTO viewer_access(viewer,name,status,created,updated) VALUES(?,?,'pending',?,?)
                ON CONFLICT(viewer) DO UPDATE SET name=CASE WHEN excluded.name!='' THEN excluded.name ELSE viewer_access.name END`,
            args: [viewer, name, t, t],
        });
        const row = (
            await this.db.execute({ sql: 'SELECT status FROM viewer_access WHERE viewer=?', args: [viewer] })
        ).rows[0];
        const status = String(row?.status) as Approval;
        this.cache.set(viewer, { status, until: t + 5000 });
        return status;
    }
}

export interface InstallationUpdate {
    access?: Access;
    name?: string;
}

/**
 * Tells OT the current access level and server name. Contract:
 * POST {issuer}/api/tuner/v1/installation, Bearer installation JWT (aud tuner-admin),
 * body {access?, name?}, 200 {ok:true, access, name}. 404 means OT predates the route.
 */
export async function reportInstallation(
    ot: OtConnection,
    update: InstallationUpdate = { access: ot.access(), name: ot.name() },
    http: typeof fetch = fetch
): Promise<'ok' | 'unsupported' | 'failed' | 'skipped'> {
    const config = ot.get(),
        file = ot.keyFile();
    if (!config || !file) return 'skipped';
    try {
        const token = installationSigner(file, config.serverId)('tuner-admin', {});
        const response = await http(config.issuer + '/api/tuner/v1/installation', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(update),
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
        });
        if (response.status === 404) return (ot.report = 'unsupported');
        if (!response.ok) throw new Error('rejected');
        return (ot.report = 'ok');
    } catch {
        return (ot.report = 'failed');
    }
}

export interface AccessOptions {
    fetch?: typeof fetch;
}

/** Admin-only settings and approval endpoints. Mounted whether or not OT is connected. */
export function mountAccessAdmin(
    app: Express,
    db: Client,
    ot: OtConnection,
    admin: RequestHandler,
    admission: Admission,
    options: AccessOptions = {}
) {
    const state = () => ({
        access: ot.access(),
        locked: ot.accessLocked,
        name: ot.name(),
        customName: ot.storedName() ?? '',
        connected: !!ot.get(),
        ownerKnown: !!ot.ownerId,
        report: ot.report,
    });
    app.get('/api/ot/access', admin, (_, res) => res.set('Cache-Control', 'no-store').json(state()));
    app.put('/api/ot/access', admin, async (req, res) => {
        const { access, name } = req.body ?? {};
        const update: InstallationUpdate = {};
        if (access !== undefined) {
            if (!validAccess(access)) return res.status(400).json({ error: 'Unknown access level' });
            if (ot.accessLocked) return res.status(409).json({ error: 'Access is set by TD_OT_ACCESS' });
        }
        if (name !== undefined && name !== '' && !validName(name))
            return res.status(400).json({ error: 'The name must be 1 to 60 characters' });
        if (access !== undefined) {
            await ot.setAccess(access);
            admission.invalidate();
            update.access = access;
        }
        if (name !== undefined) {
            await ot.setName(name === '' ? undefined : validName(name));
            update.name = ot.name();
        }
        if (update.access || update.name) await reportInstallation(ot, update, options.fetch);
        res.json(state());
    });
    app.get('/api/ot/access/viewers', admin, async (_, res) => {
        const rows = await db.execute(
            'SELECT viewer,name,status,created,updated FROM viewer_access ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, updated DESC LIMIT 500'
        );
        res.json(rows.rows.map((r) => ({ ...r })));
    });
    app.post('/api/ot/access/viewers/:viewer', admin, async (req, res) => {
        const status = req.body?.status;
        if (status !== 'approved' && status !== 'denied') return res.status(400).json({ error: 'Invalid status' });
        const t = Date.now();
        const result = await db.execute({
            sql: 'UPDATE viewer_access SET status=?, updated=? WHERE viewer=?',
            args: [status, t, req.params.viewer],
        });
        admission.invalidate();
        if (!result.rowsAffected) return res.sendStatus(404);
        res.json({ success: true });
    });
    app.delete('/api/ot/access/viewers/:viewer', admin, async (req, res) => {
        await db.execute({ sql: 'DELETE FROM viewer_access WHERE viewer=?', args: [req.params.viewer] });
        admission.invalidate();
        res.json({ success: true });
    });
}
