import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/testFixtures';

async function navigateToTab(page: Page, tabName: 'Watchlist' | 'Inbox' | 'Settings') {
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  const menuBtn = page.getByRole('button', { name: 'Navigation menu' });
  if (await menuBtn.isVisible()) {
    await menuBtn.click();
  }
  await page.getByRole('button', { name: tabName, exact: true }).click();
}

test.describe('Inbox and Settings flows', () => {
  test('reviews inbox suggestions, approves to watchlist, and dismisses remaining item', async ({
    page,
    captureSnapshot,
  }) => {
    await page.goto('/');

    await navigateToTab(page, 'Inbox');
    const slowHorsesCard = page.locator('article.card', { hasText: 'Slow Horses' });
    const andorCard = page.locator('article.card', { hasText: 'Andor' });

    await expect(slowHorsesCard).toBeVisible();
    await expect(andorCard).toBeVisible();

    await slowHorsesCard.getByText('Score breakdown').click();
    await expect(slowHorsesCard.getByText('Trusted podcast: The Watch')).toBeVisible();
    await captureSnapshot('inbox-suggestions');

    await slowHorsesCard.getByRole('button', { name: 'Approve to Watchlist' }).click();
    await expect(slowHorsesCard).toBeHidden();

    await andorCard.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByRole('heading', { name: 'No pending suggestions' })).toBeVisible();

    // Verify approved suggestion now appears on the Watchlist
    await navigateToTab(page, 'Watchlist');
    await expect(page.getByRole('link', { name: 'Slow Horses' })).toBeVisible();
  });

  test('manages preferred services, genre preferences, and RSS sources in Settings', async ({
    page,
    captureSnapshot,
  }) => {
    await page.goto('/');

    await navigateToTab(page, 'Settings');
    await expect(page.getByRole('heading', { name: 'Preferred Streaming Services' })).toBeVisible();
    await captureSnapshot('settings-default');

    // Add Hulu and promote it up one slot
    await page.getByLabel('Select a preferred streaming service').selectOption('prov-hulu');
    await page.getByRole('button', { name: '+ Add Service' }).click();
    await expect(page.getByRole('button', { name: 'Move Hulu up' })).toBeVisible();
    await page.getByRole('button', { name: 'Move Hulu up' }).click();

    // Add a liked genre and an avoided genre
    await page.getByLabel('Select genre to like').selectOption('Thriller');
    await page.getByRole('button', { name: '+ Like' }).click();
    await expect(page.getByText('Like: Thriller')).toBeVisible();

    await page.getByLabel('Select genre to avoid').selectOption('Horror');
    await page.getByRole('button', { name: '+ Avoid' }).click();
    await expect(page.getByText('Avoid: Horror')).toBeVisible();

    // Add, disable, and delete a source
    await page.getByLabel('Source name').fill('Prestige TV Podcast');
    await page.getByLabel('Source URL').fill('https://example.com/feeds/prestige-tv.xml');
    await page.getByLabel('Source type').selectOption('podcast');
    await page.getByRole('button', { name: 'Add Source' }).click();

    const newSourceRow = page.locator('.source-row', { hasText: 'Prestige TV Podcast' });
    await expect(newSourceRow).toBeVisible();
    await captureSnapshot('settings-after-edits');

    await newSourceRow.getByRole('button', { name: 'Disable' }).click();
    await expect(newSourceRow.getByRole('button', { name: 'Enable' })).toBeVisible();

    await newSourceRow.getByRole('button', { name: 'Delete' }).click();
    await expect(newSourceRow).toBeHidden();
  });
});
