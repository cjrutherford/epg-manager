import { db } from '../../db';
import { cleanupEpgData, matchChannelsToIptvOrg } from '../epg';
import { persistProgrammes } from '../sources/adapters/xmltv';
import { guideCoverage } from '../guide-refresh';

jest.mock('../../db', () => ({
    db: require('@libsql/client').createClient({ url: 'file::memory:' }),
    DB_DIR: '/tmp'
}));
jest.mock('../../events');
jest.mock('../../job');

beforeAll(async () => {
    await db.batch([
        'CREATE TABLE settings(key,value)',
        'CREATE TABLE channels(id,name,tvg_id,enabled,matched_epg_id,match_type,channel_number)',
        'CREATE TABLE manual_overrides(channel_id,epg_id)',
        'CREATE TABLE sources(key,enabled,grab_capable)',
        'CREATE TABLE epg_source_channels(source_key,xmltv_id,name,site,site_id,lang)',
        'CREATE TABLE epg_channels(id,source,display_name,icon,PRIMARY KEY(id,source))',
        'CREATE TABLE epg_programs(channel_id,source,start,stop,title,desc,sub_title,episode_num,category,rating,icon)',
        "INSERT INTO sources VALUES ('local',1,1)",
        "INSERT INTO channels VALUES ('a','City News',NULL,1,NULL,NULL,1)",
        "INSERT INTO epg_source_channels VALUES ('local','city.old','City News','local','1','en')"
    ], 'write');
});
afterAll(() => db.close());

