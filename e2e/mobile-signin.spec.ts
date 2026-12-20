import { test, expect } from '@playwright/test';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

test('Android approval signs the app in and restores its server session after reload', async ({ page }) => {
    let approved = false;
    await page.addInitScript(() => {
        Object.assign(window, {
            androidBridge: {},
            Capacitor: {
                PluginHeaders: [{ name: 'MiniPlayer', methods: ['openSignIn', 'bounds', 'play', 'control'].map(name => ({ name, rtype: 'promise' })) }],
                nativePromise: async (_plugin: string, method: string, args: any) => {
                    if (method === 'openSignIn') (window as any).approvalUrl = args.url;
                    if (method === 'play') (window as any).playRequest = args;
                },
            },
        });
        if (!localStorage.getItem('tuner_daemon_server_url')) localStorage.setItem('tuner_daemon_server_url', location.origin);
    });
    // Simulate an HTTPS selected server while retaining the fixture origin.
    await page.route('**/api/viewer/session', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
        mode: 'connected', authenticated: route.request().headers()['x-viewer-session'] === 'device-session',
        expires: Date.now() + 600000, viewer: 'member', origin: 'https://server.example',
    } }));
    await page.route('**/api/viewer/pair/start', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
        user_code: 'ABCD-EFGH', device_code: 'secret-device-code', expires_in: 600,
    } }));
    await page.route('**/api/viewer/pair/poll', async route => {
        expect(route.request().postDataJSON()).toEqual({ device_code: 'secret-device-code' });
        await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: approved
            ? { status: 'approved', session_token: 'device-session', expires: Date.now() + 600000 }
            : { status: 'pending' } });
    });
    await page.goto('/watch');
    await page.evaluate(() => localStorage.setItem('tuner_daemon_server_url', 'https://server.example'));
    // Proxy only our server's API calls into the fixture for the guide.
    await page.route('https://server.example/api/**', async route => {
        const url = new URL(route.request().url());
        const response = await route.fetch({ url: new URL(url.pathname + url.search, 'http://localhost:45210').href });
        await route.fulfill({ response });
    });
    // More specific mocks must run before the proxy.
    await page.route('https://server.example/api/viewer/session', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
        mode: 'connected', authenticated: route.request().headers()['x-viewer-session'] === 'device-session',
        expires: Date.now() + 600000, viewer: 'member', origin: 'https://server.example',
    } }));
    await page.route('https://server.example/api/viewer/pair/start', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
        user_code: 'ABCD-EFGH', device_code: 'secret-device-code', expires_in: 600,
    } }));
    await page.route('https://server.example/api/viewer/pair/poll', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: approved
        ? { status: 'approved', session_token: 'device-session', expires: Date.now() + 600000 }
        : { status: 'pending' } }));
    await page.reload();
    await page.getByRole('button', { name: 'Sign in with Optimistic Tanuki', exact: true }).tap();
    await expect(page.getByText('ABCD-EFGH', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).approvalUrl))
        .toBe('https://server.example/watch/link?device=mobile&code=ABCD-EFGH');
    expect(await page.evaluate(() => (window as any).approvalUrl)).not.toContain('secret-device-code');
    approved = true;
    await expect(page.getByRole('region', { name: 'Live TV timeline' })).toBeVisible({ timeout: 15000 });
    await expect.poll(() => page.evaluate(() => (window as any).playRequest?.session)).toBe('device-session');
    await page.reload();
    await expect(page.getByRole('region', { name: 'Live TV timeline' })).toBeVisible();
    await page.evaluate(() => {
        const key = 'td_viewer:https://server.example';
        localStorage.setItem(key, JSON.stringify({ token: 'expired', expires: Date.now() - 1 }));
    });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Sign in with Optimistic Tanuki', exact: true })).toBeVisible();
});

test('browser keeps the approval code across OAuth and offers the app return link', async ({ page }) => {
    let signedIn = false;
    await page.route('**/api/viewer/session', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: {
        mode: 'connected', authenticated: signedIn,
    } }));
    await page.route('**/api/viewer/pair/approve', async route => {
        expect(route.request().postDataJSON()).toEqual({ user_code: 'ABCD-EFGH' });
        await route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { success: true } });
    });
    await page.goto('/watch/link?device=mobile&code=ABCD-EFGH');
    await expect(page.getByRole('link', { name: 'Sign in with Optimistic Tanuki' })).toBeVisible();
    signedIn = true;
    await page.goto('/watch/link');
    await expect(page.getByRole('textbox', { name: 'Code' })).toHaveValue('ABCD-EFGH');
    await page.getByRole('button', { name: 'Approve', exact: true }).tap();
    await expect(page.getByRole('link', { name: 'Return to Tuner Daemon' })).toHaveAttribute('href', 'tunerdaemon://sign-in');
});
