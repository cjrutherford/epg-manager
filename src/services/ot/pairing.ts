import type { Express, RequestHandler } from 'express';
import { canonicalOrigin, clientId, digest, nonce, originLabel, OtConnection, validName, validServerId } from './connection';
import { fingerprint, loadKey, loadOrCreateKey, pairProof, publicKeyOf } from './installation-key';
import { installationSigner } from './playback-proof';

const DEFAULT_ISSUER = 'https://optimistic-tanuki.com';
const CALLBACK = '/api/ot/connect/callback';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const STATE_LIFETIME = 600000;

export interface PairOptions {
    ot: OtConnection;
    dir: string;
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    // Returns a reason when the admin password is too weak to protect a connected server.
    weakPassword?: () => boolean;
    // Called after a successful pairing, e.g. to report access level and name to OT.
    onPaired?: () => Promise<unknown> | void;
}

interface Attempt {
    mode: 'redirect' | 'device';
    status: 'pending' | 'connected' | 'error';
    reason?: string;
    userCode?: string;
    verificationUri?: string;
    verificationUriComplete?: string;
    expiresAt?: number;
    cancelled?: boolean;
}

interface PendingState {
    verifier: string;
    origin: string;
    listed: boolean;
    issuer: string;
    expires: number;
}

const wait = (ms: number) =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, ms).unref();
    });

