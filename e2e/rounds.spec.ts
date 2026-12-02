import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import pg from 'pg';

// Writing-round numbers through the real stack (text-round-numbers D3–D6): A shares every
// date with B. A pause of over 30 minutes is made by moving the server's receipt time of
// the writes already made (`diary_operations.received_at`, the only time rounds use), then
// both pages are opened again, as they would be after the pause; nothing sleeps.
const run = Date.now().toString(36);
const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 });

test.afterAll(async () => {
  await db.end();
});

// Contexts opened with browser.newContext() outlive the test on the worker's browser, and
// their pages keep polling into every later test; each test closes the ones it opened.
test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

async function signedIn(browser: Browser, name: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('开发登录').fill(name);
  await page.getByRole('button', { name: '开发登录' }).click();
  await expect(page.getByRole('button', { name: `账号：${name}` })).toBeVisible();
  return page;
}

async function pair(browser: Browser, prefix: string) {
  const a = await signedIn(browser, `${prefix}a`);
  await a.getByRole('link', { name: '邀请搭档' }).click();
  await a.getByRole('button', { name: '生成邀请链接' }).click();
  const link = await a.getByLabel('邀请链接').inputValue();
  await a.getByRole('navigation', { name: '主要' }).getByRole('link', { name: '此刻' }).click();
  const b = await signedIn(browser, `${prefix}b`);
  await b.goto(link);
  await b.getByLabel('暂不设置').check();
  await b.getByRole('button', { name: '接受邀请' }).click();
  await expect(b).toHaveURL(/\/spaces\/[0-9a-f-]{36}$/);
  return { a, b };
}

/** "写今天" in the diary workspace; returns the date and A's diary ID, as the server lists it. */
async function writeToday(page: Page) {
  await page.goto('/days');
  await page.getByRole('button', { name: '写今天' }).click();
  await expect(page).toHaveURL(/\/days\/\d{4}-\d{2}-\d{2}$/);
  const date = page.url().split('/').at(-1)!;
  const diaryId = await page.evaluate(
    async (day) =>
      ((await (await fetch(`/api/days/${day}`)).json()) as { day: { mine: { diaryId: string } } })
        .day.mine.diaryId,
    date,
  );
  return { date, diaryId };
}

const mine = (page: Page) => page.getByRole('region', { name: '我的日记' });
const theirs = (page: Page) => page.getByRole('region', { name: 'TA 的日记' });
const editorIn = (region: Locator) => region.getByRole('textbox');
const synced = (region: Locator) =>
  expect(region.locator('.save-status')).toHaveText('已同步 · 对方可以看到', { timeout: 15_000 });
/** The numbers shown in a diary, in text order: the new one where a number fades over. */
const numbers = (region: Locator) =>
  region
    .locator('.round-mark:not(.round-mark-leave)')
    .evaluateAll((marks) => marks.map((mark) => mark.firstChild?.textContent ?? ''));

/** The writes of a diary received in the last 20 minutes now count as made `minutes` ago. */
async function receivedAgo(diaryId: string, minutes: number) {
  await db.query(
    `update diary_operations
        set received_at = now() - make_interval(mins => $2),
            written_at = now() - make_interval(mins => $2)
      where diary_id = $1 and received_at > now() - interval '20 minutes'`,
    [diaryId, minutes],
  );
}

