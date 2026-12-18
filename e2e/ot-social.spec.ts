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
