import { test as base, expect } from '@playwright/test';
import { installMockApi, type MockApiState } from './mockApi';

interface UiTestFixtures {
  mockApi: MockApiState;
  captureSnapshot: (name: string) => Promise<void>;
}

export const test = base.extend<UiTestFixtures>({
  mockApi: [
    async ({ page }, use) => {
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];

      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      };
      const onPageError = (err: Error) => {
        pageErrors.push(err.message);
      };

      page.on('console', onConsole);
      page.on('pageerror', onPageError);

      const state = await installMockApi(page);
      await use(state);

      page.off('console', onConsole);
      page.off('pageerror', onPageError);

      expect(pageErrors, 'Uncaught page errors detected').toEqual([]);
      expect(consoleErrors, 'Browser console errors detected').toEqual([]);
    },
    { auto: true },
  ],

  captureSnapshot: async ({ page }, use, testInfo) => {
    await use(async (name: string) => {
      const screenshot = await page.screenshot({ fullPage: true });
      await testInfo.attach(name, {
        body: screenshot,
        contentType: 'image/png',
      });
    });
  },
});

export { expect };
