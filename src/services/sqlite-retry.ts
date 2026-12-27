import type { Client } from '@libsql/client';
import { emitLog } from '../events';

// Only retry a single SQLite statement or a batch which rolls back on error.
// Never replay a partially completed import, network request or entire job.
export async function retrySqliteWrite<T>(
    db: Client & { openWriter?: () => Client },
    label: string,
    write: (writer: Client) => Promise<T>
): Promise<T> {
    return retrySqliteOperation(label, async () => {
        // After a failed BEGIN, libSQL can keep a pending statement even
        // after the other writer commits. Never retry on that connection.
        // A caller-supplied in-memory database has no second connection.
        const writer = db.openWriter?.() ?? db;
        try {
            if (writer !== db) await writer.execute('PRAGMA busy_timeout = 500');
            return await write(writer);
        } finally {
            if (writer !== db) writer.close();
        }
    });
}

export function isSqliteContention(error: any): boolean {
    return /^SQLITE_(BUSY|LOCKED)(_|$)/.test(error?.code ?? error?.cause?.code);
}

export async function retrySqliteOperation<T>(label: string, operation: () => Promise<T>): Promise<T> {
    const delays = [100, 250, 500, 1000, 2000];
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (error: any) {
            const code = error?.code ?? error?.cause?.code;
            if (!isSqliteContention(error) || attempt >= delays.length) throw error;
            const delay = delays[attempt] + Math.floor(Math.random() * 75);
            emitLog(`[SQLite] ${label}: ${code}, retry ${attempt + 1}/${delays.length} in ${delay}ms`, 'warning');
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}
