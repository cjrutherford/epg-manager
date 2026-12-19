import {
    type KeyObject,
    createHash,
    createPrivateKey,
    createPublicKey,
    generateKeyPairSync,
    randomBytes,
    sign,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const keyPath = (dir: string) => join(dir, 'ot-installation.pem');

export function loadKey(dir: string): KeyObject | null {
    const path = keyPath(dir);
    return existsSync(path) ? createPrivateKey(readFileSync(path)) : null;
}

// Created on first connect. Never logged and never served.
export function loadOrCreateKey(dir: string): KeyObject {
    const path = keyPath(dir);
    if (!existsSync(path)) {
        const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
        writeFileSync(path, pem, { flag: 'wx', mode: 0o600 });
    }
    return createPrivateKey(readFileSync(path));
}

export function publicKeyOf(key: KeyObject): string {
    return String(createPublicKey(key).export({ format: 'jwk' }).x);
}

// First 16 hex characters of SHA-256 of the raw key, grouped 4-4-4-4.
export function fingerprint(publicKey: string): string {
    const hex = createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16);
    return hex.match(/.{4}/g)!.join('-');
}

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function pairProof(
    key: KeyObject,
    claims: { issuer: string; origin: string; publicKey: string; codeHash?: string }
): string {
    const iat = Math.floor(Date.now() / 1000);
    const input =
        b64({ alg: 'EdDSA', typ: 'JWT' }) +
        '.' +
        b64({
            aud: 'tuner-pair',
            iss: claims.issuer,
            origin: claims.origin,
            public_key: claims.publicKey,
            nonce: randomBytes(32).toString('base64url'),
            iat,
            exp: iat + 60,
            ...(claims.codeHash ? { code_hash: claims.codeHash } : {}),
        });
    return input + '.' + sign(null, Buffer.from(input), key).toString('base64url');
}
