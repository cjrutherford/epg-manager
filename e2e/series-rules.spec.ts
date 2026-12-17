import { expect, test } from '@playwright/test';
import { FIXTURE } from './fixture/seed';
import { apiToken, authHeaders, goToSection, signIn } from './fixture/helpers';

/**
 * Covers S8: the series pass that had no caller.
 *
 * These mutate the schedule, so they run in the destructive project — creating
 * a rule books episodes, which other specs would otherwise see.
 */
test.describe.configure({ mode: 'serial' });

test.describe('Series rules', () => {
    test.beforeEach(async ({ page }) => {
        await signIn(page);
        await goToSection(page, 'Recordings', 'Recordings');
    });

    test('recording a series books every future showing, not just the loaded window', async ({ page }) => {
        await page.getByRole('button', { name: '+ Schedule recording' }).click();

        const modal = page.locator('.modal-content').filter({ hasText: 'Schedule a recording' });
        await expect(modal).toBeVisible();

        // Pick the fixture channel, then a programme that recurs.
        // selectOption takes a literal label, not a pattern.
        await modal.locator('select').first().selectOption({ label: `100. ${FIXTURE.firstChannelName}` });
        // The programme entries are unclassed buttons (S22 made them buttons for
        // keyboard access), so they are found by role and text.
        const programme = modal.getByRole('button', { name: /On now/ });
        await expect(programme).toContainText(FIXTURE.seriesTitle);
        await expect(modal.getByRole('button', { name: /Programme 0\b/ })).toHaveCount(0);
        await modal.getByRole('button', { name: /Programme 2\b/ }).click();
        await expect(modal.getByRole('button', { name: 'Schedule', exact: true })).toBeVisible();
        await programme.click();

        await modal.getByRole('checkbox', { name: 'Record entire series' }).check();
        await expect(modal.getByLabel('Series channels')).toHaveValue('channel');
        await modal.getByRole('button', { name: 'Record now' }).click();

        // The toast names how many further episodes were found — the whole
        // point of the pass, which used to have no caller at all.
        const toast = page.locator('.toast');
        await expect(toast).toContainText(FIXTURE.seriesTitle);

        // And the rule is listed with what it has booked.
        await page.getByRole('button', { name: /Series recordings/ }).click();
        const rule = page.locator('.series-rule').filter({ hasText: FIXTURE.seriesTitle });
        await expect(rule).toContainText(FIXTURE.firstChannelName);
        await expect(rule).toContainText(/episode\(s\) scheduled|waiting for guide data/);
    });

    test('stopping a series asks separately about episodes it already booked', async ({ page }) => {
        await page.getByRole('button', { name: /Series recordings/ }).click();

        const rule = page.locator('.series-rule').filter({ hasText: FIXTURE.seriesTitle });
        await expect(rule).toContainText(FIXTURE.firstChannelName);
        await rule.getByRole('button', { name: 'Stop' }).click();

        // First question: stop adding future episodes.
        const first = page.locator('.confirm-modal');
        await expect(first.locator('#confirm-title')).toHaveText('Stop recording this series?');
        await first.getByRole('button', { name: 'Stop series' }).click();

        // Second, separate question: discard what it already scheduled. These
        // are different intentions and S8 asks them separately on purpose.
        const second = page.locator('.confirm-modal');
        await expect(second.locator('#confirm-title')).toHaveText('Cancel the episodes it already booked?');
        await second.getByRole('button', { name: 'Keep them' }).click();

        await expect(page.locator('.toast')).toContainText('Series stopped');
        await expect(page.locator('.series-rule').filter({ hasText: FIXTURE.seriesTitle }))
            .toHaveCount(0);
    });

    test('guide-wide rules book each channel once and preserve earlier bookings on cancellation', async ({ page, request }) => {
        const headers = authHeaders(await apiToken(request));
        const recordings = async () => (await (await request.get('/api/dvr', { headers })).json())
            .filter((row: any) => row.program_title === FIXTURE.seriesTitle);
        const before = await recordings();
        expect(before.length).toBeGreaterThan(0);
        expect(before.every((row: any) => row.channel_id === 'aaa.test')).toBe(true);

        await page.getByRole('button', { name: '+ Schedule recording' }).click();
        const modal = page.locator('.modal-content').filter({ hasText: 'Schedule a recording' });
        await modal.locator('select').first().selectOption('aaa.test');
        await modal.getByRole('button', { name: /On now/ }).click();
        await modal.getByRole('checkbox', { name: 'Record entire series' }).check();
        await modal.getByLabel('Series channels').selectOption('guide');
        await modal.getByRole('button', { name: 'Record now', exact: true }).click();
        await expect(modal).toBeHidden();
        await page.getByRole('button', { name: /Series recordings/ }).click();
        await expect(page.locator('.series-rule').filter({ hasText: FIXTURE.seriesTitle })).toContainText('All enabled channels');

        const rows = await recordings();
        expect(new Set(rows.map((r: any) => r.channel_id)).size).toBe(8);
        expect(new Set(rows.map((r: any) => r.channel_id + r.start_time)).size).toBe(rows.length);
        for (const row of rows.filter((r: any) => r.channel_id !== 'aaa.test')) {
            expect(row.stream_url).toBe('http://fixture.invalid/' + row.channel_id + '.m3u8');
        }
        const pass = await request.post('/api/dvr/series-rules/run', { headers });
        expect(await pass.json()).toMatchObject({ scheduled: 0 });
        const rules = await (await request.get('/api/dvr/series-rules', { headers })).json();
        const rule = rules.find((r: any) => r.scope === 'guide' && r.series_title === FIXTURE.seriesTitle);
        const upcoming = rows.filter((r: any) => r.series_rule_id === rule.id && r.status === 'scheduled');
        expect(upcoming.length).toBeGreaterThan(0);
        expect(rule.upcoming_count).toBe(upcoming.length);
        const stopped = await request.delete('/api/dvr/series-rules/' + rule.id + '?cancelUpcoming=1', { headers });
        expect(await stopped.json()).toMatchObject({ cancelled: rule.upcoming_count });
        const retained = rows.filter((r: any) => !upcoming.includes(r));
        expect((await recordings()).map((r: any) => r.id)).toEqual(retained.map((r: any) => r.id));
    });
});
