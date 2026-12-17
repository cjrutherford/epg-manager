import { EventEmitter } from 'node:events';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { inspectStream } from '../stream-analyzer';

jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));
jest.mock('node:http', () => ({ get: jest.fn() }));
jest.mock('node:https', () => ({ get: jest.fn() }));
const input = { id: 'news', url: 'https://media.example/live' };
const signal = new AbortController().signal;
const dns = lookup as jest.Mock;
const secure = https.get as jest.Mock;
const plain = http.get as jest.Mock;

function response(status: number, body: Buffer, location?: string) {
    return (_: URL, options: any, accept: Function) => {
        const stream = Object.assign(new EventEmitter(), {
            statusCode: status,
            headers: { location },
            destroy: jest.fn(),
        });
        accept(stream);
        if (!stream.destroy.mock.calls.length) {
            stream.emit('data', body);
            if (!stream.destroy.mock.calls.length) stream.emit('end');
        }
        return new EventEmitter();
    };
}
beforeEach(() => {
    jest.clearAllMocks();
    dns.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]);
});

it('pins the connection to a validated address and rechecks a media redirect', async () => {
    secure.mockImplementationOnce(response(302, Buffer.alloc(0), 'http://other.example/media'));
    const media = Buffer.alloc(8192);
    media.write('ftyp', 4);
    plain.mockImplementationOnce(response(200, media));
    expect(
        await inspectStream({ ...input, referrer: 'https://example.org', userAgent: 'client' }, signal)
    ).toMatchObject({ state: 'working' });
    expect(dns).toHaveBeenCalledTimes(2);
    const opts = plain.mock.calls[0][1];
    const done = jest.fn();
    opts.lookup('other.example', {}, done);
    expect(done).toHaveBeenCalledWith(null, '8.8.8.8', 4);
    expect(opts.headers).toMatchObject({ 'User-Agent': 'client', Referer: 'https://example.org' });
});

it('does not connect after cancellation, failed resolution or a private redirect', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await inspectStream(input, controller.signal)).reason).toBe('Timed out');
    dns.mockResolvedValueOnce([]).mockRejectedValueOnce(Error('offline'));
    expect((await inspectStream(input, signal)).reason).toMatch(/Private/);
    expect((await inspectStream(input, signal)).reason).toMatch(/Connection/);
    expect(secure).not.toHaveBeenCalled();
    secure.mockImplementationOnce(response(302, Buffer.alloc(0), 'http://other.example/'));
    dns.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }]).mockResolvedValueOnce([
        { address: '127.0.0.1', family: 4 },
    ]);
    expect((await inspectStream(input, signal)).reason).toMatch(/Private/);
    expect(plain).not.toHaveBeenCalled();
});

it.each([
    ['', /Empty/],
    ['not media', /Unrecognized/],
    ['#EXTM3U\n#EXTINF:2', /no media/],
    ['#EXTM3U\n#EXT-X-KEY:METHOD=AES-128\nseg.ts', /Encrypted/],
    ['#EXTM3U\n' + 'x'.repeat(131072), /limit/],
])('reports incomplete media samples without a false positive (%#)', async (body, reason) => {
    secure.mockImplementationOnce(response(200, Buffer.from(body)));
    expect(await inspectStream(input, signal)).toMatchObject({
        state: 'uncertain',
        reason: expect.stringMatching(reason),
    });
});

it('distinguishes a missing segment from a missing channel', async () => {
    secure
        .mockImplementationOnce(response(200, Buffer.from('#EXTM3U\n#EXT-X-ENDLIST\npart.ts')))
        .mockImplementationOnce(response(404, Buffer.alloc(0)));
    expect((await inspectStream(input, signal)).reason).toMatch(/Media missing/);
});
