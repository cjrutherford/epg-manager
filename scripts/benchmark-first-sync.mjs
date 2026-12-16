#!/usr/bin/env node
/**
 * First-sync benchmark.
 *
 * Gate 2 is "first sync under two minutes on a clean install". This script
 * measures the wall-clock time from POST /api/sync until the server emits its
 * `report` event, against an empty database.
 *
 * Modes:
 *   synthetic   local M3U + XMLTV fixture, no external network
 *   scraper     local slow, empty and healthy scrapers, cold and warm runs
 *   builtin     built-in Pluto TV + Plex TV + the first built-in guide source
 *   user        BENCH_PLAYLIST_URL and optional BENCH_GUIDE_URL
 *
 * Usage:
 *   node scripts/benchmark-first-sync.mjs synthetic
 *   node scripts/benchmark-first-sync.mjs builtin
 *   BENCH_PLAYLIST_URL=... BENCH_GUIDE_URL=... \
 *     node scripts/benchmark-first-sync.mjs user
 *
 * Every run starts its own API on a temporary database and kills it on exit.
 */
import { createClient } from '@libsql/client';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const MODE = process.argv[2] || 'synthetic';
const local = MODE === 'synthetic' || MODE === 'scraper';
let requests = 0;
let peakRss = 0;
const API_PORT = 45350;
const FIXTURE_PORT = 45351;
const BASE = `http://127.0.0.1:${API_PORT}`;
const PASSWORD = 'benchmark-password';

function log(message) {
    console.log(`[benchmark] ${message}`);
}

function startFixtureServer() {
    const channels = MODE === 'scraper' ? 3 : 60;
    const playlist = ['#EXTM3U'];
    const guide = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv>'];
    const now = new Date();
    now.setUTCMinutes(0, 0, 0);
    for (let i = 1; i <= channels; i++) {
        const id = MODE === 'scraper' && i === 1 ? 'MSNOW.us@SD' : `bench.ch${i}`;
        // One station has no ID and an unrelated on-screen title. Its only
        // guide link is the tvg-name alias carried through playlist staging.
        const aliasOnly = MODE === 'synthetic' && i === 1;
        playlist.push(`#EXTINF:-1 tvg-id="${aliasOnly ? '' : id}" tvg-name="Bench Channel ${i}" group-title="Bench",${aliasOnly ? 'Local relay' : 'Bench Channel ' + i}`);
        playlist.push(`http://127.0.0.1:${FIXTURE_PORT}/stream/${i}.m3u8`);
        guide.push(`  <channel id="${id}"><display-name>Bench Channel ${i}</display-name></channel>`);
        for (let h = 0; h < 6; h++) {
            const start = new Date(now.getTime() + h * 3600_000);
            const stop = new Date(start.getTime() + 3600_000);
            const stamp = date => date.toISOString().replace(/[-:T]/g, '').replace(/\.\d{3}Z$/, ' +0000');
            guide.push(`  <programme start="${stamp(start)}" stop="${stamp(stop)}" channel="${id}"><title>Bench Show ${h + 1}</title><desc>Benchmark programme.</desc></programme>`);
        }
    }
    guide.push('</tv>');
    const files = {
        '/playlist.m3u': playlist.join('\n'),
        '/guide.xml': guide.join('\n')
    };
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            if (req.url.startsWith('/scraper/')) {
                requests++;
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                setTimeout(() => res.end('fixture'), req.url.includes('slow') ? 250 : 0);
                return;
            }
            if (req.url === '/guide.xml') requests++;
            const body = files[req.url];
            if (!body) { res.writeHead(404); res.end(); return; }
            res.writeHead(200, { 'Content-Type': req.url.endsWith('.xml') ? 'application/xml' : 'audio/x-mpegurl' });
            res.end(body);
        });
        server.listen(FIXTURE_PORT, '127.0.0.1', () => resolve(server));
    });
}

async function waitForHealth(timeoutMs = 60_000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        try {
            const response = await fetch(`${BASE}/api/health`);
            if (response.ok) return;
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 500));
    }
    throw new Error('API did not become healthy');
}

