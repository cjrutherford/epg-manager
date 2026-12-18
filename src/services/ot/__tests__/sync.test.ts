import { createClient } from '@libsql/client';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { change, syncOne, syncSchema } from '../sync';

test('offline edits survive failed sync, delayed acknowledgements, revocation and stale replies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-sync-'));
    const db = createClient({ url: 'file:' + join(dir, 'test.db') });
    try {
        await db.batch([...syncSchema, "INSERT INTO viewer_grants VALUES('a','server','g','')"]);
        const read = async () => (await db.execute('SELECT * FROM viewer_state')).rows[0];
        await db.execute(change('a', 'reminder', 'episode', { active: false }, 100));
        const original = await read();
        await expect(
            syncOne(db, 'a', 'g', '', async () => {
                throw new Error('offline');
            })
        ).rejects.toThrow('offline');
        expect((await read()).pending).toBe(original.pending);
        await syncOne(db, 'a', 'g', '', async (body) => {
            expect(JSON.parse(body).operations[0].editedAt).toBe(100);
            await db.execute(change('a', 'reminder', 'episode', { active: true, at: 450 }, 200));
            return {
                cursor: '1',
                acknowledged: [String(original.pending)],
                changes: [
                    {
                        kind: 'reminder',
                        itemKey: 'episode',
                        editedAt: 100,
                        value: { active: false },
                        revision: '1',
                    },
                ],
            };
        });
        const newer = await read();
        expect(newer.pending).not.toBe(original.pending);
        expect(newer.edited).toBe(200);
        await syncOne(db, 'a', 'g', '1', async () => null);
        expect((await db.execute('SELECT * FROM viewer_grants')).rows).toHaveLength(0);
        await syncOne(db, 'a', 'g', '1', async () => ({
            cursor: '2',
            acknowledged: [String(newer.pending)],
            changes: [],
        }));
        expect(await read()).toEqual(newer);
    } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
