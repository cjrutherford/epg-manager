import { readProgressStream } from './progress-stream';

afterEach(() => jest.restoreAllMocks());

it('authenticates the progress request and reads fragmented events and heartbeats', async () => {
    const bytes = new TextEncoder().encode(
        ': connected\n\nevent: log\ndata: {"message":"✓"}\n\n: keep-alive\n\n' +
        'event: progress\r\ndata: {"phase":"match","current":42}\r\n\r\nevent: report\ndata: {"matched":42}\n\n'
    );
    const body = new ReadableStream({
        start(controller) {
            const split = bytes.indexOf(0xe2) + 1;
            controller.enqueue(bytes.slice(0, split));
            controller.enqueue(bytes.slice(split));
            controller.close();
        }
    });
    const request = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
    }));
    const opened = jest.fn();
    const receive = jest.fn();
    const { signal } = new AbortController();
    await readProgressStream('session', signal, opened, receive);
    expect(request).toHaveBeenCalledWith('/api/progress', expect.objectContaining({
        signal, headers: expect.objectContaining({ Authorization: 'Bearer session' })
    }));
    expect(opened).toHaveBeenCalledTimes(1);
    expect(receive.mock.calls).toEqual([
        ['log', { message: '✓' }], ['progress', { phase: 'match', current: 42 }], ['report', { matched: 42 }]
    ]);
});

it('does not mark a rejected stream as connected', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    const opened = jest.fn();
    await expect(readProgressStream('expired', new AbortController().signal, opened, jest.fn())).rejects.toThrow('401');
    expect(opened).not.toHaveBeenCalled();
});
