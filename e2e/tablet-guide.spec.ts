import { test, expect, type Locator } from '@playwright/test';

test.use({ hasTouch: true, viewport: { width: 1024, height: 640 } });

async function dragLeft(handle: Locator, distance: number) {
    const page = handle.page();
    const box = (await handle.boundingBox())!;
    const client = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    for (let i = 1; i <= 12; i++) {
        await client.send('Input.dispatchTouchEvent', {
            type: 'touchMove', touchPoints: [{ ...point, x: point.x - distance * i / 12 }],
        });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
}

test('tablet web guide opens by tap and resizes the video alongside it', async ({ page }) => {
    await page.goto('/watch');
    const toggle = page.getByTitle('Toggle Guide', { exact: true });
    await toggle.tap();
    await page.getByTitle('Change Guide Layout').tap();
    await page.getByRole('button', { name: /Side-by-Side/ }).tap();
    const player = page.locator('.layout-side .player-area');
    await expect(player).toBeVisible();
    const width = (await player.boundingBox())!.width;
    await dragLeft(page.locator('.guide-drag-handle'), 85);
    await expect.poll(async () => (await player.boundingBox())!.width).toBeLessThan(width - 70);
    await expect(page.locator('.guide-program.on-air .prog-time').first()).toBeVisible();
    await toggle.tap();
    await expect(page.locator('.guide-panel')).toBeHidden();
    await expect(page.locator('.player-area')).toHaveCSS('width', '1024px');
});

test('Android tablet guide shows listings and sends resized video bounds to MiniPlayer', async ({ page }) => {
    await page.addInitScript(() => {
        Object.assign(window, {
            androidBridge: {},
            Capacitor: {
                PluginHeaders: [{ name: 'MiniPlayer', methods: ['play', 'bounds', 'control'].map(name => ({ name, rtype: 'promise' })) }],
                nativePromise: async (_plugin: string, method: string, args: any) => {
                    if (method === 'bounds') (window as any).videoWidth = args.width;
                },
            },
        });
    });
    await page.goto('/watch');
    const screen = page.locator('.deck .screen');
    await expect(screen).toBeVisible();
    await expect(page.locator('.station .tune span small').first()).toContainText(':');
    await expect(page.locator('.now .timing')).toBeVisible();
    const width = (await screen.boundingBox())!.width;
    const nativeWidth = () => page.evaluate(() => (window as any).videoWidth);
    await dragLeft(page.locator('.splitter'), 90);
    await expect.poll(nativeWidth).toBeLessThan(width - 75);
    const resized = (await screen.boundingBox())!.width;
    await page.getByRole('button', { name: 'Hide guide' }).tap();
    await expect.poll(nativeWidth).toBe(1024);
    await page.getByRole('button', { name: 'Show guide' }).tap();
    await expect.poll(nativeWidth).toBe(resized);
    for (const [width, height] of [[1280, 800], [1536, 960], [768, 1024], [375, 812]]) {
        await page.setViewportSize({ width, height });
        await expect(page.locator('.list')).toBeVisible();
        await expect(page.locator('.splitter')).toBeVisible({ visible: width > height });
        expect(await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
});
