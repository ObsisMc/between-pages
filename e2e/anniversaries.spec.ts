import { expect, test, type Browser, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Anniversaries through the real stack, each person in a browser of their own zone
// (anniversaries D3, partner-local-dates D1, D4, home-anniversary-countdown D3): A is at
// UTC−11, B at UTC+14, so B's today is always a day or two ahead of A's. A records B's
// birthday on B's today and a day on A's own today; A's home countdown says each is today,
// on whose side, and a gift B gets is dated on B's side and can be filed under that birthday. Names carry the browser and a per-run suffix.
const run = Date.now().toString(36);

// Contexts opened with browser.newContext() outlive the test on the worker's browser, and
// their pages keep polling into every later test; each test closes the ones it opened.
test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});
const BEHIND = 'Pacific/Pago_Pago';
const AHEAD = 'Pacific/Kiritimati';

async function signedIn(browser: Browser, name: string, timezoneId: string): Promise<Page> {
  const page = await (await browser.newContext({ timezoneId })).newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/login');
  await devLogin(page, name);
  await expect(page.getByRole('button', { name: `账号：${name}` })).toBeVisible();
  return page;
}

const todayIn = (zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format();

test('[adr:partner-local-dates#1] [adr:partner-local-dates#5] [adr:home-anniversary-countdown#2] the partner’s birthday is today on their side, a day on one’s own side is today too, and the gift is dated on theirs', async ({
  browser,
  browserName,
}) => {
  // Two accounts through several pages: 29–31 s on the dev machine (2026-11-08), over the
  // default budget before the invitation moved; 60 s as the wishes test has.
  test.setTimeout(60_000);
  const name = (who: string) => `${who}${browserName}${run}day`;
  const a = await signedIn(browser, name('a'), BEHIND);
  await a.getByRole('link', { name: '邀请搭档' }).click();
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  await a.getByRole('navigation', { name: '主要' }).getByRole('link', { name: '此刻' }).click();
  const b = await signedIn(browser, name('b'), AHEAD);
  await b.goto(link);
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);
  // Opening home reports each browser's zone.
  await b.goto('/');
  await expect(b.getByText(/TA 那边/).first()).toBeVisible();

  await a.goto('/');
  await a.getByRole('navigation', { name: '主要' }).getByRole('button', { name: /^一起/ }).click();
  await a.getByRole('menuitem', { name: /纪念日/ }).click();
  await a.getByRole('button', { name: '记下一天' }).click();
  await a.getByRole('dialog').getByLabel('日期').fill(todayIn(AHEAD));
  await a.getByRole('button', { name: '记下', exact: true }).click();
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect(a.locator('li.anniversary')).toContainText(`${name('b')} 的生日`);
  await expect(a.locator('li.anniversary')).toContainText('就是今天 · 按 TA 那边的日期');

  // A day met four years ago on A's today (so a 29 February stays a real day): over on
  // B's side already, so the list counts to next year, while A's own side is still on it.
  const met = todayIn(BEHIND).replace(/^\d+/, (year) => String(Number(year) - 4));
  await a.getByRole('button', { name: '记下一天' }).click();
  await a.getByRole('dialog').getByLabel('种类').selectOption({ label: '其他' });
  await a.getByRole('dialog').getByLabel('名称').fill('初见');
  await a.getByRole('dialog').getByLabel('日期').fill(met);
  await a.getByRole('button', { name: '记下', exact: true }).click();
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expect(a.locator('li.anniversary', { hasText: '初见' })).toContainText('5 周年');

  // A's home: B's birthday is today on B's side, the day met today on A's, with its years.
  await a.goto('/');
  const countdown = a.getByRole('region', { name: '纪念日倒数' });
  await expect(countdown.locator('p').first()).toHaveText('今天');
  await expect(countdown.getByRole('link', { name: '今天是 TA 的生日' })).toBeVisible();
  await expect(countdown.getByText(/按 TA 那边的日期/)).toBeVisible();
  await expect(countdown.getByRole('link', { name: '看看 TA 的心愿' })).toBeVisible();
  await expect(countdown.getByRole('link', { name: /初见 4 周年\s*今天/ })).toBeVisible();

  // A gift from A that B received is dated on B's side, filed under B's birthday.
  await b.goto('/wishes');
  await b.getByRole('tab', { name: '给我' }).click();
  await b.getByRole('button', { name: '许个愿' }).click();
  await b.getByRole('dialog').getByLabel('名称').fill('围巾');
  await b.getByRole('dialog').getByRole('button', { name: '许个愿' }).click();
  await b.locator('li.wish', { hasText: '围巾' }).getByRole('button', { name: '收到了' }).click();
  await expect(b.locator('li.wish')).toHaveCount(0);
  await a.goto('/wishes');
  await a.getByRole('tab', { name: /礼物墙/ }).click();
  const gift = a.locator('li.gift', { hasText: '围巾' });
  await expect(gift).toContainText(todayIn(AHEAD));
  await gift.getByRole('button', { name: '修改' }).click();
  await gift.getByLabel('场合').selectOption({ label: `${name('b')} 的生日` });
  await expect(gift.getByRole('link', { name: `${name('b')} 的生日` })).toBeVisible();

  await gift.getByRole('link', { name: `${name('b')} 的生日` }).click();
  await expect(a.getByRole('heading', { level: 1 })).toHaveText(`${name('b')} 的生日`);
  await expect(a.getByText(`围巾 · 我送的`)).toBeVisible();
});

test('[adr:phone-toolbar-on-demand#4] on a phone a note opens the emoji picker under itself, with no format bar', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium emulates a phone’s coarse pointer');
  test.setTimeout(60_000);
  const name = (who: string) => `${who}${browserName}${run}note`;
  const a = await (
    await browser.newContext({
      viewport: { width: 375, height: 667 },
      hasTouch: true,
      isMobile: true,
    })
  ).newPage();
  await a.goto('/login');
  await devLogin(a, name('a'));
  await expect(a.getByRole('button', { name: `账号：${name('a')}` })).toBeAttached();
  await a.goto('/partner');
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  const b = await signedIn(browser, name('b'), AHEAD);
  await b.goto(link);
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);

  await a.goto('/anniversaries');
  await a.getByRole('button', { name: '记下一天' }).tap();
  const dialog = a.getByRole('dialog', { name: '记下一天' });
  const note = dialog.getByRole('textbox', { name: '备注' });
  await note.tap();
  await a.keyboard.type('一起看海');
  await expect(a.getByRole('toolbar', { name: '格式' })).toHaveCount(0);
  await expect(a.getByRole('button', { name: '格式' })).toHaveCount(0);

  await dialog.getByRole('button', { name: '插入表情' }).tap();
  const picker = dialog.getByRole('dialog', { name: '表情' });
  await expect(picker.getByRole('gridcell').first()).toBeVisible();
  await expect(note).not.toBeFocused();
  // Under the note and on the screen, never over it.
  const field = (await note.boundingBox())!;
  const below = (await picker.boundingBox())!;
  expect(field.y + field.height).toBeLessThanOrEqual(below.y);
  expect(field.y).toBeGreaterThanOrEqual(0);
  expect(below.y + below.height).toBeLessThanOrEqual(667);
  await picker.getByRole('gridcell').first().tap();
  await expect.poll(async () => [...((await note.textContent()) ?? '')].length).toBe(5);
  // The button again: the picker goes, the note has the focus back.
  await dialog.getByRole('button', { name: '插入表情' }).tap();
  await expect(picker).toHaveCount(0);
  await expect(note).toBeFocused();
});