it('rescores across syncs, waits for the final lookup, and preserves explicit choices', async () => {
    const row = async () => (await db.execute('SELECT * FROM channels')).rows[0];
    let release!: () => void;
    const lookup = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let finished = false;
    const sync = matchChannelsToIptvOrg(async () => {
        entered();
        await lookup;
    }).then(() => { finished = true; });
    await started;
    await new Promise(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
    release();
    await sync;
    expect((await row()).matched_epg_id).toBe('city.old');
    await db.execute("INSERT INTO epg_source_channels VALUES ('local','city.new','City News','local','2','en')");
    await matchChannelsToIptvOrg();
    expect(await row()).toMatchObject({matched_epg_id:null, match_type:expect.stringContaining('Review:')});
    await db.execute("UPDATE channels SET tvg_id='city.new', matched_epg_id='city.old', match_type='Fuzzy (Confirmed)'");
    await matchChannelsToIptvOrg();
    expect((await row()).matched_epg_id).toBe('city.new');
    await db.execute("INSERT INTO manual_overrides VALUES ('a','city.old')");
    await matchChannelsToIptvOrg();
    expect(await row()).toMatchObject({matched_epg_id:'city.old',match_type:'Manual Override'});
    await db.execute("DELETE FROM manual_overrides");
    await matchChannelsToIptvOrg();
    expect((await row()).matched_epg_id).toBe('city.new');
});

it('keeps valid XMLTV slots when an import is empty, malformed or partial, and detects gaps', async () => {
    const now = Date.parse('2026-12-15T20:15:00Z');
    const slot = {channelId:'x',title:'Today',start:'20261215150000 -0500',stop:'20261215160000 -0500'};
    const later = {...slot, title:'Later',start:'20261215220000 +0000',stop:'20261216000000 +0000'};
    const coverage = async () => (await guideCoverage(db,['x'],1,now)).get('x');
    await persistProgrammes('feed',[],[slot,later]);
    await persistProgrammes('feed',[],[]);
    await persistProgrammes('feed',[],[{...slot,stop:'bad'}]);
    expect(await coverage()).toMatchObject({current:true,complete:false});
    const extended = {...slot,stop:'20261215220000 +0000'};
    await persistProgrammes('feed',[],[extended,extended]);
    expect(await coverage()).toMatchObject({current:true,complete:true});
    expect((await db.execute('SELECT * FROM epg_programs')).rows).toHaveLength(2);
});

it('keeps an enabled feed searchable through cleanup and stops cancelled matching', async () => {
    const slot = {channelId:'other',title:'Future',start:'20991215150000 +0000',stop:'20991215160000 +0000'};
    await persistProgrammes('local',[{id:'other',displayName:'Other',icon:''}],[slot]);
    await cleanupEpgData();
    expect((await db.execute("SELECT id FROM epg_channels WHERE id='other'")).rows).toHaveLength(1);
    expect((await db.execute("SELECT title FROM epg_programs WHERE channel_id='other'")).rows).toHaveLength(1);
    const enqueue = jest.fn();
    await expect(matchChannelsToIptvOrg(enqueue, () => true)).rejects.toThrow('cancelled');
    expect(enqueue).not.toHaveBeenCalled();
});

it('matches a playlist alias and updates duplicate streams independently', async () => {
    await db.batch([
        'ALTER TABLE channels ADD COLUMN tvg_name',
        "INSERT INTO channels(id,name,tvg_name,tvg_id,enabled) VALUES ('x','Provider 1','City News','city.new',1),('y','Provider 2','City News','city.new',1),('z','Provider 3','Actual Station','',1)",
        "INSERT INTO epg_source_channels VALUES ('local','station','Actual Station','local','3','en')",
        "INSERT INTO manual_overrides VALUES ('y','city.old')"
    ], 'write');
    await matchChannelsToIptvOrg();
    const rows = await db.execute("SELECT matched_epg_id FROM channels WHERE id IN ('x','y','z') ORDER BY id");
    expect(rows.rows.map(row => row.matched_epg_id)).toEqual(['city.new','city.old','station']);
});

it('matches MS NOW against a legacy-only catalogue and preserves exact station IDs', async () => {
    await db.batch([
        "INSERT INTO channels(id,name,tvg_id,enabled) VALUES ('now','MS NOW (720p)','MSNOW.us@SD',1),('bare','US: MS NOW HD','',1),('old','MSNBC','MSNBC.us@SD',1)",
        "INSERT INTO epg_source_channels VALUES ('local','MSNBC.us@SD','MSNBC','local','6995','en'),('local','MSNBCInternational.us@SD','MSNBC','local','999','en')"
    ], 'write');
    const links = async () => {
        await matchChannelsToIptvOrg();
        return (await db.execute("SELECT matched_epg_id FROM channels WHERE id IN ('bare','now','old') ORDER BY id")).rows.map(r=>r.matched_epg_id);
    };
    expect(await links()).toEqual(['MSNBC.us@SD','MSNBC.us@SD','MSNBC.us@SD']);
    await db.execute("INSERT INTO epg_source_channels VALUES ('local','MSNOW.us@SD','MS NOW','local','100','en')");
    await db.execute("INSERT INTO channels(id,name,tvg_id,enabled) VALUES ('west','MS NOW West','',1)");
    expect(await links()).toEqual(['MSNOW.us@SD','MSNOW.us@SD','MSNBC.us@SD']);
    expect((await db.execute("SELECT matched_epg_id FROM channels WHERE id='west'")).rows[0].matched_epg_id).toBeNull();
});

it('reserves extra blocks for groups over 100 channels and queues manual IDs', async () => {
    await db.batch([
        'ALTER TABLE channels ADD COLUMN group_title',
        "UPDATE channels SET group_title='B'",
        "INSERT INTO manual_overrides VALUES ('a','outside.catalog')",
        ...Array.from({length:101}, (_,i) =>
            `INSERT INTO channels(id,name,tvg_id,enabled,group_title) VALUES ('group-${i}','City News','city.old',1,'A')`)
    ], 'write');
    const queued: string[] = [];
    await matchChannelsToIptvOrg(async ids => { queued.push(...ids); });
    const numbers = (await db.execute('SELECT channel_number FROM channels')).rows.map(r => r.channel_number);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect((await db.execute("SELECT MIN(channel_number) AS n FROM channels WHERE group_title='B'")).rows[0].n).toBe(200);
    expect(queued).toContain('outside.catalog');
});

it('matches a reviewed lineup row, preserves manual choices and replaces shifted slots', async () => {
    await db.execute("INSERT INTO channels(id,name,tvg_id,enabled) VALUES ('reviewed','Station','city.new',1)");
    const slot = {channelId:'lineup:reviewed',title:'Today',start:'20261215200000 +0000',stop:'20261215210000 +0000'};
    await persistProgrammes('local',[{id:'lineup:reviewed', displayName:'Different name', icon:''}],[slot]);
    await persistProgrammes('local',[],[{...slot,start:'20261215201500 +0000'},
        {...slot,title:'Placeholder',start:'20261215210000 +0000',stop:'20261224210000 +0000'}]);
    expect((await db.execute("SELECT start FROM epg_programs WHERE channel_id='lineup:reviewed'")).rows)
        .toEqual([{start:'20261215201500 +0000'}]);
    await matchChannelsToIptvOrg();
    const match = async () => (await db.execute("SELECT matched_epg_id FROM channels WHERE id='reviewed'")).rows[0].matched_epg_id;
    expect(await match()).toBe('lineup:reviewed');
    await db.execute("INSERT INTO manual_overrides VALUES ('reviewed','city.old')");
    await matchChannelsToIptvOrg();
    expect(await match()).toBe('city.old');
});
