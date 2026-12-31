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

test.describe('Passwordless email OTP sign-in and account flows', () => {
  test('supports creating an account via email code, hiding admin refresh, updating display name, signing out, and signing back in', async ({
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

    const emailInput = page.getByLabel('Email address');
    await expect(emailInput).toHaveAttribute('autocomplete', 'email');
    await emailInput.fill('newmember@example.com');
    await page.getByRole('button', { name: 'Send sign-in code' }).click();

    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'newmember@example.com' })).toBeVisible();

    const codeInput = page.getByLabel('6-digit verification code');
    await expect(codeInput).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(codeInput).toHaveAttribute('inputmode', 'numeric');
    await codeInput.fill('123456');
    await captureSnapshot('auth-verify-code');

    await page.getByRole('button', { name: 'Verify & sign in' }).click();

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

    // Sign back in with another email code
    await page.getByLabel('Email address').fill('newmember@example.com');
    await page.getByRole('button', { name: 'Send sign-in code' }).click();
    await page.getByLabel('6-digit verification code').fill('123456');
    await page.getByRole('button', { name: 'Verify & sign in' }).click();

    await expect(page.locator('article[data-item-id]')).toHaveCount(3);
  });
});
