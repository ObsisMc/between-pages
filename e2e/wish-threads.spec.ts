import { expect, test, type Browser, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Threads under wishes through the real stack (wish-threads ADR): B asks under A's wish, A
// finds "新留言" and answers, each writing in their own color; once A has it, the thread
// follows the gift to the wall, folded and read-only. Names carry the browser and a per-run
// suffix, so projects and reruns stay apart.
const run = Date.now().toString(36);

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

async function signedIn(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/login');
  await devLogin(page, name);
  await expect(page.getByRole('button', { name: `账号：${name}` })).toBeVisible();
  return page;
}

async function bound(browser: Browser, browserName: string, tag: string) {
  const a = await signedIn(browser, `a${browserName}${run}${tag}`);
  await a.goto('/partner');
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  const b = await signedIn(browser, `b${browserName}${run}${tag}`);
  await b.goto(link);
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);
  return { a, b };
}

const editor = (page: Page) => page.locator('.diary-editor').getByRole('textbox');
const saved = (page: Page) =>
  expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible();
const shoot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

test('[adr:wish-threads#1] [adr:wish-threads#4] [adr:wish-threads#6] [adr:wish-threads#8] B asks under a wish, A answers, and the thread follows the gift to the wall', async ({
  browser,
  browserName,
}) => {
  // Two accounts, a dozen pages and two live editors.
  test.setTimeout(90_000);
  const { a, b } = await bound(browser, browserName, 'th');

  await a.goto('/wishes');
  await a.getByRole('button', { name: '许个愿' }).click();
  const form = a.getByRole('dialog', { name: '许个愿' });
  await form.getByLabel('名称').fill('灰色围巾');
  await form.getByRole('button', { name: '许个愿' }).click();
  await expect(a.getByRole('tab', { name: '我的心愿', selected: true })).toBeVisible();

  // B asks under A's wish: the thread is made as it opens.
  await b.goto('/wishes');
  const theirs = b.locator('li.wish', { hasText: '灰色围巾' });
  await theirs.getByRole('button', { name: '留言' }).click();
  await editor(b).click();
  await b.keyboard.type('想要深灰还是浅灰？');
  await saved(b);
  await shoot(b, '1-b-asks');

  // A sees "新留言" on the wish, opens it, and answers below in their own color.
  await a.reload();
  await a.getByRole('tab', { name: /我的心愿/ }).click();
  const mine = a.locator('li.wish', { hasText: '灰色围巾' });
  await expect(mine.getByRole('button', { name: /留言/ })).toContainText('新留言');
  await shoot(a, '2-a-sees-new');
  const seen = a.waitForResponse((r) => r.url().endsWith('/api/space/seen') && r.ok());
  await mine.getByRole('button', { name: /留言/ }).click();
  await expect(editor(a)).toHaveText('想要深灰还是浅灰？');
  await seen;
  await editor(a).click();
  await a.keyboard.press('ControlOrMeta+End');
  await a.keyboard.press('Enter');
  await a.keyboard.type('深灰，羊毛的');
  await saved(a);
  await expect(mine.getByRole('button', { name: /留言/ })).not.toContainText('新留言');
  // B sees the answer arrive live.
  await expect(editor(b)).toContainText('深灰，羊毛的');
  await expect(editor(b).locator('.author-slot-1, .author-slot-2')).not.toHaveCount(0);
  await shoot(a, '3-a-answers');
  await shoot(b, '4-b-sees-answer');

  // A has it: the thread leaves the list with the wish and is folded under the wall gift.
  await mine.getByRole('button', { name: '收到了' }).click();
  await a.getByRole('tab', { name: /礼物墙/ }).click();
  const onWall = a.locator('li.gift', { hasText: '灰色围巾' });
  await expect(onWall.getByRole('button', { name: '当时的留言' })).toBeVisible();
  await expect(onWall.locator('.diary-editor')).toHaveCount(0);
  await onWall.getByRole('button', { name: '当时的留言' }).click();
  await expect(onWall.getByText('心愿已经收到，留言只读')).toBeVisible();
  await expect(editor(a)).toContainText('想要深灰还是浅灰？');
  await expect(editor(a)).toHaveAttribute('contenteditable', 'false');
  await shoot(a, '5-a-wall-thread');

  // B finds it on the wall too, written no more.
  await b.goto('/wishes');
  await b.getByRole('tab', { name: /礼物墙/ }).click();
  await b.getByRole('button', { name: '当时的留言' }).click();
  await expect(editor(b)).toContainText('深灰，羊毛的');
  await expect(editor(b)).toHaveAttribute('contenteditable', 'false');
});
