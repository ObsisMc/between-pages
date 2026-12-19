import { expect, test, type Browser, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Gift ideas through the real stack (gift-ideas acceptance): A keeps an idea for B, B writes
// under it and sets its hearts, B says "收到了" and A says "送出了" on B's wish, each puts a
// gift off the lists on the wall, and only the giver writes a card. On a phone a flow's two
// lists are segments. Names carry the browser and a per-run suffix, so projects and reruns
// stay apart; each step leaves a screenshot in the test's output for acceptance.
const run = Date.now().toString(36);

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

const PHONE = { width: 390, height: 844 };

async function signedIn(
  browser: Browser,
  name: string,
  viewport?: { width: number; height: number },
): Promise<Page> {
  const page = await (await browser.newContext(viewport ? { viewport } : {})).newPage();
  page.on('dialog', (dialog) => void dialog.accept());
  await page.goto('/login');
  await devLogin(page, name);
  await expect(page.getByRole('button', { name: `账号：${name}` })).toBeAttached();
  return page;
}

async function bound(browser: Browser, browserName: string, tag: string, phone = false) {
  const names = { a: `a${browserName}${run}${tag}`, b: `b${browserName}${run}${tag}` };
  const a = await signedIn(browser, names.a);
  await a.goto('/partner');
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  const b = await signedIn(browser, names.b, phone ? PHONE : undefined);
  await b.goto(link);
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);
  return { a, b, names };
}

const editor = (page: Page) => page.locator('.diary-editor').getByRole('textbox');
const saved = (page: Page) =>
  expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible();
const shoot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

