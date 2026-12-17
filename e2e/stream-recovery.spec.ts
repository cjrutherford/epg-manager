import { test, expect } from '@playwright/test';
import { signIn } from './fixture/helpers';
import { utimesSync } from 'node:fs';
import path from 'node:path';

test.skip(!process.env.E2E_STREAM_URL, 'Requires a live HLS fixture');

test('live video resumes after buffer exhaustion and a frozen server playlist', async ({ page, context, request }) => {
    test.setTimeout(140000);
    await signIn(page);
    await page.evaluate(() => localStorage.setItem('tuner_daemon_muted', 'true'));
    await page.goto('/watch');
    const video = page.locator('video').first();
    const advancing = () => page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v && !v.paused && v.readyState >= 3 && v.currentTime > 0;
    }, undefined, {timeout: 45000});
    await advancing();

    const manifest = '/files/streams/aaa.test/index.m3u8';
    const original = await (await request.get(manifest)).text();
    expect(original).toContain('#EXTM3U');
    await context.setOffline(true);
    try {
        await page.waitForFunction(() => document.querySelector('video')!.readyState < 3,
            undefined, {timeout: 42000});
        // Stay offline through the player's recovery threshold, beyond its buffer.
        await expect(page.locator('.player-loading')).toContainText(/Reconnecting/, {timeout: 25000});
        // The server is still reachable from the independent API client.
        // Force the same stale manifest condition as an upstream feed freeze.
        const stale = new Date(Date.now() - 120000);
        utimesSync(path.resolve('.e2e-fixture/streams/aaa.test/index.m3u8'), stale, stale);
        const refreshed = await request.get(manifest, {timeout: 40000, maxRedirects: 0});
        expect(refreshed.status()).toBe(200);
        const playlist = await refreshed.text();
        expect(playlist).toContain('#EXTM3U');
        expect(playlist).not.toContain('#EXT-X-ENDLIST');
        const segments = playlist.match(/^index\d+\.ts$/gm) || [];
        expect(segments.length).toBeGreaterThan(0);
        expect(segments.some(name => original.includes(name))).toBe(false);
    } finally {
        await context.setOffline(false);
    }
    await advancing();
    const resumed = await video.evaluate(v => (v as HTMLVideoElement).currentTime);
    await page.waitForFunction(t => document.querySelector('video')!.currentTime > t + 3, resumed, {timeout: 15000});
});
