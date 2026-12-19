import { expect, test } from '@playwright/test';
import { Server } from 'socket.io';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';

test.use({ hasTouch: true, viewport: { width: 1024, height: 720 } });

test('standalone needs no OT session, and protected watch preserves the destination on login', async ({
    page,
}) => {
    await page.goto('/watch');
    await expect(page.getByRole('region', { name: 'Live TV timeline' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Social' })).toHaveCount(0);
    await page.route('**/api/viewer/session', (r) =>
        r.fulfill({ json: { mode: 'connected', authenticated: false } })
    );
    await page.goto('/watch?channel=one');
    await expect(page.getByRole('link', { name: 'Sign in with Optimistic Tanuki' })).toHaveAttribute(
        'href',
        '/api/auth/ot/start?channel=one'
    );
});

test('connected social and channel drawer preserve a draft until a confirmed switch', async ({ page }) => {
    const io = new Server({ cors: { origin: true, credentials: true } });
    io.listen(0);
    const http = io.httpServer;
    try {
        if (!http.listening) await once(http, 'listening');
        const issuer = 'http://127.0.0.1:' + (http.address() as AddressInfo).port;
        io.of('/chat').on('connection', (socket) => {
            socket.on('tuner:join', ({ proof }, ack) => {
                if (proof === 'fixture')
                    ack({ members: [{ id: 'v', name: 'Robin' }], messages: [], moderator: false });
            });
        });
        await page.route('**/api/viewer/session', (r) =>
            r.fulfill({
                json: {
                    mode: 'connected',
                    authenticated: true,
                    expires: Date.now() + 600000,
                    viewer: 'fixture',
                    serverId: 'test',
                    issuer,
                    chat: true,
                },
            })
        );
        await page.route('**/api/viewer/activity', (r) => r.fulfill({ json: { 'aaa.test': 2 } }));
        await page.route('**/api/viewer/playback-proof', (r) => r.fulfill({ json: { proof: 'fixture' } }));
        await page.route('**/api/tuner/v1/**', (r) =>
            r.fulfill({
                json: { items: [{ id: '1', name: 'Robin', title: 'Evening news' }] },
                headers: {
                    'Access-Control-Allow-Origin': new URL(page.url()).origin,
                    'Access-Control-Allow-Credentials': 'true',
                },
            })
        );
        await page.goto('/watch');
        await page.getByRole('button', { name: 'Social' }).tap();
        await expect(page.getByText('Evening news', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Live TV', exact: true }).tap();
        await page.getByRole('button', { name: 'Join chat' }).tap();
        const message = page.getByRole('textbox', { name: 'Message', exact: true });
        await message.fill('Unsent');
        await page.getByRole('button', { name: 'Collapse', exact: true }).tap();
        const other = page.locator('.line:not(.playing) .station-name').first();
        await other.tap();
        await page.getByRole('button', { name: 'Stay', exact: true }).tap();
        await page.getByRole('button', { name: 'Chat', exact: true }).tap();
        await expect(message).toHaveValue('Unsent');
        await page.getByRole('button', { name: 'Collapse', exact: true }).tap();
        await other.tap();
        await page.getByRole('button', { name: 'Discard draft and switch' }).tap();
        await expect(page.getByRole('button', { name: 'Join chat' })).toBeVisible();
    } finally {
        await io.close();
    }
});

test('a remote connected server starts sign-in at its HTTPS callback origin', async ({ page }) => {
    await page.route('**/api/viewer/session', (r) =>
        r.fulfill({ json: { mode: 'connected', authenticated: false, origin: 'https://tv.example' } })
    );
    await page.goto('/watch?channel=fixture-2.test');
    await expect(page.getByRole('link', { name: 'Sign in with Optimistic Tanuki' })).toHaveAttribute(
        'href',
        'https://tv.example/api/auth/ot/start?channel=fixture-2.test'
    );
});

for (const offline of [false, true]) {
    test(
        'shared channel opens and local sign-out completes with OT ' + (offline ? 'offline' : 'online'),
        async ({ page }) => {
            let authenticated = true;
            let remote = false;
            await page.route('**/api/viewer/session', (r) =>
                r.fulfill({
                    json: {
                        mode: 'connected',
                        authenticated,
                        viewer: 'viewer-a',
                        serverId: 'first',
                        issuer: 'https://ot.example',
                        expires: Date.now() + 600000,
                        listed: true,
                    },
                })
            );
            await page.route('**/api/viewer/activity', (r) => r.fulfill({ json: {} }));
            await page.route('**/api/viewer/logout', (r) => {
                authenticated = false;
                return r.fulfill({ status: 204 });
            });
            await page.route('https://ot.example/api/tuner/v1/logout', (r) => {
                const h = r.request().headers();
                remote =
                    h['x-tuner-server'] === 'first' &&
                    h['x-tuner-viewer'] === 'viewer-a' &&
                    r.request().method() === 'POST';
                return offline
                    ? r.abort()
                    : r.fulfill({
                          json: { ok: true },
                          headers: {
                              'Access-Control-Allow-Origin': new URL(page.url()).origin,
                              'Access-Control-Allow-Credentials': 'true',
                          },
                      });
            });
            await page.goto('/watch?channel=fixture-2.test');
            await expect(page.locator('.line.playing .station-name')).toHaveAttribute(
                'title',
                'Fixture Channel 02'
            );
            await page.getByRole('button', { name: 'Settings', exact: true }).tap();
            await page.getByRole('button', { name: 'Sign out of this server' }).tap();
            await expect(page.getByRole('link', { name: 'Sign in with Optimistic Tanuki' })).toBeVisible();
            expect(remote).toBe(true);
            await expect(page.getByText(/OT could not confirm/)).toHaveCount(offline ? 1 : 0);
        }
    );
}

test('a directory change prompts for unlisted disclosure before a recommendation is delivered', async ({
    page,
}) => {
    const attempts: boolean[] = [];

    await page.route('**/api/viewer/session', (r) =>
        r.fulfill({
            json: {
                mode: 'connected',
                authenticated: true,
                viewer: 'v',
                serverId: 'first',
                issuer: 'https://ot.example',
                listed: true,
                expires: Date.now() + 600000,
            },
        })
    );
    await page.route('**/api/viewer/activity', (r) => r.fulfill({ json: {} }));
    await page.route('https://ot.example/api/tuner/v1/**', (r) => {
        const headers = {
            'Access-Control-Allow-Origin': new URL(page.url()).origin,
            'Access-Control-Allow-Credentials': 'true',
        };
        if (!r.request().url().endsWith('recommendations'))
            return r.fulfill({ headers, json: { items: [] } });
        const post = r.request().postDataJSON();
        attempts.push(post.confirmedUnlisted);
        return r.fulfill({ headers, json: {}, status: post.confirmedUnlisted ? 201 : 409 });
    });
    await page.goto('/watch?channel=aaa.test');
    await page.getByRole('button', { name: 'Social', exact: true }).tap();
    await page.locator('app-social summary').tap();
    await page.getByLabel('OT recipient').fill('Robin');
    await page.getByRole('button', { name: 'Share program' }).tap();
    await expect(page.getByText('Share an unlisted address?')).toBeVisible();
    expect(attempts).toEqual([false]);
    await page.getByRole('button', { name: 'Share address' }).tap();
    await expect(page.getByText('Recommendation sent.')).toBeVisible();
    expect(attempts).toEqual([false, true]);
});
