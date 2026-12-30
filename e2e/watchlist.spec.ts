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

    // Switching to Watched and back to Watchlist must NOT re-fetch /api/providers
    const menuBtn = page.getByRole('button', { name: 'Navigation menu' });
    if (await menuBtn.isVisible()) {
      await menuBtn.click();
    }
    await page.getByRole('button', { name: 'Watched', exact: true }).click();
    await expect(page.getByText(/You have watched 0 titles/i)).toBeVisible();

    if (await menuBtn.isVisible()) {
      await menuBtn.click();
    }
    await page.getByRole('button', { name: 'Watchlist', exact: true }).click();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    expect(
      apiRequests.filter((r) => r.method === 'GET' && r.path === '/api/providers').length,
    ).toBe(1);
  });

  test('moves completed items to Watched, hides dropped/dismissed until re-added, and shows both views on shared page', async ({
    page,
    captureSnapshot,
  }) => {
    const navigateTo = async (tabName: 'Watchlist' | 'Watched') => {
      const menuBtn = page.getByRole('button', { name: 'Navigation menu' });
      if (await menuBtn.isVisible()) {
        await menuBtn.click();
      }
      await page.getByRole('button', { name: tabName, exact: true }).click();
    };

    await page.goto('/');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    // Visibility control is removed so Watchlist never displays watched/dropped/dismissed titles
    const filterMenu = await ensureFilterMenuOpen(page);
    await expect(filterMenu.getByLabel('Visibility')).toHaveCount(0);
    await ensureFilterMenuClosed(page);

    // Mark Severance as Completed -> disappears from Watchlist and appears in Watched
    await page.getByLabel('State for Severance').selectOption('completed');
    await expect(page.locator('article[data-item-id]')).toHaveCount(2);
    await expect(page.getByRole('link', { name: 'Severance' })).toHaveCount(0);

    // Mark The Bear as Dropped -> disappears from Watchlist and does not appear in Watched
    await page.getByLabel('State for The Bear').selectOption('dropped');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'The Bear' })).toHaveCount(0);

    // Navigate to Watched main menu view -> only Severance is shown
    await navigateTo('Watched');
    await expect(page.getByText(/You have watched 1 title/i)).toBeVisible();
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Severance' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'The Bear' })).toHaveCount(0);
    await captureSnapshot('watched-view');

    // Open shared link -> displays both Watchlist and Watched views, excluding Dropped The Bear
    await page.getByRole('button', { name: 'Share watchlist' }).click();
    const shareUrl = await page.getByLabel('Read-only watchlist share URL').inputValue();
    expect(shareUrl).toContain('/share/');

    // Intercept external TMDB navigations so popup clicks stay offline and deterministic
    await page.context().route('https://www.themoviedb.org/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>TMDB Mock</title><h1>TMDB</h1>',
      });
    });

    await page.goto(shareUrl);
    const watchlistTab = page.getByRole('tab', { name: /Watchlist/i });
    const watchedTab = page.getByRole('tab', { name: /Watched/i });
    await expect(watchlistTab).toHaveAttribute('aria-selected', 'true');
    await expect(watchedTab).toHaveAttribute('aria-selected', 'false');
    const sharedWatchlistLink = page.getByRole('link', { name: 'The Pitt' });
    await expect(sharedWatchlistLink).toBeVisible();
    await expect(sharedWatchlistLink).toHaveAttribute(
      'href',
      'https://www.themoviedb.org/tv/250307',
    );
    await expect(sharedWatchlistLink).toHaveAttribute('target', '_blank');
    await expect(sharedWatchlistLink).toHaveAttribute('rel', 'noopener noreferrer');
    const [watchlistPopup] = await Promise.all([
      page.waitForEvent('popup'),
      sharedWatchlistLink.click(),
    ]);
    await expect(watchlistPopup).toHaveURL('https://www.themoviedb.org/tv/250307');
    await watchlistPopup.close();

    await expect(page.getByRole('link', { name: 'Severance' })).toBeHidden();
    await expect(page.getByRole('link', { name: 'The Bear' })).toHaveCount(0);
    await captureSnapshot('shared-watchlist-tab');

    // Switch to Watched tab on shared page
    await watchedTab.click();
    await expect(watchedTab).toHaveAttribute('aria-selected', 'true');
    await expect(watchlistTab).toHaveAttribute('aria-selected', 'false');
    const sharedWatchedLink = page.getByRole('link', { name: 'Severance' });
    await expect(sharedWatchedLink).toBeVisible();
    await expect(sharedWatchedLink).toHaveAttribute('href', 'https://www.themoviedb.org/tv/95396');
    await expect(sharedWatchedLink).toHaveAttribute('target', '_blank');
    await expect(sharedWatchedLink).toHaveAttribute('rel', 'noopener noreferrer');
    const [watchedPopup] = await Promise.all([
      page.waitForEvent('popup'),
      sharedWatchedLink.click(),
    ]);
    await expect(watchedPopup).toHaveURL('https://www.themoviedb.org/tv/95396');
    await watchedPopup.close();

    await expect(page.getByRole('link', { name: 'The Pitt' })).toBeHidden();
    await expect(page.getByRole('link', { name: 'The Bear' })).toHaveCount(0);
    await captureSnapshot('shared-watched-tab');

    // Return to app and re-add Dropped "The Bear" via Quick Add -> restored to Watchlist
    await page.goto('/');
    await expect(page.locator('article[data-item-id]')).toHaveCount(1);
    await page.getByRole('button', { name: '+ Quick Add' }).click();
    const dialog = page.getByRole('dialog', { name: 'Quick Add Title' });
    await dialog.getByRole('combobox', { name: 'Search TV series or movies' }).fill('Bear');
    await dialog.getByRole('option', { name: /The Bear/i }).click();
    await dialog.getByRole('button', { name: 'Add to Watchlist' }).click();
    await expect(dialog).toBeHidden();

    await expect(page.locator('article[data-item-id]')).toHaveCount(2);
    await expect(page.getByRole('link', { name: 'The Bear' })).toBeVisible();
  });
});

