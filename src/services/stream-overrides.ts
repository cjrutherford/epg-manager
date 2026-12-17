import { readFileSync } from 'fs';
import { join } from 'path';
import { DB_DIR } from '../db';

type Source = { url: string; userAgent?: string; referrer?: string };
type Rules = Record<string, Source & { replaces: string }>;

// Keep a verified alternate across playlist reloads. Stop applying it as soon
// as the provider replaces the broken URL or reuses the channel ID.
export function readStreamOverrides(): Rules {
    try {
        return JSON.parse(readFileSync(join(DB_DIR, 'stream-overrides.json'), 'utf8')) || {};
    } catch (error: any) {
        if (error.code !== 'ENOENT') console.warn('Cannot read stream-overrides.json');
        return {};
    }
}

export function streamSource(id: string, url: string, rules = readStreamOverrides()): Source {
    const source = rules[id];
    if (source?.replaces !== url || !/^https?:\/\//i.test(source.url) ||
        [source.url, source.referrer, source.userAgent].some(v => v != null &&
            (typeof v !== 'string' || /[\r\n\0]/.test(v)))) return { url };
    return source;
}

export function inputHeaders(source: Source): string[] {
    return [...(source.userAgent ? ['-user_agent', source.userAgent] : []),
        ...(source.referrer ? ['-referer', source.referrer] : [])];
}

export function playlistSource(source: Source): string {
    return [source.referrer && '#EXTVLCOPT:http-referrer=' + source.referrer,
        source.userAgent && '#EXTVLCOPT:http-user-agent=' + source.userAgent, source.url].filter(Boolean).join('\n');
}
