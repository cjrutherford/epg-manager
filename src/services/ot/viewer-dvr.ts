import type { Client } from '@libsql/client';
import type { Express, RequestHandler } from 'express';
import type { OtConnection } from './connection';
import { mountWhenConnected } from './hot';

export const recordingAccess = `EXISTS (SELECT 1 FROM viewer_recordings own WHERE own.recording=sr.id
    AND (own.owner=? OR EXISTS (SELECT 1 FROM viewer_shares s WHERE s.recording=sr.id AND s.viewer=?)))`;

function limit(name: string, fallback: number) {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid limit ' + name);
    return value;
}

export interface RecordingOps {
    cancel: (id: number) => Promise<unknown>;
    stop: (id: number) => Promise<unknown>;
}

export function mountViewerDvr(
    app: Express,
    db: Client,
    start: () => Promise<unknown>,
    ops?: RecordingOps,
    ot?: OtConnection
) {
    if (!ot) return mountRoutes(app, db, start, ops);
    mountWhenConnected(app, ot, (o) => o.viewer(), (router) => mountRoutes(router, db, start, ops));
}

function mountRoutes(app: Express, db: Client, start: () => Promise<unknown>, ops?: RecordingOps) {
    const maxJobs = limit('TD_VIEWER_MAX_JOBS', 5);
    const maxMinutes = limit('TD_VIEWER_MAX_MINUTES', 240);
    const maxBytes = limit('TD_VIEWER_MAX_BYTES', 10737418240);
    const canPlay: RequestHandler = async (req, res, next) => {
        try {
            const { viewer } = res.locals;
            if (!viewer) return next();
            const result = await db.execute({
                sql: 'SELECT 1 FROM scheduled_recordings sr WHERE sr.filename=? AND ' + recordingAccess,
                args: [req.params.filename, viewer, viewer],
            });
            if (!result.rows.length) return res.sendStatus(404);
            next();
        } catch {
            res.sendStatus(503);
        }
    };
    app.get(['/files/recordings/:filename', '/api/dvr/stream/:filename'], canPlay);

    app.post('/api/viewer/recordings/:id/share', async (req, res) => {
        const { viewer } = res.locals;
        const { recipient, allow } = req.body;
        if (
            !viewer ||
            typeof recipient !== 'string' ||
            !/^[\w-]{43}$/.test(recipient) ||
            typeof allow !== 'boolean'
        ) {
            return res.sendStatus(400);
        }
        try {
            const owns = 'SELECT recording FROM viewer_recordings WHERE recording=? AND owner=?';
            if (!(await db.execute({ sql: owns, args: [req.params.id, viewer] })).rows.length)
                return res.sendStatus(403);
            if (
                allow &&
                !(
                    await db.execute({
                        sql: 'SELECT 1 FROM viewer_sessions WHERE viewer=? UNION SELECT 1 FROM viewer_grants WHERE viewer=?',
                        args: [recipient, recipient],
                    })
                ).rows.length
            )
                return res.sendStatus(404);
            await db.execute(
                allow
                    ? {
                          sql:
                              'INSERT OR IGNORE INTO viewer_shares(recording,viewer) SELECT recording, ? FROM (' +
                              owns +
                              ')',
                          args: [recipient, req.params.id, viewer],
                      }
                    : {
                          sql: 'DELETE FROM viewer_shares WHERE viewer=? AND recording IN (' + owns + ')',
                          args: [recipient, req.params.id, viewer],
                      }
            );
            res.sendStatus(204);
        } catch {
            res.sendStatus(503);
        }
    });

    app.delete('/api/viewer/recordings/:id', async (req, res) => {
        const { viewer } = res.locals;
        if (!viewer) return res.sendStatus(401);
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id)) return res.sendStatus(404);
        try {
            const row = (
                await db.execute({
                    sql: `SELECT sr.status FROM scheduled_recordings sr JOIN viewer_recordings v ON v.recording=sr.id
                          WHERE sr.id=? AND v.owner=?`,
                    args: [id, viewer],
                })
            ).rows[0];
            if (!row) return res.sendStatus(404);
            if (row.status === 'scheduled') await ops?.cancel(id);
            else if (row.status === 'recording') await ops?.stop(id);
            else return res.status(409).json({ error: 'Only scheduled or active recordings can be cancelled' });
            res.json({ success: true });
        } catch {
            res.status(503).json({ error: 'Recording could not be cancelled' });
        }
    });

    app.post('/api/dvr', async (req, res, next) => {
        const { viewer } = res.locals;
        if (!viewer) return next();
        const { channel_id, program_title, start_time, end_time, record_series } = req.body;
        if (record_series)
            return res.status(400).json({ error: 'Viewer accounts can schedule individual airings only' });
        const from = Date.parse(start_time),
            to = Date.parse(end_time);
        if (
            !Number.isFinite(from) ||
            !Number.isFinite(to) ||
            from >= to ||
            to <= Date.now() ||
            to - from > maxMinutes * 60000 ||
            typeof program_title !== 'string' ||
            !program_title.trim() ||
            typeof channel_id !== 'string'
        )
            return res.status(400).json({ error: 'Invalid recording or duration limit exceeded' });
        try {
            // The write transaction reserves capacity and records ownership atomically.
            // Always resolve the source locally. A viewer cannot supply a recording URL.
            const [insert] = await db.batch(
                [
                    {
                        sql: `INSERT INTO scheduled_recordings(channel_id,channel_name,stream_url,program_title,start_time,end_time)
                    SELECT id,name,url,?,?,? FROM channels WHERE id=? AND enabled=1 AND url IS NOT NULL
                    AND (SELECT COUNT(*) FROM scheduled_recordings r JOIN viewer_recordings v ON r.id=v.recording
                         WHERE v.owner=? AND r.status IN ('scheduled','recording')) < ?
                    AND (SELECT COALESCE(SUM(r.file_size),0) FROM scheduled_recordings r JOIN viewer_recordings v
                         ON r.id=v.recording WHERE v.owner=?) < ?
                    AND NOT EXISTS (SELECT 1 FROM scheduled_recordings r JOIN viewer_recordings v ON r.id=v.recording
                         WHERE v.owner=? AND r.channel_id=? AND r.start_time=? AND r.status!='failed')`,
                        args: [
                            program_title,
                            new Date(from).toISOString(),
                            new Date(to).toISOString(),
                            channel_id,
                            viewer,
                            maxJobs,
                            viewer,
                            maxBytes,
                            viewer,
                            channel_id,
                            new Date(from).toISOString(),
                        ],
                    },
                    {
                        sql: 'INSERT INTO viewer_recordings(recording,owner) SELECT last_insert_rowid(), ? WHERE changes()=1',
                        args: [viewer],
                    },
                ],
                'write'
            );
            if (!insert.rowsAffected)
                return res
                    .status(409)
                    .json({ error: 'Channel unavailable, duplicate recording or recording limit reached' });
            await start();
            res.json({ success: true });
        } catch {
            res.status(503).json({ error: 'Recording could not be scheduled' });
        }
    });
}
