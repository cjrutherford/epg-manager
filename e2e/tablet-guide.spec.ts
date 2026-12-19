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

test('touch browsers share the mobile guide and keep the browser video through rotation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/watch');
    const timeline = page.getByRole('region', { name: 'Live TV timeline' });
    const video = page.locator('.deck video');
    await expect(timeline.locator('.playing')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Watch' })).toBeVisible();
    await expect(video).toHaveCount(1);
    const element = await video.elementHandle();
    const muted = await video.evaluate(el => (el as HTMLVideoElement).muted);
    await page.getByRole('button', { name: /^(Unmute|Mute)$/ }).tap();
    await expect(video).toHaveJSProperty('muted', !muted);
    await page.getByRole('button', { name: /^(Unmute|Mute)$/ }).tap();
    await expect(video).toHaveJSProperty('muted', muted);
    await expect(page.locator('.deck video')).toBeInViewport();
    await page.getByRole('button', { name: 'Hide video' }).tap();
    await expect(page.locator('.deck')).toBeHidden();
    await page.getByRole('button', { name: 'Show video' }).tap();
    await page.setViewportSize({ width: 1024, height: 640 });
    const screen = page.locator('.deck .screen');
    const width = (await screen.boundingBox())!.width;
    await dragLeft(page.locator('.splitter'), 85);
    await expect.poll(async () => (await screen.boundingBox())!.width).toBeLessThan(width - 70);
    await page.getByRole('button', { name: 'Hide guide' }).tap();
    await expect(timeline).toBeHidden();
    await page.getByRole('button', { name: 'Show guide' }).tap();
    await expect(timeline).toBeVisible();
    expect(await video.evaluate((el, original) => el === original, element)).toBe(true);
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await page.getByRole('link', { name: 'Desktop guide' }).tap();
    await expect(page.getByTitle('Toggle Guide', { exact: true })).toBeVisible();
});

test('desktop guide on a touch tablet opens by tap and resizes the video alongside it', async ({ page }) => {
    await page.goto('/watch?layout=desktop');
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
    const sessions: string[] = [];
    page.on('request', req => {
        if (req.url().includes('/api/viewer/session')) sessions.push(req.url());
    });
    await page.goto('/watch');
    await expect(page.getByText('Connect to a server', { exact: true })).toBeVisible();
    expect(sessions).toEqual([]);
    await page.getByLabel('Server URL').fill(new URL(page.url()).origin);
    await page.getByRole('button', { name: 'Connect', exact: true }).tap();
    await expect(page.locator('.deck .screen')).toBeVisible();
    await page.reload();
    const screen = page.locator('.deck .screen');
    await expect(screen).toBeVisible();
    const grid = page.getByRole('region', { name: 'Live TV timeline' });
    await expect(grid).toBeVisible();
    await expect(grid.locator('.airing').first()).toBeVisible();
    await page.getByRole('button', { name: 'Quick list' }).tap();
    await expect(page.locator('.station .tune span small').first()).toContainText(':');
    await page.getByRole('button', { name: 'Timeline' }).tap();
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
        await expect(grid).toBeVisible();
        await expect(page.locator('.splitter')).toBeVisible({ visible: width > height });
        expect(await page.getByRole('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
});

test('the web player shares mobile listings, search and favorites across screen sizes', async ({ page }) => {
    await page.goto('/watch?layout=desktop');
    const list = page.locator('.web-list');
    await list.getByRole('button', { name: 'Quick list' }).tap();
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

test('portrait timeline scrolls past 32 channels and fetches later listings without retuning', async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    let windows = 0;
    await page.route('**/api/guide?*', async route => {
        const response = await route.fetch();
        const data = await response.json();
        const sample = data.channels[0];
        for (let i = 13; i <= 80; i++) {
            data.channels.push({...sample, id: String(i + 1000), name: 'Station ' + i, channel_number: i});
        }
        windows++;
        await route.fulfill({response, json: data});
    });
    await page.goto('/watch');
    const grid = page.getByRole('region', { name: 'Live TV timeline' });
    await expect(grid.locator('.playing')).toBeVisible();
    const tuned = await grid.locator('.playing .station-name strong').innerText();
    await grid.evaluate(el => el.scrollTop = el.scrollHeight);
    await expect(grid.getByText('Station 80', {exact:true})).toBeVisible();
    const width = await grid.evaluate(el => el.scrollWidth);
    await grid.evaluate(el => el.scrollLeft = el.scrollWidth);
    await expect.poll(() => windows).toBeGreaterThan(1);
    await expect.poll(() => grid.evaluate(el => el.scrollWidth)).toBeGreaterThan(width);
    await grid.getByRole('button', {name: /Now/}).tap();
    await grid.evaluate(el => el.scrollTop = 0);
    await expect(grid.locator('.playing .station-name strong')).toHaveText(tuned);
});

test('desktop and touch Watch share branding, category controls and live program styling', async ({ page }) => {
    const styles = async (selector: string, properties: string[]) => {
        const element = page.locator(selector).first();
        await expect(element).toBeVisible();
        return element.evaluate((node, keys) => {
            const css = getComputedStyle(node);
            return keys.map(key => css.getPropertyValue(key));
        }, properties);
    };
    const type = ['font-family', 'font-size', 'font-weight'];
    const chip = [...type, 'background-color', 'color', 'border-radius'];
    const card = ['background-color', 'border-radius'];
    await page.goto('/watch');
    const brand = await styles('app-phone-watch header strong', [...type, 'background-image']);
    const selected = await styles('.filters .selected', chip);
    const live = await styles('.airing.live', card);
    const title = await styles('.airing.live strong', type);

    await page.goto('/watch?layout=desktop');
    await page.getByTitle('Toggle Guide', { exact: true }).click();
    expect(await styles('.logo span', [...type, 'background-image'])).toEqual(brand);
    expect(await styles('.cat-tab.active', chip)).toEqual(selected);
    expect(await styles('.guide-program.on-air', card)).toEqual(live);
    expect(await styles('.guide-program.on-air .prog-title', type)).toEqual(title);
});