async function typeAtEnd(page: Page, editor: Locator, text: string) {
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

/** Puts the caret right after `text` in an editor, as a click there would. */
async function caretAfter(editor: Locator, text: string) {
  await editor.click();
  await editor.evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(wanted);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + wanted.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      return;
    }
    throw new Error(`no text ${wanted}`);
  }, text);
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test('[adr:text-round-numbers#1] [adr:text-round-numbers#10] both people see the same numbers, shown only for the rounds looked at', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, `rn${browserName}${run}`);
  const { date, diaryId } = await writeToday(a);
  await editorIn(mine(a)).click();
  await a.keyboard.type('早上去公园散步，风很大。');
  await synced(mine(a));
  await receivedAgo(diaryId, 180);

  // B answers ten minutes after A wrote: the same round.
  await b.goto(`/days/${date}`);
  await typeAtEnd(b, editorIn(theirs(b)), '抱抱！');
  await synced(theirs(b));
  await receivedAgo(diaryId, 170);

  // Hours later, both open the day again and A writes on.
  await a.goto(`/days/${date}`);
  await b.goto(`/days/${date}`);
  await expect(editorIn(mine(a))).toContainText('抱抱！');
  expect(await numbers(mine(a))).toEqual([]);
  await typeAtEnd(a, editorIn(mine(a)), '\n晚上又补了一段。');
  await synced(mine(a));
  await expect.poll(() => numbers(mine(a))).toEqual(['1', '1', '2']);
  await expect.poll(() => numbers(theirs(b))).toEqual(['1', '1', '2']);
  await shot(a, 'rounds-a-own-diary');
  await shot(b, 'rounds-b-same-numbers');

  // Written inside the old morning passage, the new words are the newest round at once,
  // never the morning's number, and both people agree once it is saved.
  await caretAfter(editorIn(mine(a)), '早上去公园');
  await a.keyboard.type('（又去了一次）');
  await expect.poll(() => numbers(mine(a))).toEqual(['1', '2', '1', '1', '2']);
  await synced(mine(a));
  await expect.poll(() => numbers(theirs(b))).toEqual(['1', '2', '1', '1', '2']);

  // Nothing shows until a round is looked at (D5).
  await expect(theirs(b).locator('.round-mark').first()).toHaveCSS('opacity', '0');
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(0);
  const tinted = (role: string) =>
    theirs(b)
      .locator(`.round-${role}`)
      .allTextContents()
      .then((texts) => texts.join(''));

  // A plain click on B's reply names its round, tints it and the round after it, and shows
  // the numbers of both.
  await theirs(b).locator('.diary-editor [class*="author-slot"]', { hasText: '抱抱！' }).click();
  await expect(theirs(b).locator('.author-info')).toContainText('写于');
  await expect(theirs(b).locator('.author-info')).toContainText('· 第 1 轮');
  await expect.poll(() => tinted('current')).toBe('早上去公园散步，风很大。抱抱！');
  await expect.poll(() => tinted('after')).toBe('（又去了一次）\n晚上又补了一段。');
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(5);
  await expect(theirs(b).locator('.round-mark-shown').first()).toHaveCSS('opacity', '1');
  await shot(b, 'rounds-click-names-round');
  await b.keyboard.press('Escape');
  await b.mouse.move(0, 0);
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(0);
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);

  // The box of the words themselves: the piece holding them starts with the line break.
  const reply = await editorIn(theirs(b)).evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf('晚上又补了一段。');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + '晚上又补了一段。'.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    }
    return null;
  });
  const middle = { x: reply!.x + reply!.width / 2, y: reply!.y + reply!.height / 2 };

  // The mouse over the evening passage looks at its round and the one before it, until it
  // leaves; it names nothing.
  await b.mouse.move(middle.x, middle.y);
  await expect.poll(() => tinted('current')).toBe('（又去了一次）\n晚上又补了一段。');
  await expect.poll(() => tinted('before')).toBe('早上去公园散步，风很大。抱抱！');
  await shot(b, 'rounds-hover');
  await b.mouse.move(0, 0);
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(0);

  // A drag that selects text looks at the rounds selected; only a plain click names one.
  await b.mouse.move(reply!.x + 2, reply!.y + reply!.height / 2);
  await b.mouse.down();
  await b.mouse.move(reply!.x + reply!.width - 2, reply!.y + reply!.height / 2, { steps: 5 });
  await b.mouse.up();
  await b.mouse.move(0, 0);
  await expect.poll(() => tinted('current')).toBe('（又去了一次）\n晚上又补了一段。');
  await expect(theirs(b).locator('.author-info')).toContainText('· 第 1 轮');
  // A double click selects a word: its second press takes back what the first one named.
  await b.mouse.dblclick(middle.x, middle.y);
  await expect(theirs(b).locator('.author-info')).toHaveCount(0);

  // The feed shows the same numbers, read-only, once the last writing is a history point
  // (before, the feed folds a diary being written).
  await expect
    .poll(() =>
      b.evaluate(
        async (day) =>
          (
            (await (await fetch(`/api/days/${day}`)).json()) as {
              day: { partner: { writing: boolean } };
            }
          ).day.partner.writing,
        date,
      ),
    )
    .toBe(false);
  await b.goto('/days');
  const feed = b.locator(`.feed-diary[data-diary="${diaryId}"]`);
  await expect.poll(() => numbers(feed)).toEqual(['1', '2', '1', '1', '2']);
  await expect(feed.locator('.round-mark-shown')).toHaveCount(0);
  await feed.getByText('抱抱！').hover();
  await expect(feed.locator('.round-mark-shown')).toHaveCount(5);
  await expect(feed.locator('.round-current', { hasText: '抱抱！' })).toHaveCount(1);
  await shot(b, 'rounds-feed');

  // Copying the text takes no numbers: what the editor puts on the clipboard.
  await editorIn(mine(a)).focus();
  await a.evaluate(() => {
    const set = DataTransfer.prototype.setData;
    DataTransfer.prototype.setData = function (format, data) {
      if (format === 'text/plain') document.body.dataset.copied = data;
      set.call(this, format, data);
    };
  });
  await a.keyboard.press('ControlOrMeta+a');
  await a.keyboard.press('ControlOrMeta+c');
  await expect(a.locator('body')).toHaveAttribute(
    'data-copied',
    '早上去公园（又去了一次）散步，风很大。抱抱！\n晚上又补了一段。',
  );
});

