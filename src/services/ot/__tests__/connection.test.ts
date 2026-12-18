import { generateKeyPairSync, sign } from 'node:crypto';
import { authorize, connection, digest, verifyIdentity } from '../connection';
import { ViewerActivity } from '../../viewer-activity';

const config = {
    issuer: 'https://ot.example',
    origin: 'https://tv.example',
    serverId: 'installation-a',
    listed: false,
};
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'key', use: 'sig', alg: 'EdDSA' }];
function token(fields = {}) {
    const now = Math.floor(Date.now() / 1000);
    const data = [
        { alg: 'EdDSA', typ: 'JWT', kid: 'key' },
        {
            iss: config.issuer,
            aud: 'tuner-daemon',
            client_id: 'tuner-daemon',
            sub: 'viewer',
            server_id: config.serverId,
            consent: true,
            exp: now + 60,
            iat: now,
            ...fields,
        },
    ]
        .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
        .join('.');
    return data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url');
}
test('standalone is the default and partial opt-in cannot open the installation', () => {
    expect(connection({})).toBeNull();
    expect(() => connection({ TD_OT_ISSUER: config.issuer })).toThrow();
    const url = new URL(authorize(config, 'state', 'verifier'));
    expect(url.searchParams.get('code_challenge')).toBe(digest('verifier'));
    expect(url.searchParams.get('redirect_uri')).toBe('https://tv.example/api/auth/ot/callback');
});
test('verified viewer is bound to one installation, consent and issuer', () => {
    expect(verifyIdentity(config, token(), keys).viewer).toHaveLength(43);
    for (const fields of [
        { consent: false },
        { server_id: 'other' },
        { iss: 'elsewhere' },
        { aud: 'retumbl' },
        { exp: 1 },
    ]) {
        expect(() => verifyIdentity(config, token(fields), keys)).toThrow();
    }
    expect(() => verifyIdentity(config, token() + 'abc', keys)).toThrow();
});
test('two players for one viewer count once per channel and expire independently', () => {
    const activity = new ViewerActivity();
    activity.update('A:one', 'A', 'news', 90000, 0);
    activity.update('A:two', 'A', 'news', 90000, 0);
    activity.update('B:one', 'B', 'news', 10000, 0);
    expect(activity.counts(500)).toEqual({ news: 2 });
    activity.update('A:one', 'A', 'sports', 90000, 500);
    expect(activity.counts(10500)).toEqual({ news: 1, sports: 1 });
    expect(activity.counts(30100)).toEqual({ sports: 1 });
    activity.endSession('A');
    expect(activity.counts(30200)).toEqual({});
});

test('installation configuration requires a valid server ID and canonical secure origins outside loopback', () => {
    const env = {
        TD_OT_ISSUER: config.issuer,
        TD_PUBLIC_ORIGIN: config.origin,
        TD_OT_SERVER_ID: config.serverId,
    };
    expect(connection(env)).toEqual(config);
    expect(
        connection({ ...env, TD_OT_LISTED: 'true', TD_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' })
    ).toMatchObject({ listed: true, origin: 'http://127.0.0.1:3000' });
    for (const overrides of [
        { TD_OT_ISSUER: '' },
        { TD_OT_SERVER_ID: '' },
        { TD_OT_SERVER_ID: 'bad id' },
        { TD_PUBLIC_ORIGIN: 'http://tv.example' },
        { TD_OT_ISSUER: 'https://ot.example/path' },
        { TD_PUBLIC_ORIGIN: 'ftp://localhost' },
    ]) {
        expect(() => connection({ ...env, ...overrides })).toThrow();
    }
});
