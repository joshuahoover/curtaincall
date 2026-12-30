import { test, expect } from './fixtures/testFixtures';

test.describe('PWA metadata, shortcuts, and offline status', () => {
  test('exposes valid web app manifest, Cloudflare Access credentials attribute, and mobile meta tags', async ({
    page,
    request,
  }) => {
    await page.goto('/');

    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toContain('viewport-fit=cover');

    const manifestLink = page.locator('link[rel="manifest"]');
    await expect(manifestLink).toHaveAttribute('href', '/site.webmanifest');
    await expect(manifestLink).toHaveAttribute('crossorigin', 'use-credentials');

    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
      'content',
      'yes',
    );
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
      'content',
      'CurtainCall',
    );

    const manifestRes = await request.get('/site.webmanifest');
    expect(manifestRes.ok()).toBe(true);
    const manifest = (await manifestRes.json()) as {
      id?: string;
      scope?: string;
      display?: string;
      start_url?: string;
      icons?: Array<{ src: string; sizes: string; purpose?: string }>;
      shortcuts?: Array<{ name: string; url: string }>;
    };

    expect(manifest.id).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons?.some((icon) => icon.sizes === '192x192' && icon.purpose === 'any')).toBe(
      true,
    );
    expect(
      manifest.icons?.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'),
    ).toBe(true);
    expect(manifest.shortcuts?.map((s) => s.url)).toEqual([
      '/?tab=watchlist',
      '/?tab=watched',
      '/?tab=inbox',
    ]);
  });

  test('opens directly to the requested tab via manifest shortcut query parameter', async ({
    page,
  }) => {
    await page.goto('/?tab=inbox');
    await expect(page.getByRole('region', { name: 'Suggested from sources inbox' })).toBeVisible();
    await expect(page.getByText(/pending suggestions?/i)).toBeVisible();

    await page.goto('/?tab=watched');
    await expect(page.getByText(/You(?:'ve| have) watched/i)).toBeVisible();
  });

  test('displays offline banner when disconnected and clears it on reconnect', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'CurtainCall' })).toBeVisible();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);

    const offlineBanner = page
      .getByRole('status')
      .filter({ hasText: "You're offline. Reconnect to load or update your watchlist." });

    await expect(offlineBanner).toBeHidden();

    await context.setOffline(true);
    await expect(offlineBanner).toBeVisible();

    await context.setOffline(false);
    await expect(offlineBanner).toBeHidden();
  });
});
