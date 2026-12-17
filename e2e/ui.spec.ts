import { test, expect } from '@playwright/test';
import { FIXTURE } from './fixture/seed';
import { goToSection, revealPlayerChrome, signIn } from './fixture/helpers';

test.beforeEach(async ({ page }) => {
  page.on('console', msg => console.log('PAGE LOG:', msg.text()));
  page.on('pageerror', err => console.log('PAGE ERROR:', err.message));
});

test.describe('Angular Client Auth Flow', () => {

  test('unauthenticated user is redirected or shown login overlay', async ({ page }) => {
    await page.goto('/admin/dashboard');
    await page.waitForLoadState('networkidle');
    // Verify login overlay is visible
    const overlay = page.locator('.login-overlay');
    await expect(overlay).toBeVisible();
    await expect(overlay.locator('h1')).toContainText('Tuner Daemon');
    await expect(overlay.locator('p')).toContainText('Automated guide & live TV engine');
  });

  test('login with invalid password shows error', async ({ page }) => {
    await page.goto('/admin');
    const input = page.locator('.login-form input[type="password"].ng-pristine');
    await expect(input).toBeVisible({ timeout: 10000 });
    await input.fill('wrongpassword');
    
    const [response] = await Promise.all([
      page.waitForResponse('**/api/auth'),
      page.locator('.login-form button[type="submit"]').click()
    ]);
    console.log('INVALID LOGIN RESP:', response.status(), await response.json());
    
    const errorMsg = page.locator('.login-error');
    await expect(errorMsg).toBeVisible();
    await expect(errorMsg).toContainText('Invalid password');
  });

  test('login with default admin password succeeds', async ({ page }) => {
    await page.goto('/admin');
    const input = page.locator('.login-form input[type="password"].ng-pristine');
    await expect(input).toBeVisible({ timeout: 10000 });
    await input.fill(FIXTURE.adminPassword);
    
    const [response] = await Promise.all([
      page.waitForResponse('**/api/auth'),
      page.locator('.login-form button[type="submit"]').click()
    ]);
    console.log('LOGIN RESP:', response.status(), await response.json());
    
    // Login overlay should disappear and Dashboard should be visible
    await expect(page.locator('.login-overlay')).not.toBeVisible();
    await expect(page.locator('.page-header h1')).toHaveText('Dashboard');
  });
});

