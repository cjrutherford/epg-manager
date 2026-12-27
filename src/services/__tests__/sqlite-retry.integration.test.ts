import { db, DB_DIR } from '../../../test/support/database';
import { createClient } from '@libsql/client';
import { join } from 'node:path';
import { eventBus } from '../../events';
import { startJob, completeJob } from '../../job';
import { retrySqliteWrite } from '../sqlite-retry';
import { replaceGuideSlots } from '../guide-refresh';

it('recovers a guide batch and final job status after another SQLite writer releases the lock', async () => {
    const worker = createClient({ url: 'file:' + join(DB_DIR, 'local.db') });
    const id = await startJob();
    await db.execute('PRAGMA busy_timeout=1');
    const messages: string[] = [];
    const release = ({message}: {message: string}) => {
        if (!message.startsWith('[SQLite]')) return;
        messages.push(message);
        // Use a separate connection, just like the server and grab worker.
        if (message.includes('retry 1/')) void worker.execute('ROLLBACK');
    };
    eventBus.on('log', release);
    try {
        await worker.execute('BEGIN IMMEDIATE');
        await replaceGuideSlots(db, 'demo', 'example', [{
            start: '2026-12-27T14:00Z', stop: '2026-12-27T15:00Z', titles: [{value:'News'}]
        }]);
        await worker.execute('BEGIN IMMEDIATE');
        await completeJob(null);
        expect(messages).toHaveLength(2);
        expect((await worker.execute("SELECT COUNT(*) n FROM epg_programs WHERE channel_id='demo'")).rows[0].n).toBe(1);
        expect((await worker.execute({sql:'SELECT status FROM sync_jobs WHERE id=?',args:[id]})).rows[0].status).toBe('completed');
    } finally {
        eventBus.off('log', release);
        worker.close();
    }
});

it('limits retries for persistent locks and never retries a constraint violation', async () => {
    jest.useFakeTimers();
    try {
        const locked = Object.assign(new Error('busy'), {code:'SQLITE_BUSY_SNAPSHOT'});
        const write = jest.fn().mockRejectedValue(locked);
        const rejected = expect(retrySqliteWrite(db, 'test', write)).rejects.toBe(locked);
        await jest.runAllTimersAsync();
        await rejected;
        expect(write).toHaveBeenCalledTimes(6);
        const invalid = jest.fn().mockRejectedValue({code:'SQLITE_CONSTRAINT'});
        await expect(retrySqliteWrite(db, 'test', invalid)).rejects.toMatchObject({code:'SQLITE_CONSTRAINT'});
        expect(invalid).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});

it('renews a stale shared snapshot before a session write and export cleanup', async () => {
    const worker = createClient({ url: 'file:' + join(DB_DIR, 'local.db') });
    const retries: string[] = [];
    const observe = ({message}: {message: string}) => {
        if (message.startsWith('[SQLite]')) retries.push(message);
    };
    eventBus.on('log', observe);
    try {
        // Force the stale read snapshot seen on the deployed server.
        await db.execute('BEGIN DEFERRED');
        await db.execute('SELECT * FROM settings');
        await worker.execute("INSERT INTO settings (key,value) VALUES ('new-guide','fresh')");
        await db.execute("INSERT INTO admin_sessions (token_hash,created_at,expires_at) VALUES ('test',1,2)");
        expect(retries).toHaveLength(1);
        expect((await db.execute("SELECT value FROM settings WHERE key='new-guide'")).rows[0].value).toBe('fresh');
        expect((await worker.execute("SELECT count(*) n FROM admin_sessions WHERE token_hash='test'")).rows[0].n).toBe(1);
        await db.execute("DELETE FROM admin_sessions WHERE token_hash='test'");
        expect((await worker.execute("SELECT count(*) n FROM admin_sessions WHERE token_hash='test'")).rows[0].n).toBe(0);
    } finally {
        eventBus.off('log', observe);
        worker.close();
    }
});