async function login() {
    const response = await fetch(`${BASE}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: PASSWORD })
    });
    const body = await response.json();
    if (!body.token) throw new Error(`login failed: ${JSON.stringify(body)}`);
    return body.token;
}

async function api(token, method, url, data) {
    const response = await fetch(`${BASE}${url}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(data ? { 'Content-Type': 'application/json' } : {}) },
        body: data ? JSON.stringify(data) : undefined
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${JSON.stringify(body)}`);
    return body;
}

async function addSource(token, descriptor) {
    log(`adding ${descriptor.label}`);
    const result = await api(token, 'POST', '/api/sources', { descriptor });
    if (result.ok === false) throw new Error(`source rejected: ${result.error || JSON.stringify(result)}`);
}

async function builtinDescriptors(token) {
    const catalog = await api(token, 'GET', '/api/sources/catalog');
    const pick = (id) => {
        const entry = catalog.find(item => item.id === id);
        if (!entry) throw new Error(`catalog entry ${id} missing`);
        return {
            ...entry,
            enabled: true,
            category: undefined,
            host: undefined,
            channelCountEstimate: undefined
        };
    };
    const guide = catalog.find(item => item.category === 'guide');
    if (!guide) throw new Error('no built-in guide source');
    return [
        pick('fast-plutotv'),
        pick('fast-plex'),
        { ...guide, enabled: true, category: undefined, host: undefined, channelCountEstimate: undefined }
    ];
}

async function waitForReport(timeoutMs = 180_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(`${BASE}/api/progress`, { signal: controller.signal });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let split;
            while ((split = buffer.indexOf('\n\n')) >= 0) {
                const chunk = buffer.slice(0, split);
                buffer = buffer.slice(split + 2);
                if (chunk.includes('event: report')) {
                    const data = chunk.split('\n').find(line => line.startsWith('data: '));
                    return data ? JSON.parse(data.slice(6)) : {};
                }
            }
        }
        throw new Error('progress stream closed before report');
    } finally {
        clearTimeout(timer);
        controller.abort();
    }
}

async function seedScrapers(dbDir) {
    const db = createClient({url: 'file:' + path.join(dbDir, 'local.db')});
    try {
        for (const [site, priority, ids] of [['empty', 100, [1]], ['slow', 90, [2]], ['healthy', 10, [1,3]]]) {
            const dir = path.join(dbDir, 'iptv-org-epg', 'sites', site);
            fs.mkdirSync(dir, {recursive: true});
            fs.writeFileSync(path.join(dir, site + '.config.js'), `module.exports = {
                site: '${site}',
                url: ({channel}) => 'http://127.0.0.1:${FIXTURE_PORT}/scraper/${site}/' + channel.site_id,
                parser: ({date}) => '${site}' === 'empty' || date.valueOf() !== date.startOf('day').valueOf() ? [] : [{
                    title: 'Fixture ${site}', start: date.startOf('day'), stop: date.startOf('day').add(1,'day')
                }]
            }`);
            await db.execute({sql:'INSERT INTO sources(key,provider,site,label,priority) VALUES (?,?,?,?,?)',
                args:[site,'iptv-org',site,site,priority]});
            for (const id of ids) await db.execute({
                sql:'INSERT INTO epg_source_channels(source_key,provider,name,xmltv_id,lang,site,site_id) VALUES (?,?,?,?,?,?,?)',
                args:[site,'iptv-org',id === 1 ? 'MS NOW' : 'Bench Channel ' + id,
                    id === 1 ? (site === 'empty' ? 'MSNOW.us@SD' : 'MSNBC.us@SD') : 'bench.ch' + id,'en',site,String(id)]
            });
        }
    } finally { db.close(); }
}

async function main() {
    if (!['synthetic', 'scraper', 'builtin', 'user'].includes(MODE)) {
        throw new Error(`unknown mode "${MODE}" (expected synthetic, scraper, builtin or user)`);
    }
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), `tuner-bench-${MODE}-`));
    log(`database ${dbDir}`);
    const fixture = local ? await startFixtureServer() : null;
    const server = spawn(process.execPath, ['--require', 'ts-node/register', 'src/server.ts'], {
        cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
        env: {
            ...process.env,
            DB_DIR: dbDir,
            ...(local ? { SKIP_IPTV_ORG_UPDATE: '1' } : {}),
            API_PORT: String(API_PORT),
            ADMIN_PASSWORD: PASSWORD,
            MAX_ACTIVE_STREAMS: '2',
            LOG_LEVEL: 'warning'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stdout.on('data', data => {
        for (const match of String(data).matchAll(/rss=([0-9.]+) MB/g)) peakRss = Math.max(peakRss, Number(match[1]));
        process.stderr.write(`[api] ${data}`);
    });
    server.stderr.on('data', data => process.stderr.write(`[api] ${data}`));

    try {
        await waitForHealth();
        const token = await login();
        await api(token, 'POST', '/api/config', { metadata_enrichment_enabled: false, epg_days: 1 });

        let playlistUrls = [];
        if (MODE === 'scraper') {
            await seedScrapers(dbDir);
            playlistUrls = [`http://127.0.0.1:${FIXTURE_PORT}/playlist.m3u`];
        } else if (MODE === 'synthetic') {
            playlistUrls = [`http://127.0.0.1:${FIXTURE_PORT}/playlist.m3u`];
            await addSource(token, {
                id: 'bench-guide', kind: 'xmltv', label: 'Synthetic Guide',
                provides: ['guide'], enabled: true, priority: 0,
                fetch: { url: `http://127.0.0.1:${FIXTURE_PORT}/guide.xml`, refresh: '12h', conditional: false }
            });
        } else if (MODE === 'builtin') {
            const descriptors = await builtinDescriptors(token);
            for (const descriptor of descriptors.filter(item => item.provides.includes('guide'))) {
                await addSource(token, descriptor);
            }
            playlistUrls = descriptors
                .filter(item => item.provides.includes('channels'))
                .map(item => item.fetch.url);
        } else {
            const playlist = process.env.BENCH_PLAYLIST_URL;
            if (!playlist) throw new Error('BENCH_PLAYLIST_URL is required for user mode');
            playlistUrls = [playlist];
            if (process.env.BENCH_GUIDE_URL) {
                await addSource(token, {
                    id: 'bench-guide', kind: 'xmltv', label: 'User Guide',
                    provides: ['guide'], enabled: true, priority: 0,
                    fetch: { url: process.env.BENCH_GUIDE_URL, refresh: '12h', conditional: false }
                });
            }
        }
        // The full-sync pipeline still reads the configured playlist list (the
        // registry save reconciles sources from it), so set both paths here.
        await api(token, 'POST', '/api/config', { playlist_urls: playlistUrls });

        const runs = MODE === 'scraper' ? ['cold', 'warm'] : MODE === 'synthetic' ? ['cold', 'grab'] : ['cold'];
        for (const run of runs) {
            requests = 0;
            peakRss = 0;
            const reportPromise = waitForReport();
            const started = Date.now();
            await api(token, 'POST', run === 'grab' ? '/api/grab' : '/api/sync');
            const report = await reportPromise;
            const seconds = (Date.now() - started) / 1000;
            const data = await api(token, 'GET', '/api/has-data');
            console.log(JSON.stringify({
                mode: MODE, run, requests, peakLoggedRssMB: peakRss,
                seconds: Number(seconds.toFixed(3)),
                underTwoMinutes: seconds < 120,
                hasData: data,
                report
            }, null, 2));
            if (local) {
                const xml = fs.readFileSync(path.join(dbDir, 'epg.xml'), 'utf8');
                const expected = MODE === 'scraper' ? 3 : 360;
                if ((xml.match(/<programme /g) || []).length !== expected) throw new Error('Unexpected XMLTV coverage');
                if (MODE === 'synthetic' && report.channelsMatched !== 60) throw new Error('Playlist alias was not matched');
                if (run === 'grab' && (requests !== 1 || report.direct?.programmes !== 360 ||
                    !report.filesGenerated.includes('epg.xml'))) throw new Error('Standalone grab did not refresh direct guide');
                if (MODE === 'scraper' && !/<programme [^>]*channel="MSNOW.us@SD">/.test(xml))
                    throw new Error('Legacy provider did not export under the requested MS NOW ID');
                if (MODE === 'scraper' && (run === 'cold' ? report.grab.successful !== 3 || report.grab.attempts !== 4
                    : report.grab.fresh !== 3 || requests !== 0)) throw new Error('Unexpected scraper outcome');
            }
        }
    } finally {
        server.kill('SIGTERM');
        fixture?.close();
        fs.rmSync(dbDir, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(`[benchmark] ${error.stack || error.message}`);
    process.exit(1);
});