test.describe('Admin Console Features', () => {
  // Log in before each test in this suite
  test.beforeEach(async ({ page }) => {
    await signIn(page);
  });

  // Nav label and page title agree on every screen since S26d, so this asserts
  // they are the same string rather than two strings that happen to relate.
  test('every nav link leads to the page it names', async ({ page }) => {
    for (const [label, title] of [
      ['Channels', 'Channels'],
      ['Sources', 'Sources'],
      ['Recordings', 'Recordings'],
      ['Guide & matching', 'Guide & matching'],
      ['Settings', 'Settings'],
      ['Dashboard', 'Dashboard'],
    ]) {
      await goToSection(page, label, title);
    }
  });

  test('dashboard reports the seeded counts', async ({ page }) => {
    await page.goto('/admin/dashboard');

    // `.stat` is the shared statistic component introduced in S26b; the
    // per-screen `.stat-card` this used to target no longer exists.
    const stats = page.locator('.stat');
    await expect(stats).toHaveCount(3);

    // The numbers come from the fixture, so they can be asserted exactly.
    await expect(stats.nth(0).locator('.stat__value'))
      .toHaveText(String(FIXTURE.channelCount - FIXTURE.disabledCount));
    await expect(stats.nth(1).locator('.stat__value'))
      .toHaveText(String(FIXTURE.programmeCount));

    await expect(page.locator('.action-card')).toHaveCount(4);
    await expect(page.locator('.action-card:has-text("Run full sync")')).toBeVisible();
  });

  test('settings page loads guide controls and saves a change', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page.locator('.page-header h1')).toHaveText('Settings');

    const duration = page.locator('#guide-days');
    await expect(duration).toBeVisible();
    await expect(page.locator('#preferred-lang')).toBeVisible();
    await expect(page.locator('input[type="checkbox"]').first()).toBeVisible();

    const saveBtn = page.locator('button:has-text("Save configuration")');
    await expect(saveBtn).toBeDisabled();

    const original = await duration.inputValue();
    await duration.fill(original === '2' ? '3' : '2');
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();
    await expect(page.locator('.toast.success', { hasText: 'Configuration saved' }).first()).toBeVisible();
    await expect(saveBtn).toBeDisabled();

    // Restore the fixture through the API so the test does not depend on a
    // second sticky-bar click after the first save.
    const token = await page.evaluate(() => localStorage.getItem('epg_admin_token'));
    await page.request.post('/api/config', {
      headers: { Authorization: `Bearer ${token}` },
      data: { epg_days: Number(original) }
    });
  });

  test('sources owns the playlist workflow and it survives reload', async ({ page }) => {
    test.setTimeout(90_000);
    const token = await page.evaluate(() => localStorage.getItem('epg_admin_token'));
    const authHeaders = { Authorization: `Bearer ${token}` };
    const originalConfig = await (await page.request.get('/api/config', { headers: authHeaders })).json();
    const customPlaylistUrl = `https://example.test/e2e-playlist-${Date.now()}.m3u`;
    const customPlaylistLabel = /e2e-playlist/i;
    const iptvOrgPlaylist = {
      name: 'US (countries)',
      label: 'US',
      category: 'countries',
      host: 'iptv-org',
      pathSummary: 'countries/us.m3u',
      url: '/files/iptv-org-playlists/countries/us.m3u',
      importedCount: 0,
      channelCountEstimate: 42
    };

    await page.route('**/api/iptv-org/playlists', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([iptvOrgPlaylist])
      });
    });

    try {
      await page.request.post('/api/config', {
        headers: authHeaders,
        data: { playlist_urls: [] }
      });

      await page.goto('/admin/sources');
      await expect(page.locator('.page-header h1')).toHaveText('Sources');
      await page.getByRole('button', { name: 'Manage playlists' }).click();

      const customInput = page.locator('#playlist-url');
      const addBtn = page.locator('.custom-url-row button:has-text("Add")');
      const saveBtn = page.getByRole('button', { name: 'Save playlists' });

      await expect(customInput).toBeVisible();
      await customInput.fill(customPlaylistUrl);
      await addBtn.click();
      await expect(page.locator('.playlist-chip', { hasText: customPlaylistLabel })).toBeVisible();

      // A built-in preset has to keep its label ("Pluto TV"), not collapse to
      // the URL filename ("all") before the first sync.
      const pluto = page.locator('.preset-card-btn', { hasText: 'Pluto TV' });
      await expect(pluto).toBeVisible();
      await pluto.click();
      await expect(page.locator('.playlist-chip', { hasText: 'Pluto TV' })).toBeVisible();

      await saveBtn.click();
      await expect(page.locator('.toast.success', { hasText: 'Playlists saved' }).first()).toBeVisible();

      await page.getByRole('button', { name: 'Browse channel catalogues' }).click();
      const us = page.locator('.iptv-org-item', { hasText: 'US' }).first();
      await expect(us).toBeVisible();
      await us.click();
      await expect(page.locator('.playlist-chip', { hasText: /^US/ })).toBeVisible();

      await saveBtn.click();
      await expect(page.locator('.toast.success', { hasText: 'Playlists saved' }).first()).toBeVisible();
      await expect(page.locator('.source-label', { hasText: /^US$/ })).toBeVisible();

      await page.reload();
      await page.getByRole('button', { name: 'Manage playlists' }).click();
      await expect(page.locator('.playlist-chip', { hasText: customPlaylistLabel })).toBeVisible();
      await expect(page.locator('.playlist-chip', { hasText: /^US/ })).toBeVisible();
    } finally {
      try {
        await page.request.post('/api/config', {
          timeout: 10_000,
          headers: authHeaders,
          data: { playlist_urls: originalConfig.playlist_urls || [] }
        });
      } catch (error) {
        console.warn("[cleanup] could not restore playlists:", error);
      }
    }
  });

  test('channel manager loads channels list', async ({ page }) => {
    await page.goto('/admin/channels');
    await expect(page.locator('.page-header h1')).toHaveText('Channels');

    const filterInput = page.locator('input[placeholder="Filter name or category..."]');
    await expect(filterInput).toBeVisible();

    const selects = page.locator('select.themed-select');
    await expect(selects).toHaveCount(2);

    const pills = page.locator('.filter-pills button.pill');
    await expect(pills).toHaveCount(5);
  });

  test('channel manager auto-number bulk action', async ({ page }) => {
    await page.goto('/admin/channels');
    await expect(page.locator('.page-header h1')).toHaveText('Channels');

    const rows = page.locator('tbody tr');
    await expect(rows.first()).toBeVisible({ timeout: 10000 });

    const checkboxes = page.locator('tbody tr input[type="checkbox"]');
    await expect(checkboxes.first()).toBeVisible();
    await checkboxes.nth(1).check();
    await checkboxes.nth(2).check();
    await checkboxes.nth(3).check();

    const autoBtn = page.locator('button:has-text("Auto-number")');
    await expect(autoBtn).toBeVisible();
    await autoBtn.click();

    const modal = page.locator('.modal-backdrop');
    await expect(modal).toBeVisible();
    await expect(modal.locator('h2')).toContainText('Auto-number channels');

    const startNumInput = modal.locator('input[type="number"]');
    await expect(startNumInput).toBeVisible();
    await startNumInput.fill('800');

    await modal.locator('button.btn-primary:has-text("Auto-number")').click();
    await expect(modal).not.toBeVisible();

    const toast = page.locator('.toast.success');
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('Auto-assigned numbers');

    const numCells = page.locator('tbody tr td.channel-num');
    await expect(numCells.nth(1)).toContainText('800');
    await expect(numCells.nth(2)).toContainText('801');
    await expect(numCells.nth(3)).toContainText('802');
  });

  test('recordings page displays gauge and opens schedule modal', async ({ page }) => {
    await page.goto('/admin/dvr');
    await expect(page.locator('.page-header h1')).toHaveText('Recordings');

    await expect(page.locator('.storage-ring')).toBeVisible();

    const scheduleBtn = page.locator('button:has-text("Schedule recording")');
    await expect(scheduleBtn).toBeVisible();
    await scheduleBtn.click();

    const modal = page.locator('.modal-backdrop');
    await expect(modal).toBeVisible();
    await expect(modal.locator('h2')).toContainText('Schedule a recording');

    await modal.locator('button:has-text("Cancel")').click();
    await expect(modal).not.toBeVisible();
  });

  test('recordings page schedules a manual recording and cancels it', async ({ page }) => {
    const showTitle = `Manual Test Show ${Date.now()}`;
    await page.goto('/admin/dvr');
    await expect(page.locator('.page-header h1')).toHaveText('Recordings');

    await page.locator('button:has-text("Schedule recording")').click();
    const modal = page.locator('.modal-backdrop');
    await expect(modal).toBeVisible();

    const select = modal.locator('select.themed-select');
    await expect(select).toBeVisible();
    await select.selectOption({ index: 1 });

    const titleInput = modal.locator('input[placeholder="Recording name..."]');
    await titleInput.fill(showTitle);

    // Set future start and end times so the recording is reliably in 'scheduled' state
    const futureStart = new Date(Date.now() + 2 * 3600_000);
    const futureEnd = new Date(Date.now() + 3 * 3600_000);
    const startStr = new Date(futureStart.getTime() - (futureStart.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
    const endStr = new Date(futureEnd.getTime() - (futureEnd.getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
    await modal.locator('#rec-start').fill(startStr);
    await modal.locator('#rec-end').fill(endStr);

    // Click Schedule
    await modal.locator('button.btn-primary:has-text("Schedule")').click();
    await expect(modal).not.toBeVisible();

    const toast = page.locator('.toast.success').first();
    await expect(toast).toBeVisible();
    await expect(toast).toContainText('Recording');

    const row = page.locator('.recording-card', { hasText: showTitle });
    await expect(row).toBeVisible();
    await expect(row.locator('span.badge')).toContainText('Scheduled');

    const cancelBtn = row.locator('button:has-text("Cancel")');
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();

    const confirmDialog = page.locator('.confirm-modal');
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog.locator('#confirm-title')).toHaveText('Cancel this scheduled recording?');
    await confirmDialog.getByRole('button', { name: 'Cancel recording' }).click();

    const cancelToast = page.locator('.toast.success', { hasText: 'Scheduled recording cancelled' });
    await expect(cancelToast).toBeVisible();
    await expect(row).not.toBeVisible();
  });

  test('diagnostics page loads tabs and opens manual rematch modal', async ({ page }) => {
    await page.goto('/admin/diagnostics');
    await expect(page.locator('.page-header h1')).toHaveText('Guide & matching');

    // Verify stats / summary cards are present
    const summaryCards = page.locator('.stat-grid .stat');
    await expect(summaryCards.first()).toBeVisible({ timeout: 10000 });
    await expect(summaryCards).toHaveCount(4);

    // Verify Match Analyzer tab content by default
    const searchInput = page.locator('input[placeholder="Search channels, guide IDs or match type…"]');
    await expect(searchInput).toBeVisible();

    // Verify EPG Source Reliability tab navigation
    const reliabilityTab = page.locator('.tab-nav button:has-text("Source reliability")');
    await expect(reliabilityTab).toBeVisible();
    await reliabilityTab.click();

    // Verify source metrics table or elements appear
    const tableHeader = page.locator('th:has-text("Guide scraper site")');
    await expect(tableHeader).toBeVisible();

    // Switch back to Match Analyzer
    const matcherTab = page.locator('.tab-nav button:has-text("Channel matching")');
    await expect(matcherTab).toBeVisible();
    await matcherTab.click();

    // Find and click the Rematch/Edit button for the first row to open modal
    const editBtn = page.locator('button:has-text("Rematch")').first();
    if (await editBtn.isVisible()) {
      await editBtn.click();

      // Verify the manual rematch modal is open
      const modal = page.locator('.modal-backdrop');
      await expect(modal).toBeVisible();
      await expect(modal.locator('h2')).toContainText('Rematch this channel');

      // Close modal
      await modal.locator('button:has-text("Cancel")').click();
      await expect(modal).not.toBeVisible();
    }
  });
});

test.describe('Watch TV Interface', () => {
  test('loads Watch TV view and shows appropriate UI elements', async ({ page }) => {
    await page.goto('/watch');
    // The player chrome hides itself until the pointer moves, so a spec that
    // never moves it is asserting against a deliberately empty screen.
    await revealPlayerChrome(page);
    
    // Header check
    await expect(page.locator('header.topbar')).toBeVisible();
    await expect(page.locator('header.topbar .logo')).toContainText('Tuner Daemon');

    // The guide toggle lives on the lower-third controls, not the topbar — the
    // topbar copies were commented out of the template. This spec had been
    // asserting on buttons that no longer exist.
    await expect(page.locator('button[title="Toggle Guide"]')).toBeVisible();

    // Since we have no channels or database sync at first, check empty state or player
    const emptyState = page.locator('.watch-empty-state');
    const playerArea = page.locator('.player-area');
    
    if (await emptyState.isVisible()) {
      await expect(emptyState.locator('h2')).toContainText('No channels configured');
      await expect(emptyState.locator('#btn-go-to-admin')).toBeVisible();
    } else {
      await expect(playerArea).toBeVisible();
      await expect(playerArea.locator('video')).toBeVisible();
    }
  });

  test('server connection modal opens and contains inputs', async ({ page }) => {
    await page.goto('/watch');
    await revealPlayerChrome(page);
    
    // Click connection settings button
    const connBtn = page.locator('header.topbar button[title="Server Connection"]');
    await connBtn.click();

    // Modal should be visible
    const modal = page.locator('.modal-backdrop');
    await expect(modal).toBeVisible();
    await expect(modal.locator('h3')).toContainText('Server Connection');
    await expect(modal.locator('#serverUrlInput')).toBeVisible();

    // Close modal
    await modal.locator('.close-modal-btn').click();
    await expect(modal).not.toBeVisible();
  });

  test('loads channels and shows in the guide, with no console error for icons', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', msg => {
      if (msg.type() === 'error' || msg.text().includes('icon has not been provided')) {
        errors.push(msg.text());
      }
    });

    await page.goto('/watch');
    await revealPlayerChrome(page);

    // Toggle Guide
    const guideBtn = page.locator('button[title="Toggle Guide"]');
    await expect(guideBtn).toBeVisible({ timeout: 10000 });
    await guideBtn.click();

    // Verify the guide panel is open
    const guidePanel = page.locator('.guide-panel');
    await expect(guidePanel).toBeVisible();

    // Verify channels list is loaded
    const guideRows = page.locator('.guide-row');
    await expect(guideRows.first()).toBeVisible({ timeout: 10000 });

    // Verify shows/programs are loaded
    const programs = page.locator('.guide-program');
    await expect(programs.first()).toBeVisible();

    // A complete one-hour programme spans two half-hour slots at every scale.
    for (const width of [390, 1280, 1920]) {
      await page.setViewportSize({width, height: 900});
      await expect.poll(() => page.evaluate(() => {
        const slot = document.querySelector('.timeline-block')?.getBoundingClientRect().width;
        const rows = Array.from(document.querySelectorAll('.guide-program:not(.placeholder-prog)'));
        return !!slot && rows.some(row => Math.abs(row.getBoundingClientRect().width - 2 * slot) < 1);
      })).toBe(true);
      await expect(page.locator('.guide-program.on-air').first()).toBeVisible();
    }

    // Verify there are no icon provider errors
    const iconErrors = errors.filter(err => err.includes('icon has not been provided'));
    expect(iconErrors).toHaveLength(0);
  });

  test('guide sidebar layout is resizable horizontally via drag handle', async ({ page }) => {
    await page.goto('/watch');
    await revealPlayerChrome(page);

    // Ensure guide is open
    const guideBtn = page.locator('button[title="Toggle Guide"]');
    await expect(guideBtn).toBeVisible({ timeout: 10000 });
    const guidePanel = page.locator('.guide-panel');
    if (!(await guidePanel.isVisible())) {
      await guideBtn.click();
    }
    await expect(guidePanel).toBeVisible();

    // Layout is chosen from a popout, not by cycling the guide toggle — the
    // cycle button this used to click was commented out of the template.
    const layoutBtn = page.locator('button[title="Change Guide Layout"]');
    await expect(layoutBtn).toBeVisible();
    await layoutBtn.click();

    await page.getByRole('button', { name: /Side-by-Side/i }).click();
    await expect(page.locator('.content-area')).toHaveClass(/layout-side/);

    // Debugging logs
    const contentAreaClasses = await page.locator('.content-area').getAttribute('class');
    const guidePanelClasses = await guidePanel.getAttribute('class');
    const guidePanelStyle = await guidePanel.getAttribute('style');
    console.log('DEBUG - Content Area Classes:', contentAreaClasses);
    console.log('DEBUG - Guide Panel Classes:', guidePanelClasses);
    console.log('DEBUG - Guide Panel Style:', guidePanelStyle);

    // Get the bounding box of the guide panel before dragging
    const initialBox = await guidePanel.boundingBox();
    expect(initialBox).not.toBeNull();
    const initialWidth = initialBox!.width;

    // Locate the drag handle
    const dragHandle = page.locator('.guide-drag-handle');
    await expect(dragHandle).toBeVisible();

    const handleBox = await dragHandle.boundingBox();
    expect(handleBox).not.toBeNull();

    const startX = handleBox!.x + handleBox!.width / 2;
    const startY = handleBox!.y + handleBox!.height / 2;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 150, startY, { steps: 5 });
    await page.mouse.up();

    // Get the bounding box of the guide panel after dragging
    const finalBox = await guidePanel.boundingBox();
    expect(finalBox).not.toBeNull();
    const finalWidth = finalBox!.width;

    console.log(`Resized sidebar guide from width ${initialWidth} to ${finalWidth}`);
    expect(finalWidth).toBeGreaterThan(initialWidth + 100);
  });
});
