import { retrySqliteWrite } from './sqlite-retry';
import type { Client, InStatement } from '@libsql/client';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
dayjs.extend(utc);

export const guideTime = (time: dayjs.ConfigType) => dayjs.utc(time).format('YYYYMMDDHHmmss ZZ');

// The scraper can return duplicate slots, invalid dates or only part of a day.
// Commit just the returned slots together, after all network I/O has finished.
export async function replaceGuideSlots(db: Client, id: string, site: string, programmes: any[], fillGaps = false) {
    const slots = new Map<string, any>();
    for (const p of programmes) {
        if (p?.start == null || p.stop == null || !p.titles?.[0]?.value?.trim()) continue;
        const start = guideTime(p.start);
        const stop = guideTime(p.stop);
        if (start === 'Invalid Date' || stop === 'Invalid Date' || stop <= start) continue;
        slots.set(start, { p, stop });
    }
    if (!slots.size) return 0;
    if (fillGaps) {
        // A backup may return the entire day again. Never overwrite a
        // previously accepted slot just to fill a later hole.
        const starts = [...slots.keys()].sort();
        const end = [...slots.values()].map(slot => slot.stop).sort().pop()!;
        const existing = await db.execute({
            sql: 'SELECT start,stop FROM epg_programs WHERE channel_id=? AND stop>? AND start<? ORDER BY start',
            args: [id, starts[0], end]
        });
        let i = 0;
        for (const start of starts) {
            while (i < existing.rows.length && String(existing.rows[i].stop) <= start) i++;
            if (i < existing.rows.length && String(existing.rows[i].start) < slots.get(start).stop) slots.delete(start);
        }
        if (!slots.size) return 0;
    }
    const statements: InStatement[] = [];
    // Coalesce contiguous slots into ranges to avoid one DELETE per show.
    const ranges: { start: string; stop: string }[] = [];
    for (const start of [...slots.keys()].sort()) {
        const stop = slots.get(start).stop;
        const last = ranges[ranges.length - 1];
        if (!last || last.stop < start) ranges.push({ start, stop });
        else if (stop > last.stop) last.stop = stop;
    }
    for (const {start, stop} of ranges) {
        statements.push({
            sql: "DELETE FROM epg_programs WHERE channel_id = ? AND source LIKE 'iptv-org:%' AND start >= ? AND start < ?",
            args: [id, start, stop]
        });
    }
    const rows = [...slots].map(([start, {p, stop}]) => [
        id, 'iptv-org:' + site, start, stop, p.titles[0].value,
        p.descriptions?.[0]?.value || '', p.subTitles?.[0]?.value || '',
        p.episodeNumbers?.[0]?.value || '', p.categories?.map((c: any) => c.value).join(', ') || '',
        p.ratings?.[0]?.value || '', p.icons?.[0]?.src || ''
    ]);
    for (let i = 0; i < rows.length; i += 80) {
        const chunk = rows.slice(i, i + 80);
        statements.push({
            sql: `INSERT INTO epg_programs (channel_id, source, start, stop, title, desc, sub_title, episode_num, category, rating, icon)
                  VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
            args: chunk.flat()
        });
    }
    await retrySqliteWrite(db, 'guide listings', writer => writer.batch(statements, 'write'));
    return slots.size;
}

// The grabber requests UTC calendar days. A future programme alone cannot
// certify coverage between now and the end of the requested window.
export async function guideCoverage(db: Client, ids: string[], days: number, now = Date.now()) {
    const from = guideTime(now);
    const until = guideTime(dayjs.utc(now).startOf('day').add(days, 'day'));
    const coverage = new Map<string, { current: boolean; complete: boolean; through: string }>();
    for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const rows = await db.execute({
            sql: `SELECT channel_id, start, stop FROM epg_programs
                  WHERE channel_id IN (${chunk.map(() => '?')}) AND stop > ? AND start < ?
                  ORDER BY channel_id, start, stop`,
            args: [...chunk, from, until]
        });
        for (const row of rows.rows) {
            const id = String(row.channel_id);
            const state = coverage.get(id) || { current: false, complete: false, through: from };
            if (String(row.start) <= state.through && String(row.stop) > state.through) {
                state.current = true;
                state.through = String(row.stop);
                state.complete = state.through >= until;
            }
            coverage.set(id, state);
        }
    }
    return coverage;
}

// Some providers return a rolling feed, stale listings or a single programme
// for every requested date. Only credit the date the listings actually cover.
export async function storeGrabDay(db: Client, id: string, site: string, date: dayjs.Dayjs,
    programmes: any[], fillGaps = false, now = Date.now(), requestedDates = [date]) {
    const from = Math.max(now, date.startOf('day').valueOf());
    const until = date.startOf('day').add(1, 'day').valueOf();
    const relevant = programmes.filter(p => p?.start && p.stop &&
        dayjs.utc(p.start).valueOf() < until && dayjs.utc(p.stop).valueOf() > from);
    let written = await replaceGuideSlots(db, id, site, relevant, fillGaps);
    // Broadcast days can extend past midnight UTC (or begin on the preceding
    // UTC day). Keep adjacent slots inside the requested dates without replacing
    // an explicit day's listings. A wholly unrelated response still counts as empty.
    if (written && requestedDates.length > 1) {
        const spill = programmes.filter(p => {
            if (!p?.start || !p.stop) return false;
            const start = dayjs.utc(p.start).valueOf();
            const stop = dayjs.utc(p.stop).valueOf();
            if (stop <= now || (start < until && stop > from)) return false;
            return requestedDates.some(d => start < d.add(1,'day').valueOf() && stop > d.valueOf());
        });
        written += await replaceGuideSlots(db, id, site, spill, true);
    }
    const state = (await guideCoverage(db, [id], 1, from)).get(id);
    return { written, complete: !!state?.complete };
}
