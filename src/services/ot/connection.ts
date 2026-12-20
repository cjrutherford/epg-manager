import { EventEmitter } from 'node:events';
import { type JsonWebKey, createHash, createPublicKey, randomBytes, verify } from 'node:crypto';

export const clientId = 'tuner-daemon';
export const nonce = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

export interface Connection {
    issuer: string;
    origin: string;
    serverId: string;
    listed: boolean;
}

export function canonicalOrigin(value: string) {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.origin !== value || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
        throw new Error('Expected a canonical HTTPS origin');
    }
    return url.origin;
}

// Provisioning is explicit. A partial configuration must never open a protected server.
export function connection(env: NodeJS.ProcessEnv): Connection | null {
    const { TD_OT_ISSUER, TD_OT_SERVER_ID, TD_PUBLIC_ORIGIN } = env;
    if (!TD_OT_ISSUER && !TD_OT_SERVER_ID && !TD_PUBLIC_ORIGIN) return null;
    if (
        !TD_OT_ISSUER ||
        !TD_PUBLIC_ORIGIN ||
        !TD_OT_SERVER_ID ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(TD_OT_SERVER_ID)
    )
        throw new Error('Incomplete OT installation configuration');
    return {
        issuer: canonicalOrigin(TD_OT_ISSUER),
        origin: canonicalOrigin(TD_PUBLIC_ORIGIN),
        serverId: TD_OT_SERVER_ID,
        listed: env.TD_OT_LISTED === 'true',
    };
}

export interface SettingsStore {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
}

export interface PairedInstallation extends Connection {
    owner?: string;
    // The owner's OT account id, when the pairing result carries one.
    ownerId?: string;
}

export type Access = 'private' | 'members' | 'public';
export const ACCESS_LEVELS: readonly Access[] = ['private', 'members', 'public'];
export const validAccess = (value: unknown): value is Access => ACCESS_LEVELS.includes(value as Access);

/** First DNS label of an origin host, e.g. https://teevee.example.org gives "teevee". Never an IP. */
export function originLabel(origin: string | undefined) {
    if (!origin) return '';
    try {
        const host = new URL(origin).hostname;
        if (!host || host.includes(':') || /^[\d.]+$/.test(host)) return host === 'localhost' ? host : '';
        return host.split('.')[0].slice(0, 60);
    } catch {
        return '';
    }
}

/** A trimmed 1-60 character server name, or undefined when the value does not qualify. */
export function validName(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const name = value.trim();
    return name.length >= 1 && name.length <= 60 ? name : undefined;
}

const SERVER_ID = /^[a-zA-Z0-9_-]{1,128}$/;
export const validServerId = (value: unknown): value is string =>
    typeof value === 'string' && SERVER_ID.test(value);

/**
 * Holds the live OT connection. Environment variables win and make the holder
 * read-only. Otherwise the connection comes from the settings table and can
 * change at runtime. The Connection object is replaced, never mutated, so a
 * consumer can compare identity to notice a change.
 */
export class OtConnection extends EventEmitter {
    readonly managed: boolean;
    owner?: string;
    ownerId?: string;
    connectedAt?: string;
    // Outcome of the last installation report to OT, shown in Settings.
    report?: 'ok' | 'unsupported' | 'failed';
    private accessLevel: Access = 'members';
    private serverName?: string;
    private current: Connection | null;
    private readonly env: NodeJS.ProcessEnv;
    private readonly store?: SettingsStore;
    private readonly dbKeyFile?: string;
    private fixedKeyFile?: string;

    constructor(options: { env?: NodeJS.ProcessEnv; store?: SettingsStore; keyFile?: string } = {}) {
        super();
        this.env = options.env ?? {};
        this.store = options.store;
        this.dbKeyFile = options.keyFile;
        this.current = connection(this.env);
        this.managed = !!this.current;
    }

    // A fixed connection, as passed by callers that predate the holder.
    static fixed(config: Connection | null, keyFile = process.env.TD_OT_KEY_FILE) {
        const holder = new OtConnection();
        holder.current = config;
        (holder as { managed: boolean }).managed = true;
        holder.fixedKeyFile = keyFile;
        return holder;
    }

    get() {
        return this.current;
    }

    // Viewer sign-in needs a public origin. A LAN-only pairing still syncs.
    viewer() {
        return this.current?.origin ? this.current : null;
    }

    keyFile() {
        if (!this.current) return undefined;
        if (this.fixedKeyFile !== undefined) return this.fixedKeyFile;
        return this.managed ? this.env.TD_OT_KEY_FILE : this.dbKeyFile;
    }

    /** TD_OT_ACCESS wins over the stored setting and locks it. */
    get accessLocked() {
        return validAccess(this.env.TD_OT_ACCESS);
    }

    access(): Access {
        return validAccess(this.env.TD_OT_ACCESS) ? (this.env.TD_OT_ACCESS as Access) : this.accessLevel;
    }

    /** The name sent to OT. Defaults to the first label of the public origin, never the container hostname. */
    name() {
        return this.serverName || originLabel(this.current?.origin) || 'Tuner Daemon';
    }

    storedName() {
        return this.serverName;
    }

    async setAccess(level: Access) {
        await this.store?.set('ot.access', level);
        this.accessLevel = level;
        this.emit('access', level);
    }

    async setName(value: string | undefined) {
        await this.store?.set('ot.name', value ?? '');
        this.serverName = value;
        this.emit('name', this.name());
    }

