import { inspectStream, publicAddress, StreamAnalyzer } from '../stream-analyzer';

const input = {id:'news', url:'https://media.example/live/index?token=secret'};
const sample = (data: string | Buffer, status = 200) => ({status, data: Buffer.from(data)});
const signal = new AbortController().signal;

it('follows relative HLS links and samples the newest segment before reporting success', async () => {
    const bytes = Buffer.alloc(564);
    bytes[0] = bytes[188] = bytes[376] = 0x47;
    const read = jest.fn()
        .mockResolvedValueOnce({...sample('',302), location:'/main/index.m3u8'})
        .mockResolvedValueOnce(sample('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500\nvideo/live.m3u8'))
        .mockResolvedValueOnce(sample('#EXTM3U\n#EXTINF:4,\n1.ts\n#EXTINF:4,\n2.ts'))
        .mockResolvedValueOnce(sample(bytes));
    expect((await inspectStream(input, signal, read)).state).toBe('working');
    expect(read.mock.calls[3][0].href).toBe('https://media.example/main/video/2.ts');
});

it.each([[403,'restricted'], [410,'broken'], [404,'broken'], [429,'uncertain'], [500,'uncertain'], [200,'uncertain']])(
    'distinguishes HTTP %s from playable video', async (status, state) => {
        const result = await inspectStream(input, signal, async () => sample('<html>no stream', Number(status)));
        expect(result.state).toBe(state);
        expect(JSON.stringify(result)).not.toContain('secret');
    });

it('rejects local addresses including mapped IPv4 and follows no local redirect', async () => {
    for (const ip of ['127.0.0.1','::ffff:192.168.1.1','::1','169.254.169.254','10.1.2.3','100.64.0.1','fd00::1'])
        expect(publicAddress(ip)).toBe(false);
    expect(publicAddress('8.8.8.8')).toBe(true);
    expect(await inspectStream({...input, url:'http://127.0.0.1'}, signal)).toMatchObject({reason:'Private network skipped'});
    const read = jest.fn().mockResolvedValueOnce({...sample('',302), location:'file:///secret'});
    expect((await inspectStream(input, signal, read)).state).toBe('uncertain');
    expect(read).toHaveBeenCalledTimes(1);
});

it('bounds concurrency, rejects overlapping jobs and cancels without reporting failures', async () => {
    const inspect = jest.fn().mockImplementation(() => new Promise(() => {}));
    const scan = new StreamAnalyzer(inspect);
    expect(scan.start(Array.from({length:9},(_,i) => ({...input,id:String(i)})))).toBe(true);
    expect(scan.start([input])).toBe(false);
    expect(inspect).toHaveBeenCalledTimes(4);
    scan.cancel();
    await new Promise(resolve => setImmediate(resolve));
    expect(scan.snapshot()).toEqual({total:9,completed:0,running:false,results:[]});
});

it('flags a repeated live manifest only after a grace period and never exposes its contents', async () => {
    const media = Buffer.from('....ftyp....');
    const reader = async (url: URL) => url.pathname.endsWith('.mp4') ? sample(media)
        : sample('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nlast.mp4');
    const scan = new StreamAnalyzer((row, signal) => inspectStream(row, signal, reader));
    const clock = jest.spyOn(Date,'now').mockReturnValue(1000);
    try {
        scan.start([input]);
        await new Promise(resolve => setImmediate(resolve));
        expect(scan.snapshot().results[0].state).toBe('working');
        clock.mockReturnValue(32000);
        scan.start([input]);
        await new Promise(resolve => setImmediate(resolve));
        expect(scan.snapshot().results[0]).toMatchObject({state:'uncertain', reason:expect.stringContaining('not advanced')});
        expect(JSON.stringify(scan.snapshot())).not.toMatch(/secret|last.mp4|"key"/);
    } finally {
        clock.mockRestore();
    }
});