/** A new item from a list's own button: a wish with its hearts, or an idea without. */
async function newItem(page: Page, list: string, button: string, name: string, note: string) {
  await page.getByRole('region', { name: list }).getByRole('button', { name: button }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('名称').fill(name);
  await form.getByLabel('备注').fill(note);
  await form.getByRole('button', { name: /^(许个愿|记下)$/ }).click();
  await expect(form).toHaveCount(0);
}

async function recordGift(page: Page, direction: string, name: string) {
  await page.getByRole('tab', { name: /礼物墙/ }).click();
  await page.getByRole('button', { name: '记一份礼物' }).click();
  const form = page.getByRole('dialog', { name: '记一份礼物' });
  await form.getByRole('radio', { name: direction }).click();
  await form.getByLabel('名称').fill(name);
  await form.getByRole('button', { name: '记下' }).click();
  await expect(form).toHaveCount(0);
}

test('[adr:gift-ideas#1] [adr:gift-ideas#2] [adr:gift-ideas#3] [adr:gift-ideas#4] [adr:gift-ideas#11] an idea for B gets B’s hearts and words, both kinds reach the wall from either side, and either records a gift', async ({
  browser,
  browserName,
}) => {
  // Two accounts, a dozen pages and a live editor.
  test.setTimeout(120_000);
  const { a, b, names } = await bound(browser, browserName, 'gi');

  // A keeps an idea for B on A's own page of "给 B"; B has not set hearts yet.
  await a.goto('/wishes');
  await newItem(a, `我想送 ${names.b} 的`, '记个想送的', '香薰蜡烛', '冬天点');
  const giving = a.getByRole('region', { name: `我想送 ${names.b} 的` });
  const idea = giving.locator('li.idea', { hasText: '香薰蜡烛' });
  await expect(idea.getByText(`${names.b} 还没点心`)).toBeVisible();

  // B wishes on B's own page of "给我", beside the idea A keeps for B: both pages show.
  await b.goto('/wishes');
  await b.getByRole('tab', { name: /给我/ }).click();
  await newItem(b, '我想要的', '许个愿', '灰色围巾', '要羊毛的');
  const offered = b.getByRole('region', { name: `${names.a} 想送我的` });
  const forMe = offered.locator('li.idea', { hasText: '香薰蜡烛' });
  await expect(forMe).toBeVisible();
  await expect(b.getByRole('region', { name: '我想要的' }).getByText('灰色围巾')).toBeVisible();

  // B asks under the idea and sets three hearts.
  await forMe.getByRole('button', { name: '留言' }).click();
  await editor(b).click();
  await b.keyboard.type('木质香的可以吗？');
  await saved(b);
  await forMe.getByRole('button', { name: '3 颗心' }).click();
  await expect(forMe.getByRole('button', { name: '3 颗心' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await shoot(b, '1-b-to-me-hearts-and-words');

  // A sees who set the hearts and that B wrote; A cannot set them.
  await a.reload();
  await expect(idea.getByText(`${names.b} 点了`)).toBeVisible();
  await expect(idea.getByRole('img', { name: '想要程度 3/5' })).toBeVisible();
  await expect(idea.getByRole('button', { name: /留言/ })).toContainText('新留言');
  await expect(idea.getByRole('button', { name: '3 颗心' })).toHaveCount(0);
  await shoot(a, '2-a-to-b-sees-hearts');

  // B received it: it leaves the list for the wall, its thread folded there and read-only.
  await b.reload();
  await b.getByRole('tab', { name: /给我/ }).click();
  await forMe.getByRole('button', { name: '收到了' }).click();
  await expect(offered.locator('li.idea')).toHaveCount(0);
  await b.getByRole('tab', { name: /礼物墙/ }).click();
  const scented = b.locator('li.gift', { hasText: '香薰蜡烛' });
  await expect(scented.getByText(`${names.a} 送给我`)).toBeVisible();
  await scented.getByRole('button', { name: '当时的留言' }).click();
  await expect(editor(b)).toHaveAttribute('contenteditable', 'false');

  // A gave B's wish: "送出了" on B's page of "给 B" puts it on the wall as A's.
  await a.reload();
  const theirs = a.getByRole('region', { name: `${names.b} 想要的` });
  await theirs
    .locator('li.wish', { hasText: '灰色围巾' })
    .getByRole('button', { name: '送出了' })
    .click();
  await expect(theirs.locator('li.wish')).toHaveCount(0);

  // Each records a gift off the lists, the right way round.
  await recordGift(a, `我送给 ${names.b}`, '手写信');
  await recordGift(b, `${names.a} 送给我`, '热红酒');
  await a.reload();
  await a.getByRole('tab', { name: /礼物墙/ }).click();
  for (const gift of ['灰色围巾', '手写信', '热红酒', '香薰蜡烛'])
    await expect(
      a.locator('li.gift', { hasText: gift }).getByText(`我送给 ${names.b}`),
    ).toBeVisible();
  // B recorded the wine, so B may delete it; only A, its giver, writes its card.
  const wine = a.locator('li.gift', { hasText: '热红酒' });
  await wine.getByRole('button', { name: '修改' }).click();
  await expect(wine.getByRole('button', { name: '写卡片' })).toBeVisible();
  await expect(wine.getByRole('button', { name: '删除' })).toHaveCount(0);
  await shoot(a, '3-a-wall');
  await b.reload();
  await b.getByRole('tab', { name: /礼物墙/ }).click();
  const bWine = b.locator('li.gift', { hasText: '热红酒' });
  await bWine.getByRole('button', { name: '修改' }).click();
  await expect(bWine.getByRole('button', { name: '删除' })).toBeVisible();
  await expect(bWine.getByRole('button', { name: '写卡片' })).toHaveCount(0);
  await shoot(b, '4-b-wall');
});

test('[adr:gift-ideas#11] on a phone a flow’s lists are segments with counts and new dots, and the unread jump switches to one', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const { a, b, names } = await bound(browser, browserName, 'gp', true);
  await a.goto('/wishes');
  await newItem(a, `我想送 ${names.b} 的`, '记个想送的', '一本诗集', '睡前读');

  await b.goto('/wishes');
  const toMe = b.getByRole('tab', { name: /给我/ });
  await expect(toMe.getByRole('img', { name: '有新内容' })).toBeVisible();
  await toMe.click();
  const panel = b.getByRole('tabpanel', { name: /给我/ });
  const segment = panel.getByRole('radio', { name: /TA 想送的/ });
  // It rests on the segment holding something new, with its count and dot.
  await expect(segment).toHaveAttribute('aria-checked', 'true');
  await expect(segment).toContainText('TA 想送的 1');
  await expect(segment.getByRole('img', { name: '有新内容' })).toBeVisible();
  await expect(panel.getByRole('region', { name: '我想要的' })).toBeHidden();
  // Away on the other segment, the unread jump switches back to the idea.
  await panel.getByRole('radio', { name: /我想要的/ }).click();
  await expect(panel.getByRole('region', { name: `${names.a} 想送我的` })).toBeHidden();
  const seen = b.waitForResponse((r) => r.url().endsWith('/api/space/seen') && r.ok());
  await b.getByRole('button', { name: '跳到第一处' }).click();
  await expect(segment).toHaveAttribute('aria-checked', 'true');
  await expect(panel.getByRole('region', { name: `${names.a} 想送我的` })).toBeVisible();
  // Read, it is no longer new, and the switch stays where it is.
  await seen;
  await expect(segment.getByRole('img', { name: '有新内容' })).toHaveCount(0);
  await expect(segment).toHaveAttribute('aria-checked', 'true');
  await shoot(b, '5-b-phone-segments');

  await panel.getByRole('radio', { name: /我想要的/ }).click();
  await expect(panel.getByRole('region', { name: '我想要的' })).toBeVisible();
  await expect(panel.getByRole('region', { name: `${names.a} 想送我的` })).toBeHidden();
  await shoot(b, '6-b-phone-my-wishes');
});
