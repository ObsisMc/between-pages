import { expect, test, type Locator, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Markdown formats in the reading view through the real stack in Chromium and WebKit
// (markdown-formatting D1, D2, D8): text written in the editor shows in the feed one block
// per line with its formats and without its effective markers, a long list item wraps
// under its own text, and copying gives Markdown with hard breaks. The API runs with
// HISTORY_IDLE_MS=3000, so the feed shows new text seconds after the last commit.
const run = Date.now().toString(36);

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

const editor = (page: Page) => page.locator('.diary-editor').getByRole('textbox');

/** Pastes `text` into the editor as the clipboard would, without Enter continuing a list. */
const pasteInto = (page: Page, text: string) =>
  editor(page).evaluate((element, value) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? value : '') },
    });
    element.dispatchEvent(event);
  }, text);

/** The left edge of the first character of `text` inside `piece`, by its text geometry. */
const leftOf = (piece: Locator, offset: number) =>
  piece.evaluate((element, at) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, at);
    range.setEnd(element.firstChild!, at + 1);
    return range.getBoundingClientRect().left;
  }, offset);

test('[adr:markdown-formatting#5] [adr:markdown-formatting#6] FMT-01 FMT-05 the feed shows the formats one block per line, markers hidden', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await devLogin(page, `md-${browserName}-${run}`);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/days');
  await page.getByRole('button', { name: '写今天' }).click();
  await expect(editor(page)).toBeVisible();
  await editor(page).click();
  const item = '这一项写得很长很长，长到在手机的宽度上一定会折到第二行，再折到第三行也可以';
  await pasteInto(
    page,
    [
      '# 标题',
      '**很想你** 和 *一点点* ~~不算~~ `代码`',
      `- ${item}`,
      '- [x] 买花',
      '> 引用的第一行',
      '> 引用的第二行',
      '---',
      '[看海](https://example.com/sea) 与 <b>不渲染</b>',
    ].join('\n'),
  );
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });

  await page.goto('/days');
  const feed = page.locator('.feed-diary').first();
  await expect(async () => {
    await page.reload();
    await expect(feed).toContainText('很想你', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  const text = feed.locator('.day-text');

  await expect(text.locator('.md-h1')).toHaveText('标题');
  await expect(text.locator('.md-strong')).toHaveText('很想你');
  await expect(text.locator('.md-em')).toHaveText('一点点');
  await expect(text.locator('.md-strike')).toHaveText('不算');
  await expect(text.locator('.md-code')).toHaveText('代码');
  await expect(text.locator('.md-task input[type="checkbox"]')).toBeChecked();
  await expect(text.locator('.md-task input[type="checkbox"]')).toBeDisabled();
  await expect(text.locator('.md-quoted')).toHaveCount(2);
  await expect(text.locator('.md-hr')).toHaveCount(1);
  const link = text.getByRole('link', { name: '看海' });
  await expect(link).toHaveAttribute('href', 'https://example.com/sea');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(text.locator('b')).toHaveCount(0);
  await expect(text).toContainText('<b>不渲染</b>');
  // No effective marker is drawn; every line is still a line.
  const shown = await text.evaluate((element) => (element as HTMLElement).innerText);
  expect(shown).not.toMatch(/\*\*|~~|`|^#|^>|\]\(/m);
  await expect(text.locator('.md-line')).toHaveCount(8);

  // The long item wraps, and its later lines start under its text, not under the bullet.
  const piece = text.locator('.md-bullet [data-from]').first();
  const lines = await piece.evaluate((element) => element.getClientRects().length);
  expect(lines).toBeGreaterThan(1);
  const first = await leftOf(piece, 0);
  const wrapped = await piece.evaluate((element) => {
    const node = element.firstChild!;
    const range = document.createRange();
    const top = (at: number) => {
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      return range.getBoundingClientRect();
    };
    for (let at = 1; at < node.textContent!.length; at++)
      if (top(at).top > top(0).bottom - 1) return top(at).left;
    return null;
  });
  expect(wrapped).not.toBeNull();
  expect(Math.abs(wrapped! - first)).toBeLessThan(1);
  // The quote bar runs down both quote lines without a gap.
  const bars = await text
    .locator('.md-quoted')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect()));
  expect(Math.abs(bars[1]!.top - bars[0]!.bottom)).toBeLessThan(1);
});

test('[adr:markdown-formatting#2] FMT-03 copying from the feed gives Markdown with hard breaks, pasted back unchanged', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  await page.goto('/login');
  await devLogin(page, `mdcopy-${browserName}-${run}`);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/days');
  await page.getByRole('button', { name: '写今天' }).click();
  await editor(page).click();
  await page.keyboard.type('**一段**\n同一段\n\n下一段');
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  const day = page.url();

  await page.goto('/days');
  const text = page.locator('.feed-diary').first().locator('.day-text');
  await expect(async () => {
    await page.reload();
    await expect(text).toContainText('下一段', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
  await page.evaluate(() => {
    const set = DataTransfer.prototype.setData;
    DataTransfer.prototype.setData = function (format, data) {
      if (format === 'text/plain') document.body.dataset.copied = data;
      set.call(this, format, data);
    };
  });
  // The whole text, selected as a reader would with a drag.
  await text.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+c');
  await expect(page.locator('body')).toHaveAttribute('data-copied', '**一段**  \n同一段\n\n下一段');
  const copied = await page.locator('body').getAttribute('data-copied');

  // Pasted into the diary after its text: the same Markdown again, line breaks and all.
  await page.goto(day);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await pasteInto(page, copied!);
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  await expect
    .poll(() =>
      editor(page).evaluate((element) =>
        [...element.children].map((line) => line.textContent).join('\n'),
      ),
    )
    .toBe('**一段**\n同一段\n\n下一段\n**一段**\n同一段\n\n下一段');
});

/**
 * Where an editor line's text starts and where its second visual line starts, by the
 * geometry of the characters drawn: markers that are hidden, shown leading markers and a
 * drawn bullet are not its text.
 */
const lineGeometry = (line: Locator) =>
  line.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let start: { left: number; bottom: number } | null = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement!.closest('.md-hidden, .md-lead, .md-marker')) continue;
      for (let at = 0; at < node.textContent!.length; at++) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        if (!box.width) continue;
        start ??= box;
        if (box.top > start.bottom - 1) return { text: start.left, wrapped: box.left };
      }
    }
    return { text: start?.left ?? null, wrapped: null };
  });

test('[adr:markdown-formatting#6] FMT-06 the editor hangs list markers before wrapped text', async ({
  page,
  browserName,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await devLogin(page, `mdedit-${browserName}-${run}`);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/days');
  await page.getByRole('button', { name: '写今天' }).click();
  await editor(page).click();
  const long = '写得很长很长，长到在手机的宽度上一定会折到第二行，再折到第三行也可以';
  await pasteInto(
    page,
    [`- 一项${long}`, `  - 嵌套${long}`, `> 引用${long}`, `> 第二行`, '', '**很想你**'].join('\n'),
  );
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });

  const lines = editor(page).locator('.editor-line');
  await expect(lines).toHaveClass([
    /md-bullet/,
    /md-bullet/,
    /md-quoted/,
    /md-quoted/,
    /^editor-line$/,
    /^editor-line$/,
  ]);
  const check = async () => {
    const outer = await lineGeometry(lines.nth(0));
    const nested = await lineGeometry(lines.nth(1));
    const quote = await lineGeometry(lines.nth(2));
    for (const line of [outer, nested, quote])
      expect(Math.abs(line.wrapped! - line.text!)).toBeLessThan(1);
    // The nested item's text starts further in than the outer item's.
    expect(nested.text!).toBeGreaterThan(outer.text!);
  };
  // The caret on the last line: the lists above are drawn as read, markers hidden.
  await expect(editor(page).locator('[data-md-marker]')).toHaveCount(2);
  await check();
  // Everything selected: only the bold's markers show; the leading ones stay hidden and
  // the lines drawn the same (block-markers-always-hidden D1).
  await page.keyboard.press('ControlOrMeta+a');
  await expect(editor(page).locator('.md-mark')).toHaveText(['**', '**']);
  await expect(editor(page).locator('[data-md-marker]')).toHaveCount(2);
  await check();
  // The quote bar runs down both quote lines without a gap.
  const bars = await lines.evaluateAll((elements) =>
    elements.slice(2, 4).map((element) => element.getBoundingClientRect()),
  );
  expect(Math.abs(bars[1]!.top - bars[0]!.bottom)).toBeLessThan(1);
});
