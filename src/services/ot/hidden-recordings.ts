import type { Client } from '@libsql/client';
import type { Express, Request } from 'express';
import type { OtConnection } from './connection';

/**
 * A disconnected database that was once connected keeps its viewer-owned
 * recordings private. Guests of the standalone server never see them. Only an
 * administrator does. Nothing private becomes public.
 */
export function hiddenFromGuests(ot: OtConnection, marker: () => boolean, admin: (req: Request) => boolean) {
    return (req: Request, res?: { locals?: { viewer?: unknown } }) =>
        marker() && !ot.viewer() && !res?.locals?.viewer && !admin(req);
}

const viewerOwned = 'EXISTS (SELECT 1 FROM viewer_recordings hv WHERE hv.recording=sr.id)';
export const notViewerOwned = 'NOT ' + viewerOwned;

export function mountHiddenRecordings(
    app: Express,
    db: Client,
    hidden: ReturnType<typeof hiddenFromGuests>
) {
    app.get(['/files/recordings/:filename', '/api/dvr/stream/:filename'], async (req, res, next) => {
        if (!hidden(req, res)) return next();
        try {
            const owned = await db.execute({
                sql: `SELECT 1 FROM scheduled_recordings sr WHERE sr.filename=? AND ${viewerOwned}`,
                args: [req.params.filename],
            });
            if (owned.rows.length) return res.sendStatus(404);
            next();
        } catch {
            res.sendStatus(503);
        }
    });
}
