import { test, expect } from './fixtures/testFixtures';

test.describe('Watchlist flows', () => {
  test('groups, filters, updates items, and refreshes watchlist', async ({
    page,
    captureSnapshot,
  }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'CurtainCall' })).toBeVisible();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);
    await expect(page.getByText('Latest season ended 2026-05-03')).toBeVisible();

    await captureSnapshot('watchlist-default');

    // Group by US Streaming Service
    await page.getByLabel('Group by').selectOption('service');
    await expect(page.getByRole('heading', { name: 'Apple TV+' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Max' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Hulu' })).toBeVisible();
    await captureSnapshot('watchlist-grouped-by-service');

    // Filter to Max only
    await page.getByLabel('Service').selectOption('prov-max');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'The Pitt' })).toBeVisible();

    // Clear provider filter and group by Season Completion Date
    await page.getByLabel('Service').selectOption('');
    await page.getByLabel('Group by').selectOption('end_date');
    await expect(page.getByRole('heading', { name: 'Ready Now (Complete)' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Finishes Within 30 Days' })).toBeVisible();
    await captureSnapshot('watchlist-grouped-by-end-date');

    // Back to No Grouping, update state & star rating, and remove an item
    await page.getByLabel('Group by').selectOption('none');
    await page.getByLabel('State for Severance').selectOption('watching');
    await expect(page.getByLabel('State for Severance')).toHaveValue('watching');

    const pittRating = page.getByRole('slider', { name: 'Rating for The Pitt' });
    await pittRating.fill('4');
    await expect(pittRating).toHaveAttribute('aria-valuetext', '4 out of 5 stars');

    await page.getByRole('button', { name: 'Remove The Bear' }).click();
    await expect(page.locator('article[data-item-id]')).toHaveCount(2);

    // Trigger manual refresh and verify status banner
    await page.getByRole('button', { name: 'Refresh Now' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Refreshed 4 media items' })).toBeVisible();
  });

  test('reorders titles via the batch reorder modal', async ({ page, captureSnapshot }) => {
    await page.goto('/');

    const cards = page.locator('article[data-item-id]');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText('Severance');
    await expect(cards.nth(2)).toContainText('The Bear');

    await page.getByRole('button', { name: 'Reorder titles in All Titles' }).click();

    const dialog = page.getByRole('dialog', { name: 'Reorder All Titles' });
    await expect(dialog).toBeVisible();

    // Move The Bear from #3 to #0.5 (ahead of #1) to verify decimal/rank preview & commit
    const bearRankInput = dialog.getByLabel('Global rank for The Bear');
    await bearRankInput.fill('0.5');
    await expect(dialog.getByText('#3 → #1')).toBeVisible();
    await captureSnapshot('watchlist-reorder-modal');

    await dialog.getByRole('button', { name: 'Apply Order' }).click();
    await expect(dialog).toBeHidden();

    // Verify DOM order updated
    await expect(cards.nth(0)).toContainText('The Bear');
    await expect(cards.nth(1)).toContainText('Severance');
    await expect(cards.nth(2)).toContainText('The Pitt');
    await captureSnapshot('watchlist-after-reorder');
  });

  test('avoids redundant /api/providers and /api/watchlist requests when switching filters or groupings', async ({
    page,
  }) => {
    const apiRequests: Array<{ method: string; path: string }> = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.startsWith('/api/')) {
        apiRequests.push({ method: req.method(), path: url.pathname });
      }
    });

    await page.goto('/');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    const initialProviderCalls = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/providers',
    ).length;
    expect(initialProviderCalls).toBe(1);

    // Switch grouping and sort several times — /api/providers must NOT be re-fetched
    await page.getByLabel('Group by').selectOption('service');
    await expect(page.getByRole('heading', { name: 'Apple TV+' })).toBeVisible();
    await page.getByLabel('Group by').selectOption('end_date');
    await expect(page.getByRole('heading', { name: 'Ready Now (Complete)' })).toBeVisible();
    await page.getByLabel('Group by').selectOption('none');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    const afterGroupingProviderCalls = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/providers',
    ).length;
    expect(afterGroupingProviderCalls).toBe(1);

    // Changing the client-side Service filter must NOT trigger any GET /api/watchlist or GET /api/providers call
    const watchlistCallsBeforeFilter = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/watchlist',
    ).length;
    await page.getByLabel('Service').selectOption('prov-max');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await page.getByLabel('Service').selectOption('');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    const watchlistCallsAfterFilter = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/watchlist',
    ).length;
    expect(watchlistCallsAfterFilter).toBe(watchlistCallsBeforeFilter);
    expect(
      apiRequests.filter((r) => r.method === 'GET' && r.path === '/api/providers').length,
    ).toBe(1);
  });
});
