import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/testFixtures';

async function ensureFilterMenuOpen(page: Page) {
  const trigger = page.getByRole('button', { name: 'Filters and sorting' });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') {
    await trigger.click();
  }
  const menu = page.getByRole('region', { name: 'Filter and sort options' });
  await expect(menu).toBeVisible();
  return menu;
}

async function ensureFilterMenuClosed(page: Page) {
  const trigger = page.getByRole('button', { name: 'Filters and sorting' });
  if ((await trigger.getAttribute('aria-expanded')) === 'true') {
    await page.keyboard.press('Escape');
  }
  await expect(page.getByRole('region', { name: 'Filter and sort options' })).toBeHidden();
}

test.describe('Watchlist flows', () => {
  test('groups, filters behind menu, searches, updates items, and refreshes watchlist', async ({
    page,
    captureSnapshot,
  }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'CurtainCall' })).toBeVisible();
    await expect(page.getByText(/You want to see 3 titles/i)).toBeVisible();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);
    await expect(page.getByText('Latest season ended 2026-05-03')).toBeVisible();

    // Filter menu starts hidden so the watchlist page stays compact
    await expect(page.getByRole('region', { name: 'Filter and sort options' })).toBeHidden();
    await captureSnapshot('watchlist-default');

    // Open filter menu and group by US Streaming Service
    let filterMenu = await ensureFilterMenuOpen(page);
    await captureSnapshot('watchlist-filter-menu-open');
    await filterMenu.getByLabel('Group by').selectOption('service');
    await ensureFilterMenuClosed(page);

    await expect(page.getByRole('heading', { name: 'Apple TV+' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Max' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Hulu' })).toBeVisible();
    await captureSnapshot('watchlist-grouped-by-service');

    // Filter to Max only via the filter menu
    filterMenu = await ensureFilterMenuOpen(page);
    await filterMenu.getByLabel('Service').selectOption('prov-max');
    await ensureFilterMenuClosed(page);
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'The Pitt' })).toBeVisible();
    await expect(page.getByText(/Showing 1 of 3 titles/i)).toBeVisible();

    // Clear Max filter via active filter chip without reopening menu
    await page.getByRole('button', { name: 'Clear Max filter' }).click();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    // Filter by Genre (client-side) and then group by Season Completion Date
    filterMenu = await ensureFilterMenuOpen(page);
    await filterMenu.getByLabel('Genre').selectOption('Mystery');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Severance' })).toBeVisible();
    await filterMenu.getByLabel('Genre').selectOption('');
    await filterMenu.getByLabel('Group by').selectOption('end_date');
    await ensureFilterMenuClosed(page);
    await expect(page.getByRole('heading', { name: 'Ready Now (Complete)' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Finishes Within 30 Days' })).toBeVisible();
    await captureSnapshot('watchlist-grouped-by-end-date');

    // Use top-bar search button to filter titles inline
    await page.getByRole('button', { name: 'Search watchlist' }).click();
    const searchInput = page.getByLabel('Filter watchlist by title or note');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('bear');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'The Bear' })).toBeVisible();
    await page.getByRole('button', { name: 'Close watchlist search' }).click();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    // Back to No Grouping, update state & star rating, and remove an item
    filterMenu = await ensureFilterMenuOpen(page);
    await filterMenu.getByLabel('Group by').selectOption('none');
    await ensureFilterMenuClosed(page);
    await page.getByLabel('State for Severance').selectOption('watching');
    await expect(page.getByLabel('State for Severance')).toHaveValue('watching');

    const pittRating = page.getByRole('slider', { name: 'Rating for The Pitt' });
    await pittRating.fill('4');
    await expect(pittRating).toHaveAttribute('aria-valuetext', '4 out of 5 stars');

    await page.getByRole('button', { name: 'Remove The Bear' }).click();
    await expect(page.locator('article[data-item-id]')).toHaveCount(2);

    // Trigger manual refresh from consistent top header and verify status banner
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

    // Switch grouping several times — /api/providers must NOT be re-fetched
    const filterMenu = await ensureFilterMenuOpen(page);
    await filterMenu.getByLabel('Group by').selectOption('service');
    await expect(page.getByRole('heading', { name: 'Apple TV+' })).toBeVisible();
    await filterMenu.getByLabel('Group by').selectOption('end_date');
    await expect(page.getByRole('heading', { name: 'Ready Now (Complete)' })).toBeVisible();
    await filterMenu.getByLabel('Group by').selectOption('none');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    const afterGroupingProviderCalls = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/providers',
    ).length;
    expect(afterGroupingProviderCalls).toBe(1);

    // Changing client-side Service, Genre, Type, and Search filters must NOT trigger GET /api/watchlist or GET /api/providers
    const watchlistCallsBeforeFilter = apiRequests.filter(
      (r) => r.method === 'GET' && r.path === '/api/watchlist',
    ).length;
    await filterMenu.getByLabel('Service').selectOption('prov-max');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await filterMenu.getByLabel('Service').selectOption('');
    await filterMenu.getByLabel('Genre').selectOption('Comedy');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await filterMenu.getByLabel('Genre').selectOption('');
    await filterMenu.getByLabel('Type').selectOption('movie');
    await expect(page.locator('article[data-item-id]')).toHaveCount(0);
    await filterMenu.getByLabel('Type').selectOption('');
    await ensureFilterMenuClosed(page);
    await page.getByRole('button', { name: 'Search watchlist' }).click();
    await page.getByLabel('Filter watchlist by title or note').fill('pitt');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Close watchlist search' }).click();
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

