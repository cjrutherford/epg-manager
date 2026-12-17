import { inputHeaders, playlistSource, streamSource } from '../stream-overrides';
jest.mock('../../db', () => ({ DB_DIR: '/tmp' }));

it('limits provider playback options to the selected stream and retires them on URL rotation', () => {
    const source = { replaces:'https://old', url:'https://new', referrer:'https://source/', userAgent:'Player' };
    const rules = { channel: source };
    const selected = streamSource('channel', source.replaces, rules);
    expect(inputHeaders(selected)).toEqual(['-user_agent','Player','-referer','https://source/']);
    expect(playlistSource(selected)).toBe('#EXTVLCOPT:http-referrer=https://source/\n#EXTVLCOPT:http-user-agent=Player\nhttps://new');
    expect(streamSource('other', source.replaces, rules)).toEqual({url:source.replaces});
    expect(streamSource('channel','https://fixed',rules)).toEqual({url:'https://fixed'});
    expect(streamSource('channel',source.replaces,{channel:{...source,userAgent:'x\n#EXTINF'}})).toEqual({url:source.replaces});
});
