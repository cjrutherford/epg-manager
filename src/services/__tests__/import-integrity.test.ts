import { db } from '../../db';
import { stageChannelRows, commitChannelStaging } from '../channel-staging';
import { createAdapterContext } from '../sources';
import { fetchSourceStream, saveValidators, loadValidators } from '../sources/fetcher';

jest.mock('../../db', () => ({
    db: require('@libsql/client').createClient({ url: 'file::memory:' }), DB_DIR: '/tmp'
}));
jest.mock('../sources/fetcher', () => ({
    fetchSourceStream: jest.fn(), saveValidators: jest.fn(), loadValidators: jest.fn()
}));
afterAll(() => db.close());

it('does not publish new validators until the consumer commits a successful import', async () => {
    jest.mocked(fetchSourceStream).mockResolvedValue({notModified:false, status:200, etag:'next'});
    const ctx = createAdapterContext('guide', {readValidators:false});
    await ctx.fetchStream('https://example.org/feed');
    expect(loadValidators).not.toHaveBeenCalled();
    expect(saveValidators).not.toHaveBeenCalled();
    await ctx.commitValidators();
    expect(saveValidators).toHaveBeenCalledWith('guide', {etag:'next', lastModified:null});
});

it('retains the old lineup when an empty import or a conflict would lose a channel', async () => {
    await db.batch([
        'CREATE TABLE channels(id TEXT PRIMARY KEY, name, tvg_id, tvg_name, tvg_logo, group_title, url, source_url, channel_number, enabled, matched_epg_id, match_type)',
        'CREATE TABLE channels_staging AS SELECT * FROM channels WHERE 0',
        "INSERT INTO channels(id,source_url) VALUES ('ours','a'),('theirs','b')"
    ], 'write');
    expect((await commitChannelStaging('a')).swapped).toBe(false);
    await stageChannelRows([{id:'theirs', name:'collision', tvg_id:'', tvg_logo:'', group_title:'',
        url:'x', source_url:'a', channel_number:1, enabled:1, matched_epg_id:null, match_type:null}]);
    expect((await commitChannelStaging('a')).swapped).toBe(false);
    expect((await db.execute('SELECT id FROM channels ORDER BY id')).rows.map(r => r.id)).toEqual(['ours','theirs']);
});
