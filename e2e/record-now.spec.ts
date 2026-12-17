import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { apiToken, authHeaders, goToSection, signIn } from './fixture/helpers';
import { FIXTURE } from './fixture/seed';

test.skip(!process.env.E2E_STREAM_URL, 'Requires a live ffmpeg fixture');

test('joins the currently airing programme immediately and finalizes a playable recording', async ({
    page,
    request,
}) => {
    test.setTimeout(60000);
    const headers = authHeaders(await apiToken(request));
    await signIn(page);
    await goToSection(page, 'Recordings', 'Recordings');
    await page.getByRole('button', { name: '+ Schedule recording' }).click();
    const modal = page.locator('.modal-content').filter({ hasText: 'Schedule a recording' });
    await modal.locator('#rec-channel').selectOption('aaa.test');
    await modal.getByRole('button', { name: /On now/ }).click();
    const posted = page.waitForResponse(
        (r) => r.url().endsWith('/api/dvr') && r.request().method() === 'POST'
    );
    await modal.getByRole('button', { name: 'Record now', exact: true }).click();
    const response = await posted;
    expect(response.ok()).toBe(true);
    const booking = response.request().postDataJSON();
    expect(Date.parse(booking.start_time)).toBeLessThanOrEqual(Date.now());
    const query = async () =>
        (await (await request.get('/api/dvr', { headers })).json()).find(
            (r: any) => r.channel_id === 'aaa.test' && r.start_time === booking.start_time
        );
    const row = await query();
    expect(row.status).toBe('recording');
    expect(row.end_time).toBe(booking.end_time);
    const file = path.resolve('.e2e-fixture/recordings', row.filename);
    try {
        await expect
            .poll(() => statSync(file + '.part1', { throwIfNoEntry: false })?.size || 0, { timeout: 20000 })
            .toBeGreaterThan(65536);
    } finally {
        await request.post('/api/dvr/stop/' + row.id, { headers });
    }
    await expect.poll(async () => (await query()).status, { timeout: 15000 }).toBe('completed');
    const streams = execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file],
        { encoding: 'utf8' }
    );
    expect(streams).toContain('video');
    expect(row.program_title).toBe(FIXTURE.seriesTitle);
});

test('Watch separates the live action from upcoming listings and immediately saves browser segments', async ({
    page,
}) => {
    await page.goto('/watch');
    await page.locator('button[title="Recordings"]').click();
    await page.locator('.recordings-head-actions').getByText('Schedule recording').click();
    const modal = page.locator('.schedule-modal');
    const live = modal.getByRole('button', { name: /On now/ });
    await expect(live).toContainText(FIXTURE.seriesTitle);
    await expect(modal.locator('.schedule-program-list')).not.toContainText(/On now|Programme 0\b/);
    await live.click();
    await modal.getByRole('button', { name: 'Record now', exact: true }).click();
    const item = page.locator('.recordings-library article').filter({ hasText: FIXTURE.seriesTitle });
    await expect(item.locator('app-status-badge')).toContainText(/recording/i);
    await expect(item.locator('.recording-foot')).toContainText(/[1-9]\d* segments/, { timeout: 15000 });
});
