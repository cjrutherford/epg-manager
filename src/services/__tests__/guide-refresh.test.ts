import dayjs from 'dayjs';
import { createClient } from '@libsql/client';
import { replaceGuideSlots, storeGrabDay } from '../guide-refresh';

it('preserves gaps, imported data and other channels, even on failed refresh', async () => {
    const db = createClient({url: 'file::memory:'});
    try {
        await db.execute("CREATE TABLE epg_programs(channel_id, source, start, stop, title CHECK(title <> 'fail'), desc, sub_title, episode_num, category, rating, icon)");
        const old = {start: '2026-12-15T23:00Z', stop: '2026-12-16T01:00Z', titles: [{value:'old'}]};
        const next = {...old, start:'2026-12-16T02:00Z', stop:'2026-12-16T04:00Z'};
        await replaceGuideSlots(db, 'a', 'one', [old, next]);
        await replaceGuideSlots(db, 'b', 'one', [old]);
        await db.execute("INSERT INTO epg_programs SELECT channel_id,'xmltv',start,stop,'import','','','','','','' FROM epg_programs WHERE channel_id='b'");
        const titles = async () => (await db.execute('SELECT title FROM epg_programs ORDER BY title')).rows.map(r => r.title);
        expect(await replaceGuideSlots(db,'a','two',[])).toBe(0);
        expect(await replaceGuideSlots(db,'a','two',[{...old, stop:'bad'}, {...old, stop:old.start}])).toBe(0);
        await expect(replaceGuideSlots(db,'a','two',[{...old,titles:[{value:'fail'}]}])).rejects.toThrow();
        expect(await titles()).toEqual(['import','old','old','old']);
        const fresh = {...old,titles:[{value:'new'}]};
        for (let i=0;i<2;i++) expect(await replaceGuideSlots(db,'a','two',[fresh,fresh])).toBe(1);
        expect(await titles()).toEqual(['import','new','old','old']);
    } finally { db.close(); }
});

it('retries partial dates, ignores stale responses and preserves primary shows on fallback', async () => {
    const db = createClient({url:'file::memory:'});
    try {
        await db.execute('CREATE TABLE epg_programs(channel_id, source, start, stop, title, desc, sub_title, episode_num, category, rating, icon)');
        const date = dayjs.utc('2026-01-02');
        const now = date.add(10,'hour').valueOf();
        const show = (start:number,stop:number,title:string) => ({
            start: date.add(start,'hour').valueOf(), stop: date.add(stop,'hour').valueOf(), titles:[{value:title}]
        });
        const save = (rows:any[], backup = false) => storeGrabDay(db,'x',backup ? 'backup' : 'primary',date,rows,backup,now);
        expect(await save([show(-4,0,'yesterday'),show(24,28,'tomorrow')])).toEqual({written:0,complete:false});
        expect(await save([show(9,12,'current'),show(13,24,'later')])).toEqual({written:2,complete:false});
        expect(await save([show(9,12,'duplicate'),show(12,13,'missing')],true)).toEqual({written:1,complete:true});
        expect((await db.execute('SELECT title FROM epg_programs ORDER BY start')).rows.map(r=>r.title))
            .toEqual(['current','missing','later']);
    } finally { db.close(); }
});

it('keeps overnight listings from a broadcast day within the requested UTC window', async () => {
    const db = createClient({url:'file::memory:'});
    try {
        await db.execute('CREATE TABLE epg_programs(channel_id, source, start, stop, title, desc, sub_title, episode_num, category, rating, icon)');
        const date = dayjs.utc('2026-12-15');
        const dates = [date, date.add(1,'day')];
        const show = (a:number,b:number) => ({start:date.add(a,'hour'),stop:date.add(b,'hour'),titles:[{value:'MS NOW'}]});
        const now = date.add(14,'hour').valueOf();
        expect(await storeGrabDay(db,'ms','primary',date,[show(14,24),show(24,35),show(48,52)],false,now,dates))
            .toEqual({written:2,complete:true});
        expect(await storeGrabDay(db,'ms','primary',dates[1],[show(35,48)],false,now,dates))
            .toEqual({written:1,complete:true});
    } finally { db.close(); }
});
