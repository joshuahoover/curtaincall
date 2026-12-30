import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/testFixtures';

async function navigateToSettings(page: Page) {
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  const menuBtn = page.getByRole('button', { name: 'Navigation menu' });
  if (await menuBtn.isVisible()) {
    await menuBtn.click();
  }
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
}

test.describe('Multi-user public sign-up, sign-in, and account flows', () => {
  test('supports signing out, creating a public member account, hiding admin refresh, and signing back in', async ({
    page,
    mockApi,
    captureSnapshot,
  }) => {
    // Start logged out
    mockApi.currentUser = null;

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in to CurtainCall' })).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Site owner? Sign in with Cloudflare Access' }),
    ).toHaveAttribute('href', '/api/auth/access-login');
    await captureSnapshot('auth-sign-in');

    // Switch to Create account tab and verify autofill/accessibility attributes
    await page.getByRole('tab', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

    const emailInput = page.getByLabel('Email address');
    const passwordInput = page.getByLabel('Password', { exact: true });
    const nameInput = page.getByLabel('Display name (optional)');

    await expect(emailInput).toHaveAttribute('autocomplete', 'username');
    await expect(passwordInput).toHaveAttribute('autocomplete', 'new-password');
    await expect(nameInput).toHaveAttribute('autocomplete', 'name');

    await emailInput.fill('newmember@example.com');
    await passwordInput.fill('my-secure-passphrase');
    await nameInput.fill('Morgan');

    // Toggle show password works cleanly
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    await captureSnapshot('auth-create-account');

    await page.getByRole('button', { name: 'Create account' }).click();

    // Signed in as member: Watchlist loads, global admin Refresh Now button is hidden
    await expect(page.getByRole('heading', { name: 'CurtainCall' })).toBeVisible();
    await expect(page.locator('article[data-item-id]')).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Refresh Now' })).toHaveCount(0);

    // Account section in Settings shows member email, lets user update display name and sign out
    await navigateToSettings(page);
    await expect(page.getByText('newmember@example.com')).toBeVisible();

    await page.getByLabel('Display name').fill('Morgan Lee');
    await page.getByRole('button', { name: 'Save Name' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Display name updated.' })).toBeVisible();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Sign in to CurtainCall' })).toBeVisible();

    // Sign back in with the newly created account
    await page.getByLabel('Email address').fill('newmember@example.com');
    await page.getByLabel('Password', { exact: true }).fill('my-secure-passphrase');
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.locator('article[data-item-id]')).toHaveCount(3);
  });
});
