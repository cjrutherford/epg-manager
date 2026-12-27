import { db, DB_DIR, setSetting } from '../../../test/support/database';
import { createClient } from '@libsql/client';
import { join } from 'node:path';
import { enrichProgramsWithMetadata } from '../metadata';

it.each(['statement', 'commit'])('releases the writer after an enrichment %s failure', async failure => {
    await db.execute('DELETE FROM metadata_overrides');
    await db.execute('DELETE FROM epg_programs');
    await setSetting('metadata_enrichment_enabled', 'true');
    await db.execute("INSERT INTO metadata_overrides (title_normalized,tvmaze_id,genres) VALUES ('local',23,'Drama')");
    await db.execute("INSERT INTO epg_programs (channel_id,title,enriched,start,stop) VALUES ('tv','Local',0,'1','2')");
    // Deferred foreign keys make SQLite reject COMMIT after the update succeeded.
    await db.execute('PRAGMA foreign_keys = ON');
    await db.execute('CREATE TABLE IF NOT EXISTS parents (id INTEGER PRIMARY KEY)');
    await db.execute('CREATE TABLE IF NOT EXISTS children (id INTEGER REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED)');
    const action = failure === 'commit' ? 'INSERT INTO children VALUES (1)' : "SELECT RAISE(ABORT, 'forced enrichment failure')";
    await db.execute(`CREATE TRIGGER fail_update AFTER UPDATE ON epg_programs BEGIN ${action}; END`);
    const worker = createClient({ url: 'file:' + join(DB_DIR, 'local.db') });
    try {
        await worker.execute('PRAGMA busy_timeout = 100');
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            expect((await enrichProgramsWithMetadata('tv')).enriched).toBe(0);
            expect(error).toHaveBeenCalledWith(expect.stringContaining(failure === 'commit' ? 'FOREIGN KEY' : 'forced enrichment failure'));
        } finally {
            error.mockRestore();
        }
        await worker.execute("INSERT OR REPLACE INTO settings (key,value) VALUES ('worker-write','ok')");
        expect((await worker.execute('SELECT enriched FROM epg_programs')).rows[0].enriched).toBe(0);
        await db.execute('DROP TRIGGER fail_update');
        expect((await enrichProgramsWithMetadata('tv')).enriched).toBe(1);
        expect((await worker.execute('SELECT enriched FROM epg_programs')).rows[0].enriched).toBe(1);
    } finally {
        worker.close();
    }
});

it('applies local metadata but leaves network lookups pending after the sync deadline', async () => {
    await setSetting('metadata_enrichment_enabled', 'true');
    await db.execute("INSERT OR REPLACE INTO metadata_overrides (title_normalized,tvmaze_id,genres) VALUES ('known',34,'Drama')");
    await db.execute(`INSERT INTO epg_programs (channel_id,title,enriched,start,stop)
        VALUES ('budget','Known',0,'1','2'),('budget','Uncached',0,'2','3')`);
    const allowed = jest.fn(() => false);
    await enrichProgramsWithMetadata('budget', allowed);
    expect(allowed).toHaveBeenCalled();
    expect((await db.execute("SELECT enriched FROM epg_programs WHERE channel_id='budget' ORDER BY start")).rows)
        .toMatchObject([{ enriched: 1 }, { enriched: 0 }]);
});
