import { conflictingFeed, GuideNameIndex, guideLookupIds, rebrandedGuide } from '../guide-matching';
import { cleanName } from '../epg';

it('finds near names without turning generic fragments or numbered feeds into matches', () => {
    const index = new GuideNameIndex();
    for (const title of ['Discovery Channel','ABC News Live','ABC News Live 2','Klan Music','日本テレビ','Canal+']) {
        index.add(cleanName(title), {title});
    }
    const search = (name: string) => {
        const names: string[] = [];
        index.search(cleanName(name), row => names.push(row.title));
        return names;
    };
    expect(search('Discovery Chnnel')).toEqual(['Discovery Channel']);
    expect(search('ABC News Live 1')).toEqual([]);
    expect(search('30A Music')).toEqual([]);
    expect(search('日本テレビ HD')).toEqual(['日本テレビ']);
    expect(search('Canal Plus')).toEqual(['Canal+']);
});

it('never borrows US simulcast mappings for different markets or time shifts', () => {
    const byId = new Map([['msnbc.us@sd', {xmltv_id:'MSNBC.us@SD'}]]);
    for (const tvg_id of ['MSNBCInternational.us@SD','MSNOW.us@West','MSNOW.ca@SD']) {
        expect(guideLookupIds(tvg_id)).toEqual([tvg_id]);
        expect(rebrandedGuide({tvg_id},['ms now'],byId)).toBeUndefined();
    }
    expect(rebrandedGuide({name:'MS NOW West'},['ms now'],byId)).toBeUndefined();
});

it('does not link an explicitly Spanish stream to a generic English feed', () => {
    const stream = {name:'BabyFirst Español', tvg_id:'BabyFirst.us@Spanish'};
    expect(conflictingFeed(stream, {xmltv_id:'BabyFirst.us@US', lang:'en'})).toBe(true);
    expect(conflictingFeed(stream, {xmltv_id:'BabyFirst.us@US', lang:'es'})).toBe(true);
    expect(conflictingFeed(stream, {xmltv_id:'BabyFirst.us@ES', lang:'es'})).toBe(false);
});
