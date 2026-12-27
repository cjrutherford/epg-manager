// Native EventSource cannot attach the admin Authorization header. Keep the
// session token out of the URL and read the server's named SSE events directly.
export async function readProgressStream(
    token: string,
    signal: AbortSignal,
    opened: () => void,
    receive: (event: string, data: any) => void
): Promise<void> {
    const response = await fetch('/api/progress', {
        headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' },
        signal,
        cache: 'no-store'
    });
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
        await response.body?.cancel();
        throw new Error(`Progress stream unavailable (${response.status})`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
        opened();
        while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done || signal.aborted) break;
            const frames = (pending + decoder.decode(value, { stream: true })).split(/\r?\n\r?\n/);
            pending = frames.pop()!;
            for (const frame of frames) {
                const event = /^event: *(\w+)/m.exec(frame)?.[1];
                const data = /^data: *(.*)$/m.exec(frame)?.[1];
                if (!event || !data) continue;
                let payload;
                try { payload = JSON.parse(data); } catch { continue; }
                receive(event, payload);
            }
        }
    } finally {
        await reader.cancel();
    }
}
