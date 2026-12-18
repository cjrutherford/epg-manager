import type { Client, InStatement } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import { Connection, digest } from './connection';
import { installationSigner } from './playback-proof';

export type Kind = 'favorite' | 'reminder' | 'history' | 'progress';
type Value = { active?: boolean; title?: string; at?: number; seconds?: number; resolves?: string[] };
interface Change {
    kind: Kind;
    itemKey: string;
    editedAt: number;
    value: Value;
    revision: string;
}
export interface SyncPage {
    cursor: string;
    acknowledged: string[];
    changes: Change[];
}
export const syncSchema = [
    "CREATE TABLE IF NOT EXISTS viewer_grants(viewer TEXT PRIMARY KEY, installation TEXT NOT NULL, generation TEXT NOT NULL, cursor TEXT NOT NULL DEFAULT '')",
    `CREATE TABLE IF NOT EXISTS viewer_state(viewer TEXT,kind TEXT,item TEXT,edited INTEGER,value TEXT,
        revision TEXT NOT NULL DEFAULT '',pending TEXT,PRIMARY KEY(viewer,kind,item))`,
];

// One durable operation per item. A newer edit always has its own acknowledgement ID.
export function change(
    viewer: string,
    kind: Kind,
    item: string,
    value: Value,
    time = Date.now()
): InStatement {
    return {
        sql: `INSERT INTO viewer_state(viewer,kind,item,value,edited,pending) VALUES(?,?,?,?,?,?)
        ON CONFLICT(viewer,kind,item) DO UPDATE SET value=excluded.value,edited=excluded.edited,pending=excluded.pending`,
        args: [viewer, kind, item, JSON.stringify(value), time, randomUUID()],
    };
}

export async function syncOne(
    db: Client,
    viewer: string,
    generation: string,
    cursor: string,
    send: (body: string) => Promise<SyncPage | null>
) {
    const pending = await db.execute({
        sql: `SELECT pending,kind,item,value,edited,revision FROM viewer_state
        WHERE viewer=? AND pending IS NOT NULL ORDER BY edited,item LIMIT 100`,
        args: [viewer],
    });
    const operations = pending.rows.map((row) => ({
        opId: row.pending,
        kind: row.kind,
        itemKey: row.item,
        value: JSON.parse(String(row.value)),
        editedAt: row.edited,
        baseRevision: row.revision,
    }));
    const page = await send(JSON.stringify({ viewer, generation, cursor, operations }));
    const guard = 'viewer=? AND generation=? AND cursor=?';
    const args = [viewer, generation, cursor];
    if (!page) {
        // Disconnect freezes this copy. A later login must obtain fresh consent.
        await db.execute({ sql: 'DELETE FROM viewer_grants WHERE ' + guard, args });
        return;
    }
    if (
        typeof page.cursor !== 'string' ||
        !Array.isArray(page.changes) ||
        !Array.isArray(page.acknowledged)
    ) {
        throw new Error('Invalid sync page');
    }
    const statements: InStatement[] = [];
    for (const id of page.acknowledged) {
        if (!operations.some((op) => op.opId === id)) throw new Error('Unrecognized sync acknowledgement');
        statements.push({
            sql: 'UPDATE viewer_state SET pending=NULL WHERE viewer=? AND pending=?',
            args: [viewer, id],
        });
    }
    for (const entry of page.changes) {
        if (
            !['favorite', 'reminder', 'progress', 'history'].includes(entry.kind) ||
            !Number.isSafeInteger(entry.editedAt) ||
            typeof entry.itemKey !== 'string' ||
            typeof entry.revision !== 'string' ||
            !entry.value ||
            (entry.kind === 'favorite' && typeof entry.value.active !== 'boolean')
        )
            throw new Error('Invalid sync item');
        statements.push({
            sql: `INSERT INTO viewer_state(viewer,kind,item,value,edited,revision) VALUES(?,?,?,?,?,?)
            ON CONFLICT(viewer,kind,item) DO UPDATE SET value=excluded.value,edited=excluded.edited,revision=excluded.revision
            WHERE viewer_state.pending IS NULL`,
            args: [
                viewer,
                entry.kind,
                entry.itemKey,
                JSON.stringify(entry.value),
                entry.editedAt,
                entry.revision,
            ],
        });
        if (entry.kind === 'favorite') {
            statements.push({
                sql: `INSERT OR REPLACE INTO viewer_preferences(viewer,kind,channel,active,edited)
                SELECT ?,'favorites',c.id,?,? FROM channels c LEFT JOIN manual_overrides m ON m.channel_id=c.id
                WHERE COALESCE(m.epg_id,c.matched_epg_id)=? AND NOT EXISTS
                (SELECT 1 FROM viewer_state WHERE viewer=? AND kind='favorite' AND item=? AND pending IS NOT NULL)`,
                args: [
                    viewer,
                    entry.value.active ? 1 : 0,
                    entry.editedAt,
                    entry.itemKey,
                    viewer,
                    entry.itemKey,
                ],
            });
        }
    }
    const tx = await db.transaction('write');
    try {
        const current = await tx.execute({
            sql: 'UPDATE viewer_grants SET cursor=? WHERE ' + guard,
            args: [page.cursor, ...args],
        });
        if (current.rowsAffected) for (const statement of statements) await tx.execute(statement);
        await tx.commit();
    } finally {
        tx.close();
    }
}

export function startSync(db: Client, config: Connection, file: string) {
    const sign = installationSigner(file, config.serverId);
    const installation = digest(JSON.stringify([config.issuer, config.serverId]));
    let stopped = false;
    let delay = 15000;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
        let failed = false;
        try {
            const result = await db.execute({
                sql: 'SELECT * FROM viewer_grants WHERE installation=?',
                args: [installation],
            });
            for (const row of result.rows) {
                if (stopped) return;
                try {
                    await syncOne(
                        db,
                        String(row.viewer),
                        String(row.generation),
                        String(row.cursor),
                        async (body) => {
                            const proof = sign('tuner-sync', { bodyHash: digest(body) });
                            const response = await fetch(config.issuer + '/api/tuner/v1/sync', {
                                method: 'POST',
                                headers: {
                                    Authorization: 'Bearer ' + proof,
                                    'Content-Type': 'application/json',
                                },
                                redirect: 'error',
                                body,
                                signal: AbortSignal.timeout(8000),
                            });
                            if (response.status === 410) return null;
                            if (!response.ok) throw new Error('OT sync unavailable');
                            return (await response.json()) as SyncPage;
                        }
                    );
                } catch {
                    failed = true;
                }
            }
        } catch {
            failed = true;
        }
        delay = failed ? Math.min(delay * 2, 300000) : 15000;
        if (!stopped) timer = setTimeout(tick, delay);
    };
    void tick();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}
