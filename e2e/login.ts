import type { Page } from '@playwright/test';

/**
 * Signs in as `name` with the development login on the login page `page` shows, and returns
 * once the page the login lands on has loaded, the app's scripts included.
 *
 * The login ends in a full navigation back from the mock issuer, and a click waits only for
 * that navigation to commit. The dev server then serves the app as a few hundred separate
 * modules, which took about 4 s in WebKit on CI; without this wait an assertion's 5 s went
 * to loading the page instead of to what the page does.
 */
export async function devLogin(page: Page, name: string): Promise<void> {
  const before = new URL(page.url());
  await page.getByLabel('开发登录').fill(name);
  await page.getByRole('button', { name: '开发登录' }).click();
  // The issuer's redirects never commit, so the next URL is the app's: `/`, or the login
  // page again with `?error=`.
  await page.waitForURL((url) => url.origin === before.origin && url.href !== before.href);
}
