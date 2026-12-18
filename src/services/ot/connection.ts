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

function origin(value: string) {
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
        issuer: origin(TD_OT_ISSUER),
        origin: origin(TD_PUBLIC_ORIGIN),
        serverId: TD_OT_SERVER_ID,
        listed: env.TD_OT_LISTED === 'true',
    };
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
    return { viewer: digest(JSON.stringify([config.issuer, config.serverId, c.sub])), generation };
}
