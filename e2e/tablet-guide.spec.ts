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
    await expect(page.getByRole('navigation', { name: 'Channel list' })).toBeVisible();
    await page.getByRole('button', { name: 'Channel list', exact: true }).tap();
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
        expect(await page.getByRole('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
});

test('the web player shares mobile listings, search and favorites across screen sizes', async ({ page }) => {
    await page.goto('/watch');
    const list = page.locator('.web-list');
    await expect(list.locator('.tune span small').first()).toContainText(':');
    const first = list.locator('.station').first();
    const name = await first.locator('strong').innerText();
    const query = list.getByRole('searchbox');
    await query.fill(name);
    await expect(list.locator('.station')).toHaveCount(1);
    await first.locator('.fav').click();
    await expect(first.locator('.fav')).toHaveAttribute('aria-pressed', 'true');
    await list.getByRole('button', { name: 'Favorites', exact: true }).tap();
    await expect(list.locator('.station')).toHaveCount(1);
    await expect(first.locator('strong')).toHaveText(name);
    await list.getByRole('button', { name: 'Live TV', exact: true }).tap();
    await expect(list.locator('.station').nth(1)).toBeVisible();
    const player = page.locator('.player-area');
    const before = (await player.boundingBox())!.width;
    await dragLeft(list.locator('.splitter'), 65);
    await expect.poll(async () => (await player.boundingBox())!.width).toBeLessThan(before - 55);
    for (const [width, height] of [[1440, 900], [1024, 640], [768, 1024], [390, 844], [375, 812]]) {
        await page.setViewportSize({ width, height });
        await page.mouse.move(120, 150);
        const video = (await player.boundingBox())!;
        const browser = (await list.boundingBox())!;
        expect(video.height).toBeGreaterThan(100);
        expect(browser.x + browser.width).toBeLessThanOrEqual(width + 1);
        expect(browser.y + browser.height).toBeLessThanOrEqual(height + 1);
        expect(width > height ? video.x + video.width <= browser.x + 1 : video.y + video.height <= browser.y + 1).toBeTruthy();
    }
});
