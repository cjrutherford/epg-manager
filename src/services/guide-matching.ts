// IPTV-org identifies stations as Station.cc@Feed. Keep the region and feed
// separate from the lossy lookup key used to find possible aliases.
const aliases: Record<string, string> = {
    USA: 'US', UK: 'GB', CANADA: 'CA', FRANCE: 'FR', GERMANY: 'DE',
    SPAIN: 'ES', MEXICO: 'MX', ITALY: 'IT'
};

export function guideCountry(id: string): string {
    const code = /\.([a-z]{2}|usa)(?:\d+)?(?:@[^@]*)?$/i.exec(id)?.[1]?.toUpperCase() || '';
    return aliases[code] || code;
}

export function streamCountry(channel: any): string {
    const tag = /\b(US|USA|UK|GB|CA|CANADA|FR|FRANCE|DE|GERMANY|ES|SPAIN|MX|MEXICO|IT|ITALY)\b/i
        .exec([channel.name, channel.group_title].join(' '))?.[1]?.toUpperCase() || '';
    return guideCountry(String(channel.tvg_id || '')) || aliases[tag] || tag;
}

function feed(id: string, name: string) {
    const tag = id.split('@')[1]?.toUpperCase().replace(/^(?:UHD|HD|SD)|(?:UHD|HD|SD)$/g, '') || '';
    if (tag && !['US', 'USA', 'WEB', 'UHD', '4K'].includes(tag)) {
        return ({ENGLISH:'EN', SPANISH:'ES', EASTERN:'EAST', WESTERN:'WEST'} as Record<string,string>)[tag] || tag;
    }
    if (/\b(?:Spanish|Espa[nñ]ol)\b/i.test(name)) return 'ES';
    if (/\bEnglish\b/i.test(name)) return 'EN';
    return /\b(EAST|WEST)(?:ERN)?\b/i.exec(name)?.[1]?.toUpperCase() || '';
}

export function conflictingFeed(ch: any, candidate: any): boolean {
    const requested = feed(String(ch.tvg_id || ''), [ch.name, ch.tvg_name].join(' '));
    const offered = feed(String(candidate.xmltv_id || ''), String(candidate.name || ''));
    if (requested && offered) return requested !== offered;
    if (requested === 'EAST' || requested === 'WEST') return true;
    if (requested && !offered && ['EN', 'ES'].includes(requested)) {
        // A translated listing for a generic feed does not establish that
        // it carries the schedule of a separate language-specific station.
        return true;
    }
    // A named regional or event feed cannot be inferred from the base ID.
    return !!ch.tvg_id && !!candidate.xmltv_id && (requested !== offered)
        && (String(ch.tvg_id).includes('@') || String(candidate.xmltv_id).includes('@'));
}

function compact(name: string) {
    return name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function grams(key: string) {
    const keys = new Set<string>();
    for (let i = 0; i <= key.length - 3; i++) keys.add(key.slice(i, i + 3));
    return keys;
}

// A substring match on a generic word like "Music" isn't sufficient evidence.
// Score the entire name, symmetrically, after the inverted index narrows it.
function distance(a: string, b: string) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let diagonal = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const previous = row[j];
            row[j] = Math.min(row[j] + 1, row[j-1] + 1, diagonal + Number(a[i-1] !== b[j-1]));
            diagonal = previous;
        }
    }
    return row[b.length];
}

export class GuideNameIndex {
    private entries = new Map<string, any[]>();
    private postings = new Map<string, string[]>();

    add(name: string, candidate: any) {
        const key = compact(name);
        if (!key) return;
        const existing = this.entries.get(key);
        if (existing) {
            existing.push(candidate);
            return;
        }
        this.entries.set(key, [candidate]);
        for (const gram of grams(key)) {
            const list = this.postings.get(gram) || [];
            list.push(key);
            this.postings.set(gram, list);
        }
    }

    search(name: string, visit: (candidate: any, error: number) => void) {
        const query = compact(name);
        if (!query) return;
        const exact = this.entries.get(query);
        if (exact) for (const row of exact) visit(row, 0);
        // Preserve acronyms and numbered stations. Even a one-character change
        // can mean a different local affiliate or a different sports channel.
        if (query.length < 6 || query.length > 100) return;
        const overlap = new Map<string, number>();
        const tokens = grams(query);
        for (const gram of tokens) {
            for (const key of this.postings.get(gram) || []) {
                if (key !== query && Math.abs(key.length - query.length) <= query.length * .25)
                    overlap.set(key, (overlap.get(key) || 0) + 1);
            }
        }
        const numbers = query.match(/\d+/g)?.join(',');
        for (const [key, count] of overlap) {
            if (count < tokens.size * .35 || numbers !== key.match(/\d+/g)?.join(',')) continue;
            const error = distance(query, key) / Math.max(query.length, key.length);
            if (error > .25) continue;
            for (const row of this.entries.get(key)!) visit(row, error);
        }
    }
}

// Verified simulcast IDs only. TV Passport station 6995 is branded MS NOW
// but still filed under MSNBC.us@SD. Never expand by station prefix.
const usNewsIds = ['MSNOW.us@SD', 'MSNBC.us@SD'];

export function guideLookupIds(id: string): string[] {
    return usNewsIds.some(key => key.toLowerCase() === id.toLowerCase())
        ? [...new Set([id, ...usNewsIds])] : [id];
}

export function rebrandedGuide(ch: any, names: string[], byId: Map<string, any>) {
    const country = streamCountry(ch);
    if (country && country !== 'US') return;
    const id = String(ch.tvg_id || '').trim();
    const station = /^ms\s*(?:now|nbc)(?:\.us)?(?:@(?:sd|hd))?$/i;
    if (id ? !station.test(id) : !names.some(name => station.test(name))) return;
    // cleanName strips time-shift tags, so check the original fields too.
    if (/\b(?:east|west|international|canada)\b/i.test([ch.name, ch.tvg_name].join(' '))) return;
    for (const key of usNewsIds) {
        const row = byId.get(key.toLowerCase());
        if (row) return row;
    }
}
