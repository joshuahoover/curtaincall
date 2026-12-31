import { test, expect } from './fixtures/testFixtures';

test.describe('Quick Add modal', () => {
  test('searches TMDB, previews streaming & season details, and saves to watchlist', async ({
    page,
    captureSnapshot,
  }) => {
    await page.goto('/');
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    await page.getByRole('button', { name: '+ Quick Add' }).click();

    const dialog = page.getByRole('dialog', { name: 'Quick Add Title' });
    await expect(dialog).toBeVisible();

    const searchBox = dialog.getByRole('combobox', { name: 'Search TV series or movies' });
    await searchBox.fill('Shogun');

    const shogunOption = dialog.getByRole('option', { name: /Shōgun/i });
    await expect(shogunOption).toBeVisible();
    await captureSnapshot('quick-add-search-results');

    await shogunOption.click();

    await expect(dialog.getByText('Season 1 · confirmed · Ended 2024-04-23')).toBeVisible();
    await expect(dialog.getByText('Hulu', { exact: true })).toBeVisible();

    await dialog.getByLabel('Watchlist notes').fill('Recommended on The Watch podcast');
    await captureSnapshot('quick-add-preview');

    await dialog.getByRole('button', { name: 'Add to Watchlist' }).click();
    await expect(dialog).toBeHidden();

    await expect(page.locator('article[data-item-id]')).toHaveCount(4);
    await expect(page.getByRole('link', { name: 'Shōgun' })).toBeVisible();
    await expect(page.getByText('Note: Recommended on The Watch podcast')).toBeVisible();
  });
});
