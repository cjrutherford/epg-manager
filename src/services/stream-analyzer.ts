import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import ipaddr from 'ipaddr.js';

type Input = { id: string; url: string; userAgent?: string; referrer?: string };
type Verdict = { state: 'working' | 'broken' | 'restricted' | 'uncertain'; reason: string };
type Observation = Verdict & { live?: { key: string; threshold: number } };
type Result = Verdict & { id: string; checkedAt: number; latencyMs: number };
type Sample = { status: number; data: Buffer; location?: string; truncated?: boolean };
type Reader = (url: URL, input: Input, signal: AbortSignal) => Promise<Sample>;

export function publicAddress(address: string) {
    return ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast';
}

class PrivateEndpoint extends Error {}

// Pin each connection to a checked address. Providers can redirect, and
// playlists can reference an unrelated host for the next media segment.
const readSample: Reader = async (url, input, signal) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await lookup(host, { all: true, verbatim: false });
    signal.throwIfAborted();
    if (!addresses.length || !addresses.every(a => publicAddress(a.address))) throw new PrivateEndpoint();
    const pinned = addresses[0];
    return new Promise((resolve, reject) => {
        const request = url.protocol === 'https:' ? https.get : http.get;
        const req = request(url, {
            signal, agent: false, family: pinned.family,
            lookup: (_name, _options, done) => done(null, pinned.address, pinned.family),
            headers: {
                'User-Agent': input.userAgent || 'TunerDaemon/1.0',
                'Accept-Encoding': 'identity',
                ...(input.referrer ? { Referer: input.referrer } : {})
            }
        }, response => {
            const status = response.statusCode || 0;
            const chunks: Buffer[] = [];
            let size = 0;
            const finish = (truncated = false) => {
                resolve({ status, data: Buffer.concat(chunks), location: response.headers.location, truncated });
                response.destroy();
            };
            response.on('error', reject);
            if (status < 200 || status >= 300) return finish();
            response.on('data', (chunk: Buffer) => {
                const part = chunk.subarray(0, 131072 - size);
                chunks.push(part);
                size += part.length;
                if (size >= 131072 || (size >= 4096 && !Buffer.concat(chunks, 32).toString().trimStart().startsWith('#EXTM3U'))) finish(true);
            });
            response.on('end', () => finish());
        });
        req.on('error', reject);
    });
};

function isMedia(data: Buffer) {
    if (data.length < 12) return false;
    if (['ftyp', 'moof', 'styp', 'mdat', 'sidx'].includes(data.toString('ascii', 4, 8))) return true;
    for (let i = 0; i < 188 && i + 376 < data.length; i++) {
        if (data[i] === 71 && data[i + 188] === 71 && data[i + 376] === 71) return true;
    }
    return false;
}

export async function inspectStream(input: Input, signal: AbortSignal, read: Reader = readSample): Promise<Observation> {
    const uncertain = (reason: string): Verdict => ({ state: 'uncertain', reason });
    try {
        let url = new URL(input.url);
        let redirects = 0, playlists = 0;
        let live: Observation['live'];
        for (;;) {
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
                return uncertain('Unsupported stream address');
            const { status, data, location, truncated } = await read(url, input, signal);
            if (status >= 300 && status < 400 && location && ++redirects <= 4) {
                url = new URL(location, url);
                continue;
            }
            if ([401, 403, 451].includes(status)) return { state: 'restricted', reason: 'Access denied · HTTP ' + status };
            if (status === 404 || status === 410) return { state: 'broken', reason: (playlists ? 'Media missing' : 'Stream missing') + ' · HTTP ' + status };
            if (status < 200 || status >= 300) return uncertain('Provider returned HTTP ' + status);
            if (isMedia(data)) return { live, state: 'working', reason: playlists ? 'HLS media received' : 'Media received' };
            const body = data.toString().trim();
            if (/^<(?:!doctype html|html)/i.test(body)) return uncertain('Web page returned instead of video');
            if (!body.startsWith('#EXTM3U')) return uncertain(data.length ? 'Unrecognized media format' : 'Empty response');
            if (++playlists > 3 || truncated) return uncertain('Playlist exceeds inspection limit');
            const lines = body.split(/\r?\n/).map(s => s.trim());
            const paths = lines.filter(s => s && !s.startsWith('#'));
            if (!paths.length) return uncertain('Playlist has no media yet');
            if (/#EXT-X-KEY:.*METHOD=(?!NONE)/i.test(body)) return uncertain('Encrypted media');
            const master = body.includes('#EXT-X-STREAM-INF:');
            if (!master && !body.includes('#EXT-X-ENDLIST')) {
                // Compare two independent probes instead of holding a connection
                // open for several target durations on every channel.
                const duration = Number(/#EXT-X-TARGETDURATION:(\d+)/.exec(body)?.[1]) || 10;
                live = {
                    key: createHash('sha256').update(input.url).update(body).digest('hex'),
                    threshold: Math.max(30000, duration * 4000)
                };
            }
            url = new URL(master ? paths[0] : paths[paths.length - 1], url);
        }
    } catch (e) {
        if (e instanceof PrivateEndpoint) return uncertain('Private network skipped');
        return uncertain(signal.aborted ? 'Timed out' : 'Connection failed');
    }
}

export class StreamAnalyzer {
    private controller?: AbortController;
    private results = new Map<string, Result>();
    private manifests = new Map<string, {key: string; since: number}>();
    private total = 0;
    private completed = 0;
    constructor(private inspect = inspectStream) {}

    snapshot() {
        return { running: !!this.controller, total: this.total, completed: this.completed, results: [...this.results.values()] };
    }

    cancel() { this.controller?.abort(); }

    start(inputs: Input[]) {
        if (this.controller || !inputs.length) return false;
        const job = this.controller = new AbortController();
        this.total = inputs.length;
        this.completed = 0;
        let next = 0;
        const worker = async () => {
            while (!job.signal.aborted && next < inputs.length) {
                const input = inputs[next++];
                const started = Date.now();
                const signal = AbortSignal.any([job.signal, AbortSignal.timeout(12000)]);
                // Bound DNS time too, since OS resolution can outlive a socket.
                const verdict = await Promise.race([
                    this.inspect(input, signal).catch((): Observation => ({state:'uncertain', reason:'Inspection failed'})),
                    new Promise<Observation>(resolve => signal.addEventListener('abort', () =>
                        resolve({state: 'uncertain', reason: 'Timed out'}), {once:true}))
                ]);
                if (job.signal.aborted) return;
                const checkedAt = Date.now();
                let {state, reason} = verdict;
                if (verdict.live) {
                    const previous = this.manifests.get(input.id);
                    if (previous?.key !== verdict.live.key) {
                        this.manifests.set(input.id, {key:verdict.live.key, since:checkedAt});
                    } else if (checkedAt - previous.since >= verdict.live.threshold) {
                        state = 'uncertain';
                        reason = 'Live playlist has not advanced since a previous check';
                    }
                } else {
                    this.manifests.delete(input.id);
                }
                this.results.set(input.id, { state, reason, id: input.id, checkedAt, latencyMs: checkedAt - started });
                this.completed++;
            }
        };
        void Promise.all(Array.from({length: Math.min(4, inputs.length)}, worker))
            .finally(() => { this.controller = undefined; });
        return true;
    }
}