    async load() {
        if (!this.store) return;
        const stored = (await this.store.get('ot.access')) || '';
        if (validAccess(stored)) this.accessLevel = stored;
        this.serverName = validName(await this.store.get('ot.name'));
        if (this.managed) return;
        const read = async (key: string) => (await this.store!.get('ot.' + key)) || '';
        const issuer = await read('issuer'),
            serverId = await read('server_id'),
            origin = await read('origin');
        if (!issuer || !validServerId(serverId)) return;
        try {
            this.current = {
                issuer: canonicalOrigin(issuer),
                origin: origin ? canonicalOrigin(origin) : '',
                serverId,
                listed: (await read('listed')) === 'true',
            };
        } catch {
            return;
        }
        this.owner = (await read('owner')) || undefined;
        this.ownerId = (await read('owner_id')) || undefined;
        this.connectedAt = (await read('connected_at')) || undefined;
        this.emit('change', this.current);
    }

    async set(result: PairedInstallation) {
        if (this.managed) throw new Error('OT connection is managed by environment');
        const connectedAt = new Date().toISOString();
        if (this.store) {
            const write = (key: string, value: string) => this.store!.set('ot.' + key, value);
            await write('issuer', result.issuer);
            await write('server_id', result.serverId);
            await write('origin', result.origin);
            await write('listed', String(result.listed));
            await write('owner', result.owner ?? '');
            await write('owner_id', result.ownerId ?? '');
            await write('connected_at', connectedAt);
        }
        this.owner = result.owner;
        this.ownerId = result.ownerId;
        this.connectedAt = connectedAt;
        this.current = { issuer: result.issuer, origin: result.origin, serverId: result.serverId, listed: result.listed };
        this.emit('change', this.current);
    }

    async clear() {
        if (this.managed) throw new Error('OT connection is managed by environment');
        if (this.store) {
            for (const key of ['issuer', 'server_id', 'origin', 'listed', 'owner', 'owner_id', 'connected_at'])
                await this.store.set('ot.' + key, '');
        }
        this.owner = this.ownerId = this.connectedAt = this.report = undefined;
        this.current = null;
        this.emit('change', null);
    }
}

export function authorize(config: Connection, state: string, verifier: string) {
    const query = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: config.origin + '/api/auth/ot/callback',
        state,
        code_challenge: digest(verifier),
        code_challenge_method: 'S256',
        server_id: config.serverId,
    });
    return config.issuer + '/api/oauth/authorize?' + query;
}

async function request(url: string, body?: URLSearchParams) {
    const response = await fetch(url, {
        method: body ? 'POST' : 'GET',
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('OT unavailable');
    return response.json();
}

export async function exchange(config: Connection, code: string, verifier: string) {
    const base = config.issuer + '/api/oauth/';
    const tokens = (await request(
        base + 'token',
        new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            code_verifier: verifier,
            redirect_uri: config.origin + '/api/auth/ot/callback',
        })
    )) as { scope: string; access_token: string };
    if (tokens.scope !== clientId) throw new Error('Unexpected scope');
    const jwks = (await request(base + 'jwks.json')) as { keys: JsonWebKey[] };
    return verifyIdentity(config, tokens.access_token, jwks.keys);
}

export function verifyIdentity(config: Connection, token: string, keys: JsonWebKey[]) {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid identity');
    const [header, body, sig] = parts;
    const meta = JSON.parse(Buffer.from(header, 'base64url').toString());
    const key = keys.find(
        (k: JsonWebKey & { kid?: string }) =>
            k.kid === meta.kid &&
            k.alg === 'EdDSA' &&
            k.use === 'sig' &&
            k.kty === 'OKP' &&
            k.crv === 'Ed25519'
    );
    if (
        !key ||
        !meta.kid ||
        meta.typ !== 'JWT' ||
        meta.alg !== 'EdDSA' ||
        !verify(
            null,
            Buffer.from(header + '.' + body),
            createPublicKey({ key, format: 'jwk' }),
            Buffer.from(sig, 'base64url')
        )
    ) {
        throw new Error('Invalid OT signature');
    }
    const c = JSON.parse(Buffer.from(body, 'base64url').toString());
    const now = Date.now() / 1000;
    if (
        c.iss !== config.issuer ||
        c.aud !== clientId ||
        c.client_id !== clientId ||
        c.server_id !== config.serverId ||
        c.consent !== true ||
        typeof c.sub !== 'string' ||
        !c.sub ||
        !Number.isSafeInteger(c.exp) ||
        c.exp <= now ||
        !Number.isSafeInteger(c.iat) ||
        c.iat > now + 30 ||
        c.iat >= c.exp ||
        (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > now))
    ) {
        throw new Error('Invalid OT identity or consent');
    }
    const generation =
        typeof c.sync_generation === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(c.sync_generation)
            ? String(c.sync_generation)
            : null;
    const label = [c.name, c.preferred_username, c.handle].find((v) => typeof v === 'string' && v.trim());
    const roles: unknown[] = Array.isArray(c.roles) ? c.roles : [];
    return {
        viewer: digest(JSON.stringify([config.issuer, config.serverId, c.sub])),
        generation,
        name: label ? String(label).trim().slice(0, 80) : '',
        // Only trusted because the whole token is signed by OT.
        moderator: c.moderator === true || roles.includes('moderator'),
    };
}
