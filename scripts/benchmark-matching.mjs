// Run after npm run build. Copy only matching inputs from a local SQLite
// catalogue, never stream URLs, credentials, stored guesses or user overrides.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const source = pathToFileURL(resolve(process.argv[2] || 'data/local.db'));
source.searchParams.set('mode', 'ro');
const dir = mkdtempSync(join(tmpdir(), 'tuner-match-'));
process.env.DB_DIR = dir;
const { db } = await import('../dist/db.js');
try {
    const { matchChannelsToIptvOrg } = await import('../dist/services/epg.js');
    await db.execute({ sql: 'ATTACH DATABASE ? AS original', args: [source.href] });
    await db.batch([
        'CREATE TABLE channels AS SELECT id,name,group_title,tvg_id,tvg_name,lang,enabled,channel_number FROM original.channels',
        'CREATE UNIQUE INDEX channels_id ON channels(id)',
        'ALTER TABLE channels ADD COLUMN matched_epg_id TEXT',
        'ALTER TABLE channels ADD COLUMN match_type TEXT',
        'CREATE TABLE sources AS SELECT key,enabled,grab_capable,priority FROM original.sources',
        'CREATE UNIQUE INDEX source_key ON sources(key)',
        'CREATE TABLE epg_source_channels AS SELECT xmltv_id,name,lang,source_key,site,site_id FROM original.epg_source_channels',
        'CREATE TABLE epg_channels AS SELECT id,display_name,source FROM original.epg_channels',
        'CREATE TABLE manual_overrides(channel_id,epg_id)',
        'CREATE TABLE settings(key,value)'
    ], 'write');
    await db.execute('DETACH DATABASE original');

    const start = performance.now();
    await matchChannelsToIptvOrg();
    const milliseconds = Math.round(performance.now() - start);
    const counts = await db.execute(`
        SELECT COUNT(*) AS channels, COUNT(matched_epg_id) AS matched,
               SUM(CASE WHEN lower(tvg_id)=lower(matched_epg_id) THEN 1 ELSE 0 END) AS exactIds,
               SUM(match_type LIKE 'Review:%') AS review,
               (SELECT COUNT(*) FROM epg_source_channels) AS scraperRows,
               (SELECT COUNT(*) FROM epg_channels) AS directRows
        FROM channels`);
    console.log(JSON.stringify({ milliseconds, ...counts.rows[0] }, null, 2));
} finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
}