export function mountOtPairing(app: Express, admin: RequestHandler, options: PairOptions) {
    const { ot, dir } = options;
    const env = options.env ?? process.env;
    const http = options.fetch ?? fetch;
    const sleep = options.sleep ?? wait;
    const now = options.now ?? Date.now;
    const states = new Map<string, PendingState>();
    let attempt: Attempt | undefined;
    let running: Promise<void> = Promise.resolve();

    const issuer = () => {
        try {
            return canonicalOrigin(ot.get()?.issuer || env.TD_OT_REGISTRATION_ISSUER || DEFAULT_ISSUER);
        } catch {
            return DEFAULT_ISSUER;
        }
    };

    async function post(url: string, body: URLSearchParams) {
        const response = await http(url, {
            method: 'POST',
            body,
            redirect: 'error',
            signal: AbortSignal.timeout(8000),
        });
        const data = (await response.json().catch(() => ({}))) as Record<string, any>;
        return { status: response.status, ok: response.ok, data };
    }

    // The installation result is trusted only when it describes the request we made.
    function result(data: Record<string, any>, expect: { issuer: string; origin: string }) {
        const found = data?.installation;
        if (
            data?.token_type !== 'tuner_installation' ||
            !found ||
            !validServerId(found.server_id) ||
            found.issuer !== expect.issuer ||
            (found.origin ?? '') !== expect.origin ||
            typeof found.listed !== 'boolean'
        )
            throw new Error('invalid_response');
        const owner = typeof found.owner?.handle === 'string' ? found.owner.handle.slice(0, 128) : undefined;
        // The account id, when OT sends one, identifies the owner for private servers. A handle is only a display name.
        const rawId = found.owner?.id ?? found.owner?.sub ?? found.owner?.account_id;
        const ownerId = typeof rawId === 'string' && rawId && rawId.length <= 256 ? rawId : undefined;
        return { issuer: expect.issuer, origin: expect.origin, serverId: found.server_id as string, listed: found.listed as boolean, owner, ownerId };
    }

    function startFields(
        key: ReturnType<typeof loadOrCreateKey>,
        input: { origin: string; listed: boolean; name: string; issuer: string }
    ) {
        const publicKey = publicKeyOf(key);
        const fields: Record<string, string> = {
            client_id: clientId,
            install: '1',
            client_name: input.name,
            public_key: publicKey,
            proof: pairProof(key, { issuer: input.issuer, origin: input.origin, publicKey }),
            listed: String(input.listed),
        };
        if (input.origin) fields.origin = input.origin;
        return { fields, publicKey };
    }

    function readInput(body: any, requireOrigin: boolean) {
        const listed = body?.listed === true;
        let origin = '';
        if (typeof body?.origin === 'string' && body.origin) {
            origin = canonicalOrigin(body.origin);
            if (!origin.startsWith('https:')) throw new Error('origin');
        } else if (requireOrigin) throw new Error('origin');
        // Never the container hostname: the admin's name, else the origin's first label.
        const name = validName(body?.name) || ot.storedName() || originLabel(origin) || 'Tuner Daemon';
        return { listed, name, origin };
    }

    function guard(res: any) {
        if (ot.managed) {
            res.status(409).json({ error: 'The OT connection is managed by environment variables' });
            return false;
        }
        if (ot.get()) {
            res.status(409).json({ error: 'Already connected. Disconnect first' });
            return false;
        }
        if (options.weakPassword?.()) {
            res.status(409).json({ error: 'Set a strong ADMIN_PASSWORD before connecting to OT' });
            return false;
        }
        return true;
    }

    function cancel() {
        if (attempt) attempt.cancelled = true;
        states.clear();
        attempt = undefined;
    }

    app.get('/api/ot/connection', admin, (_, res) => {
        const current = ot.get();
        const key = loadKey(dir);
        res.set('Cache-Control', 'no-store').json({
            connected: !!current,
            managed: ot.managed,
            issuer: issuer(),
            serverId: current?.serverId,
            origin: current?.origin,
            listed: current?.listed,
            owner: ot.owner,
            name: ot.name(),
            connectedAt: ot.connectedAt,
            fingerprint: key ? fingerprint(publicKeyOf(key)) : undefined,
        });
    });

    // Public: OT reads this to confirm a listed origin really holds the key.
    app.get('/api/ot/key', (_, res) => {
        const key = loadKey(dir);
        res.set('Cache-Control', 'no-store');
        if (!key) return res.sendStatus(404);
        res.json({ public_key: publicKeyOf(key) });
    });

    app.post('/api/ot/connect/redirect', admin, (req, res) => {
        if (!guard(res)) return;
        let input;
        try {
            input = readInput(req.body, true);
        } catch {
            return res.status(400).json({ error: 'A public HTTPS origin is required for browser redirect' });
        }
        try {
            const key = loadOrCreateKey(dir);
            const server = issuer();
            const { fields } = startFields(key, { ...input, issuer: server });
            for (const [k, v] of states) if (v.expires <= now()) states.delete(k);
            if (states.size >= 16) return res.sendStatus(429);
            cancel();
            const state = nonce(),
                verifier = nonce();
            states.set(state, {
                verifier,
                origin: input.origin,
                listed: input.listed,
                issuer: server,
                expires: now() + STATE_LIFETIME,
            });
            attempt = { mode: 'redirect', status: 'pending', expiresAt: now() + STATE_LIFETIME };
            const query = new URLSearchParams({
                response_type: 'code',
                client_id: clientId,
                install: '1',
                redirect_uri: input.origin + CALLBACK,
                state,
                code_challenge: digest(verifier),
                code_challenge_method: 'S256',
                client_name: fields.client_name,
                origin: input.origin,
                public_key: fields.public_key,
                listed: fields.listed,
                proof: fields.proof,
            });
            res.set('Cache-Control', 'no-store').json({ url: server + '/api/oauth/authorize?' + query });
        } catch {
            res.status(500).json({ error: 'Unable to prepare the connection' });
        }
    });

    // Public. The single-use state is the only credential, so it is checked first.
    app.get(CALLBACK, async (req, res) => {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        const done = (reason?: string) =>
            res.redirect(303, '/admin/settings?' + (reason ? 'ot=error&reason=' + reason : 'ot=connected'));
        const state = typeof req.query.state === 'string' ? req.query.state : '';
        const entry = states.get(state);
        states.delete(state);
        if (!entry || entry.expires <= now()) return done('invalid_state');
        const fail = (reason: string) => {
            if (attempt && !attempt.cancelled) Object.assign(attempt, { status: 'error', reason });
            return done(reason);
        };
        if (typeof req.query.error === 'string') return fail('access_denied');
        const code = typeof req.query.code === 'string' ? req.query.code : '';
        if (!code || ot.managed || ot.get()) return fail('invalid_request');
        try {
            const key = loadOrCreateKey(dir);
            const publicKey = publicKeyOf(key);
            const response = await post(
                entry.issuer + '/api/oauth/token',
                new URLSearchParams({
                    grant_type: 'authorization_code',
                    code,
                    code_verifier: entry.verifier,
                    redirect_uri: entry.origin + CALLBACK,
                    client_id: clientId,
                    proof: pairProof(key, {
                        issuer: entry.issuer,
                        origin: entry.origin,
                        publicKey,
                        codeHash: digest(code),
                    }),
                })
            );
            if (!response.ok) return fail('exchange_failed');
            await ot.set(result(response.data, { issuer: entry.issuer, origin: entry.origin }));
            void Promise.resolve(options.onPaired?.()).catch(() => {});
            if (attempt && !attempt.cancelled) attempt.status = 'connected';
            return done();
        } catch {
            return fail('exchange_failed');
        }
    });

    async function poll(a: Attempt, deviceCode: string, interval: number, expect: { issuer: string; origin: string }) {
        const key = loadOrCreateKey(dir);
        const publicKey = publicKeyOf(key);
        const fail = (reason: string) => {
            if (!a.cancelled) Object.assign(a, { status: 'error', reason });
        };
        for (;;) {
            await sleep(interval);
            if (a.cancelled) return;
            if (now() >= a.expiresAt!) return fail('expired');
            let response;
            try {
                response = await post(
                    expect.issuer + '/api/oauth/token',
                    new URLSearchParams({
                        grant_type: DEVICE_GRANT,
                        device_code: deviceCode,
                        client_id: clientId,
                        proof: pairProof(key, { ...expect, publicKey, codeHash: digest(deviceCode) }),
                    })
                );
            } catch {
                continue; // OT briefly unreachable. Keep trying until the code expires.
            }
            if (a.cancelled) return;
            if (response.ok) {
                try {
                    await ot.set(result(response.data, expect));
                    void Promise.resolve(options.onPaired?.()).catch(() => {});
                    a.status = 'connected';
                } catch {
                    fail('invalid_response');
                }
                return;
            }
            switch (response.data.error) {
                case 'authorization_pending':
                    break;
                case 'slow_down':
                    interval += 5000;
                    break;
                case 'access_denied':
                    return fail('access_denied');
                case 'expired_token':
                    return fail('expired');
                default:
                    if (response.status < 500) return fail('rejected');
            }
        }
    }

    app.post('/api/ot/connect/device', admin, async (req, res) => {
        if (!guard(res)) return;
        let input;
        try {
            input = readInput(req.body, false);
        } catch {
            return res.status(400).json({ error: 'The origin must be a canonical HTTPS origin' });
        }
        try {
            const key = loadOrCreateKey(dir);
            const server = issuer();
            const { fields, publicKey } = startFields(key, { ...input, issuer: server });
            const start = await post(server + '/api/oauth/device/code', new URLSearchParams(fields));
            const d = start.data;
            if (
                !start.ok ||
                typeof d.device_code !== 'string' ||
                typeof d.user_code !== 'string' ||
                typeof d.verification_uri !== 'string' ||
                typeof d.verification_uri_complete !== 'string'
            )
                return res.status(502).json({ error: 'Optimistic Tanuki did not start pairing' });
            const lifetime = Math.min(Number(d.expires_in) || 600, 900);
            const interval = Math.max(Number(d.interval) || 5, 1) * 1000;
            cancel();
            const a: Attempt = {
                mode: 'device',
                status: 'pending',
                userCode: d.user_code,
                verificationUri: d.verification_uri,
                verificationUriComplete: d.verification_uri_complete,
                expiresAt: now() + lifetime * 1000,
            };
            attempt = a;
            running = poll(a, d.device_code, interval, { issuer: server, origin: input.origin }).catch(() => {
                if (!a.cancelled) Object.assign(a, { status: 'error', reason: 'failed' });
            });
            res.set('Cache-Control', 'no-store').json({
                user_code: a.userCode,
                verification_uri: a.verificationUri,
                verification_uri_complete: a.verificationUriComplete,
                expires_in: lifetime,
                fingerprint: fingerprint(publicKey),
            });
        } catch {
            res.status(502).json({ error: 'Optimistic Tanuki is unreachable' });
        }
    });

    app.get('/api/ot/connect/status', admin, (_, res) => {
        res.set('Cache-Control', 'no-store').json(
            attempt
                ? {
                      status: attempt.status,
                      mode: attempt.mode,
                      reason: attempt.reason,
                      userCode: attempt.status === 'pending' ? attempt.userCode : undefined,
                      verificationUriComplete:
                          attempt.status === 'pending' ? attempt.verificationUriComplete : undefined,
                      expiresAt: attempt.expiresAt,
                  }
                : { status: ot.get() ? 'connected' : 'idle' }
        );
    });

    app.post('/api/ot/disconnect', admin, async (_, res) => {
        if (ot.managed) return res.status(409).json({ error: 'The OT connection is managed by environment variables' });
        const current = ot.get();
        cancel();
        if (!current) return res.sendStatus(204);
        let warning: string | undefined;
        try {
            const file = ot.keyFile();
            if (!file) throw new Error('no key');
            const token = installationSigner(file, current.serverId)('tuner-admin', {});
            const response = await http(current.issuer + '/api/tuner/v1/disconnect', {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + token },
                redirect: 'error',
                signal: AbortSignal.timeout(8000),
            });
            if (!response.ok && response.status !== 410) throw new Error('rejected');
        } catch {
            warning = 'Optimistic Tanuki could not be reached. Remove this server there if it still appears.';
            console.warn('[OT] Disconnect was not confirmed by Optimistic Tanuki; clearing local configuration.');
        }
        await ot.clear();
        res.json({ success: true, warning });
    });

    return { idle: () => running };
}
