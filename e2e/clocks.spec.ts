import { expect, test, type Browser, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Two clocks through the real stack (two-clocks acceptance): each person's browser reports
// its own zone, and the partner's clock on the home page follows it after they travel. Names carry the
// browser and a per-run suffix, so projects running at once and reruns stay independent.
const run = Date.now().toString(36);

// Contexts opened with browser.newContext() outlive the test on the worker's browser, and
// their pages keep polling into every later test; each test closes the ones it opened.
test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

/** The partner's clock face on the home page (opening-book-home D2). */
const partnerClock = (page: Page) => page.locator('.clock-face', { hasText: 'TA 那边' });

async function signedIn(browser: Browser, name: string, timezoneId: string): Promise<Page> {
  const page = await (await browser.newContext({ timezoneId })).newPage();
  await page.goto('/login');
  await devLogin(page, name);
  await expect(page.getByRole('button', { name: `账号：${name}` })).toBeVisible();
  return page;
}

test('[adr:two-clocks#2] shows the partner the zone their browser reports, and follows a trip', async ({
  browser,
  browserName,
}) => {
  // Two accounts through several pages: 29–31 s on the dev machine (2026-11-08), over the
  // default budget before the invitation moved; 60 s as the wishes test has.
  test.setTimeout(60_000);
  const name = (who: string) => `${who}${browserName}${run}clock`;
  const a = await signedIn(browser, name('a'), 'America/Los_Angeles');
  await expect(a.getByText(/TA 那边/)).toHaveCount(0);

  await a.getByRole('link', { name: '邀请搭档' }).click();
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  await a.getByRole('navigation', { name: '主要' }).getByRole('link', { name: '此刻' }).click();
  const b = await signedIn(browser, name('b'), 'Asia/Tokyo');
  await b.goto(link);
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);
  await b.goto('/');
  await expect(partnerClock(b)).toContainText('北美太平洋时间');

  await a.reload();
  await expect(partnerClock(a)).toContainText('日本标准时间');

  // B travels to London: the same account in a browser set to London time.
  const away = await signedIn(browser, name('b'), 'Europe/London');
  await expect(partnerClock(away)).toContainText('北美太平洋时间');
  // The home reports the zone only once its clocks have loaded, so the report may still be
  // on its way when they show; A reloads once the server has it.
  await expect
    .poll(() =>
      a.evaluate(
        async () =>
          ((await (await fetch('/api/clocks')).json()) as { partner: { timezone: string } }).partner
            .timezone,
      ),
    )
    .toBe('Europe/London');
  await a.reload();
  await expect(partnerClock(a)).toContainText('英国时间');
});
