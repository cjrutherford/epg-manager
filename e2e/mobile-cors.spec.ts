import { test, expect } from '@playwright/test';

test('mobile session requests pass preflight through the deployed web proxy', async ({ page, baseURL, request }) => {
    const proxy = new URL(baseURL!);
    proxy.hostname = '127.0.0.1';
    const preflight = await request.fetch(proxy.href + 'api/viewer/session', {
        method: 'OPTIONS',
        headers: {
            Origin: baseURL!,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'x-viewer-session,content-type',
        },
    });
    expect(preflight.status()).toBe(204);
    expect(preflight.headers()['access-control-allow-methods']).toContain('PATCH');
    const allowed = preflight.headers()['access-control-allow-headers'].toLowerCase().split(',').map(s => s.trim());
    expect(allowed).toContain('x-viewer-session');

    await page.goto('/watch');
    // Different hostnames force the browser to enforce CORS, just as the
    // Android WebView at https://localhost contacts a remote Tuner server.
    const result = await page.evaluate(async origin => {
        const response = await fetch(origin + 'api/viewer/session', {
            headers: { 'X-Viewer-Session': 'unrecognized-test-session' },
        });
        return { status: response.status, session: await response.json() };
    }, proxy.href);
    expect(result.status).toBe(200);
    expect(result.session.mode).toBe('standalone');
});
