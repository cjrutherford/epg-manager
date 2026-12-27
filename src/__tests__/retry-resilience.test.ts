import { rmSync } from 'node:fs';
import { DB_DIR } from '../db';
import { isTransientError } from '../services/patch-axios';

jest.mock('../db', () => ({
    DB_DIR: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'epg-retry-'))
}));
afterAll(() => rmSync(DB_DIR, { recursive: true, force: true }));

describe('Retry & Resilience Improvements', () => {
    describe('isTransientError', () => {
        it('retries a temporary DNS failure but skips unresolved guide hosts', () => {
            expect(isTransientError({ code: 'EAI_AGAIN' })).toBe(true);
            expect(isTransientError({ code: 'ENOTFOUND' })).toBe(false);
        });
        it('identifies status 429 and 503 as transient errors', () => {
            expect(isTransientError({ response: { status: 429 } })).toBe(true);
            expect(isTransientError({ response: { status: 502 } })).toBe(true);
            expect(isTransientError({ response: { status: 503 } })).toBe(true);
            expect(isTransientError({ response: { status: 504 } })).toBe(true);
        });

        it('identifies network error codes as transient', () => {
            expect(isTransientError({ code: 'ETIMEDOUT' })).toBe(true);
            expect(isTransientError({ code: 'ECONNRESET' })).toBe(true);
            expect(isTransientError({ code: 'ECONNREFUSED' })).toBe(true);
        });

        it('does not treat 404 or 400 as transient errors', () => {
            expect(isTransientError({ response: { status: 404 } })).toBe(false);
            expect(isTransientError({ response: { status: 400 } })).toBe(false);
            expect(isTransientError(null)).toBe(false);
        });
    });
});

it('retries a cached request without waiting on itself and releases concurrent callers', async () => {
    const axios = require('axios').default;
    const { setupCache } = require('axios-cache-interceptor');
    const client = setupCache(axios.create());
    const adapter = jest.fn(async (config: any) => {
        if (!config._retryCount) throw Object.assign(new Error('Connection reset'), {code:'ECONNRESET', config});
        return {config, status:200, statusText:'OK', data:'listings', headers:{}};
    });
    const url = 'https://guide.invalid/' + Date.now();
    const fetch = () => client.get(url, {adapter, maxRetries:1, cache:{ttl:60000}});
    const responses = await Promise.all([fetch(), fetch()]);
    expect(responses.map(r => r.data)).toEqual(['listings','listings']);
    expect((await fetch()).cached).toBe(true);
    expect(adapter).toHaveBeenCalledTimes(2);
    expect(client.waiting.size).toBe(0);
});
