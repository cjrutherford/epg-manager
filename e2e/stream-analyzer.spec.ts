import { test, expect } from '@playwright/test';
import { signIn } from './fixture/helpers';

test('scan a filtered channel, keep it enabled and show the last result on return', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin/dashboard');
    await page.getByRole('link', { name: 'Stream analyzer' }).click();
    const search = page.getByRole('searchbox', { name: 'Search enabled streams' });
    await search.fill('Zeta Unmatched');
    await page.getByRole('button', {name: 'Scan filtered (1)'}).click();
    await expect(page.getByText('Scan complete')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('article .uncertain')).toHaveCount(1);
    await page.reload();
    await page.getByRole('button', {name: /^uncertain/i}).click();
    await expect(page.locator('article')).toHaveCount(1);
    await expect(page.locator('article')).toContainText('Zeta Unmatched');
    for (const width of [1440, 390, 320]) {
        await page.setViewportSize({width, height: 830});
        const list = page.locator('app-stream-analyzer');
        expect(await list.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
        await page.screenshot({animations: 'disabled', path: test.info().outputPath('streams-' + width + '.png')});
    }
});