test('[adr:text-round-numbers#5] [adr:text-round-numbers#6] one round shows none, a small fix takes none, and deleting a round renumbers', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, `rs${browserName}${run}`);
  const { date, diaryId } = await writeToday(a);
  await editorIn(mine(a)).click();
  await a.keyboard.type('第一次写的。');
  await synced(mine(a));
  await b.goto(`/days/${date}`);
  await typeAtEnd(b, editorIn(theirs(b)), '我也在');
  await synced(theirs(b));
  // Written together: one round, so no numbers anywhere.
  await expect(editorIn(mine(a))).toContainText('我也在');
  expect(await numbers(mine(a))).toEqual([]);
  expect(await numbers(theirs(b))).toEqual([]);
  await shot(a, 'rounds-one-round-none');
  await receivedAgo(diaryId, 180);

  await a.goto(`/days/${date}`);
  await typeAtEnd(a, editorIn(mine(a)), '\n第二次写的。');
  await synced(mine(a));
  await receivedAgo(diaryId, 120);
  await a.goto(`/days/${date}`);
  await typeAtEnd(a, editorIn(mine(a)), '\n第三次写的。');
  await synced(mine(a));
  await expect.poll(() => numbers(mine(a))).toEqual(['1', '1', '2', '3']);

  // A comma added later inside the first passage gets no number of its own.
  await caretAfter(editorIn(mine(a)), '第一次');
  await a.keyboard.type('，');
  await synced(mine(a));
  await expect.poll(() => numbers(mine(a))).toEqual(['1', '1', '2', '3']);

  // The second round deleted whole: the third becomes the second.
  await caretAfter(editorIn(mine(a)), '第二次写的。');
  for (let i = 0; i < '第二次写的。\n'.length; i++) await a.keyboard.press('Backspace');
  await synced(mine(a));
  await expect(editorIn(mine(a))).not.toContainText('第二次');
  await expect(editorIn(mine(a))).toContainText('第三次写的。');
  await expect.poll(() => numbers(mine(a))).toEqual(['1', '1', '2']);
  await expect.poll(() => numbers(theirs(b))).toEqual(['1', '1', '2']);

  // An IME composing right before a number (Chromium drives one through CDP): the pinyin
  // never shows as text, the confirmed word lands before the number, which then follows it.
  if (browserName === 'chromium') {
    const ime = await a.context().newCDPSession(a);
    await editorIn(mine(a)).click();
    await a.keyboard.press('ControlOrMeta+End');
    await ime.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await ime.send('Input.imeSetComposition', { text: 'nih', selectionStart: 3, selectionEnd: 3 });
    await ime.send('Input.insertText', { text: '你好' });
    await synced(mine(a));
    await expect(editorIn(mine(a))).toContainText('第三次写的。你好');
    await expect(editorIn(mine(a))).not.toContainText('nih');
    await expect(editorIn(theirs(b))).toContainText('第三次写的。你好');
    await expect.poll(() => numbers(mine(a))).toEqual(['1', '1', '2']);
    const last = mine(a).locator('.round-mark').last();
    await expect
      .poll(() => last.evaluate((mark) => mark.previousSibling?.textContent?.endsWith('你好')))
      .toBe(true);
  }
});
