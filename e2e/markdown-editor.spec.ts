import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { devLogin } from './login.ts';

// Writing with Markdown formats through the real stack in Chromium and WebKit
// (markdown-formatting D5, D6, D7, D12): the markers of the format at the caret show and
// the others hide, arrow keys never stop inside a hidden marker, a task's box checks the
// own task, the shortcuts toggle formats, the phone toolbar sits above the keyboard, and
// the info line keeps its place at the top of a long diary and says when it is offline.
const run = Date.now().toString(36);

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

const editor = (page: Page) => page.locator('.diary-editor').getByRole('textbox');

async function writeToday(
  browser: Browser,
  name: string,
  options: {
    viewport?: { width: number; height: number };
    touch?: boolean;
    /** An iPhone's user agent, which takes ProseMirror's iOS paths. */
    iPhone?: boolean;
    /** Runs on the new page before anything loads. */
    before?: (page: Page) => Promise<void>;
  } = {},
): Promise<Page> {
  const page = await (
    await browser.newContext({
      viewport: options.viewport ?? { width: 1280, height: 800 },
      ...(options.touch ? { hasTouch: true, isMobile: true } : {}),
      ...(options.iPhone ? { userAgent: devices['iPhone 13'].userAgent } : {}),
    })
  ).newPage();
  await options.before?.(page);
  await page.goto('/login');
  await devLogin(page, name);
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/days');
  await page.getByRole('button', { name: '写今天' }).click();
  await expect(editor(page)).toBeVisible();
  return page;
}

const KEYBOARD = 300;

/**
 * A phone keyboard as the page sees it: while an editable text has the focus, the visual
 * viewport is `KEYBOARD` shorter than the window (a headless browser shows none).
 */
const fakeKeyboard = async (page: Page) => {
  await page.addInitScript((height) => {
    let up = false;
    Object.defineProperty(VisualViewport.prototype, 'height', {
      configurable: true,
      get: () => window.innerHeight - (up ? height : 0),
    });
    const set = (value: boolean) => {
      up = value;
      window.visualViewport?.dispatchEvent(new Event('resize'));
    };
    const editable = (event: Event) => (event.target as HTMLElement).isContentEditable;
    document.addEventListener('focusin', (event) => editable(event) && set(true));
    document.addEventListener('focusout', (event) => editable(event) && set(false));
  }, KEYBOARD);
};

/** Pastes `text` as the clipboard would, without Enter continuing a list. */
const pasteInto = (page: Page, text: string) =>
  editor(page).evaluate((element, value) => {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? value : '') },
    });
    element.dispatchEvent(event);
  }, text);

/** The text itself, every marker included, a line per editor line. */
const raw = (page: Page) =>
  editor(page).evaluate((element) =>
    [...element.querySelectorAll(':scope > .editor-line')]
      .map((line) => [...line.childNodes].map((node) => node.textContent).join(''))
      .join('\n'),
  );

/** The text a reader sees in the editor: hidden markers are not there. */
const shown = (page: Page) =>
  editor(page).evaluate((element) => (element as HTMLElement).innerText);

/** Whether the caret sits inside a hidden marker, which it never may. */
const caretHidden = (page: Page) =>
  page.evaluate(() => {
    const node = getSelection()?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    return !!element?.closest('.md-hidden');
  });

test('[adr:markdown-formatting#5] [adr:block-markers-always-hidden#1] [adr:block-markers-always-hidden#3] [adr:block-markers-always-hidden#4] FMT-07 inline markers show at the caret, leading ones never', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdcaret-${browserName}-${run}`);
  await editor(page).click();
  await pasteInto(page, '今天**很想你**呀\n- 一项\n- [ ] 买花');
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });

  // The caret on the task line: its markers stay hidden and its box drawn.
  await expect.poll(() => shown(page)).toBe('今天很想你呀\n一项\n买花');
  const task = editor(page).locator('[data-md-task]');
  await expect(task).toHaveCount(1);

  // From the first line's start rightwards and down: the bold's markers show once the
  // caret touches them, and the caret never stands inside a hidden one.
  await page.keyboard.press('ControlOrMeta+Home');
  await expect.poll(() => shown(page)).toBe('今天很想你呀\n一项\n买花');
  for (let step = 0; step < 14; step++) {
    await page.keyboard.press('ArrowRight');
    // The browser places it first; the editor moves it off at the next selection change.
    await expect.poll(() => caretHidden(page)).toBe(false);
    if (step === 1) await expect.poll(() => shown(page)).toMatch(/^今天\*\*很想你\*\*呀\n/);
  }
  // Typed at the start of the task's text, the words go after its markers.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.type('去');
  await expect.poll(() => raw(page)).toBe('今天**很想你**呀\n- 一项\n- [ ] 去买花');

  // A press on the drawn box checks the own task without moving the caret.
  const caret = await page.evaluate(() => getSelection()!.anchorOffset);
  await task.click({ position: { x: 8, y: 10 } });
  await expect(task).toHaveAttribute('data-md-task', 'checked');
  await expect.poll(() => raw(page)).toBe('今天**很想你**呀\n- 一项\n- [x] 去买花');
  expect(await page.evaluate(() => getSelection()!.anchorOffset)).toBe(caret);
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
});

test('[adr:block-markers-always-hidden#3] [adr:block-markers-always-hidden#1] an IME composes visibly after hidden leading markers and in an empty item', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium takes IME events from the test');
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdime-${browserName}-${run}`);
  const ime = await page.context().newCDPSession(page);
  const compose = async (pinyin: string, text: string) => {
    await ime.send('Input.imeSetComposition', {
      text: pinyin,
      selectionStart: pinyin.length,
      selectionEnd: pinyin.length,
    });
    // While composing, the pinyin is on screen, not inside hidden markers.
    expect(await caretHidden(page)).toBe(false);
    await expect.poll(() => shown(page)).toContain(pinyin);
    await ime.send('Input.insertText', { text });
  };
  await editor(page).click();
  await pasteInto(page, '- [ ] 买花');
  await page.keyboard.press('Home');
  await compose('qu', '去');
  await expect.poll(() => raw(page)).toBe('- [ ] 去买花');

  // Enter gives an empty task, its markers shown while the caret is on it.
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect.poll(() => raw(page)).toBe('- [ ] 去买花\n- [ ] ');
  await expect(editor(page).locator('.md-lead')).toHaveText(['- [ ] ']);
  await compose('kanhai', '看海');
  await expect.poll(() => raw(page)).toBe('- [ ] 去买花\n- [ ] 看海');
  await expect(editor(page).locator('.md-lead')).toHaveCount(0);
  await expect(editor(page).locator('[data-md-task]')).toHaveCount(2);
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
});

test('[adr:block-markers-always-hidden#5] a Chinese keyboard’s 【】 and 》 before a space become a task and a quote', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdcn-${browserName}-${run}`);
  await editor(page).click();
  await page.keyboard.type('- ');
  await page.keyboard.insertText('【】');
  await page.keyboard.press('Space');
  await page.keyboard.insertText('买花');
  await expect.poll(() => raw(page)).toBe('- [ ] 买花');
  await expect(editor(page).locator('[data-md-task]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('》');
  await page.keyboard.press('Space');
  await page.keyboard.insertText('想你');
  await expect.poll(() => raw(page)).toBe('- [ ] 买花\n> 想你');
  await expect.poll(() => shown(page)).toBe('买花\n想你');
  // Elsewhere they stay as typed.
  await page.keyboard.insertText('》');
  await page.keyboard.press('Space');
  await expect.poll(() => raw(page)).toBe('- [ ] 买花\n> 想你》 ');
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
});

test('[adr:markdown-formatting#4] FMT-08 shortcuts toggle formats on the selection', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdkeys-${browserName}-${run}`);
  await editor(page).click();
  await page.keyboard.type('很想你');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => shown(page)).toBe('**很想你**');
  await page.keyboard.press('ControlOrMeta+b');
  await expect.poll(() => shown(page)).toBe('很想你');
  await page.keyboard.press('End');
  await page.keyboard.press('ControlOrMeta+Shift+8');
  await expect.poll(() => raw(page)).toBe('- 很想你');
  await expect.poll(() => shown(page)).toBe('很想你');
  await page.keyboard.press('Enter');
  await page.keyboard.type('还有');
  await expect.poll(() => raw(page)).toBe('- 很想你\n- 还有');
  await page.keyboard.press('Tab');
  await expect.poll(() => raw(page)).toBe('- 很想你\n  - 还有');
  const bullets = () =>
    editor(page)
      .locator('[data-md-marker]')
      .evaluateAll((lines) => lines.map((line) => line.getAttribute('data-md-marker')));
  await expect.poll(bullets).toEqual(['•', '◦']);
  // Backspace at the text's start takes the item's markers away (block-markers-always-hidden D4).
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => raw(page)).toBe('- 很想你\n还有');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => raw(page)).toBe('- 很想你\n  - 还有');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect.poll(() => raw(page)).toBe('- 很想你\n  - 还有\n');
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
});

test('[adr:markdown-formatting#6] [adr:phone-toolbar-on-demand#1] [adr:phone-toolbar-on-demand#3] FMT-09 the phone toolbar folds to 「Aa」 on the keyboard and formats the line', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium emulates a phone’s coarse pointer');
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdbar-${browserName}-${run}`, {
    viewport: { width: 375, height: 740 },
    touch: true,
    before: fakeKeyboard,
  });
  const toolbar = page.getByRole('toolbar', { name: '格式' });
  const fold = page.getByRole('button', { name: '格式' });
  // Folded to 「Aa」 on the keyboard; opened, the bar sits on the keyboard.
  await editor(page).tap();
  await expect(fold).toBeVisible();
  await expect(toolbar).toHaveCount(0);
  await fold.tap();
  await expect(toolbar).toBeVisible();
  const box = (await toolbar.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(740 - KEYBOARD);
  await page.keyboard.type('买花');
  await toolbar.getByRole('button', { name: '任务' }).tap();
  await expect.poll(() => raw(page)).toBe('- [ ] 买花');
  await toolbar.getByRole('button', { name: '引用' }).tap();
  await expect.poll(() => raw(page)).toBe('> - [ ] 买花');
  await expect.poll(() => shown(page)).toBe('买花');
  // Its buttons never take the focus from the text.
  await expect(editor(page)).toBeFocused();
  await toolbar.getByRole('button', { name: '收起' }).tap();
  await expect(toolbar).toHaveCount(0);
  await expect(editor(page)).toBeFocused();

  // Written down past the keyboard's top, the line being written stays above 「Aa」.
  await page.keyboard.press('End');
  for (let line = 0; line < 12; line++) await page.keyboard.press('Enter');
  await page.keyboard.type('最后');
  const last = editor(page).locator('.editor-line').last();
  await expect
    .poll(async () => (await last.boundingBox())!.y + (await last.boundingBox())!.height)
    .toBeLessThanOrEqual((await fold.boundingBox())!.y);

  // Without the keyboard nothing covers the text.
  await editor(page).blur();
  await expect(fold).toHaveCount(0);
  await expect(toolbar).toHaveCount(0);
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
});

test('on an iPhone one Enter breaks the line once, before anything is typed on it', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'webkit', 'the iPhone’s Enter path is WebKit’s');
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdenter-${browserName}-${run}`, {
    viewport: { width: 390, height: 664 },
    touch: true,
    iPhone: true,
  });
  await editor(page).tap();
  await pasteInto(page, '> 引用\n后面');
  await page.getByText('引用').tap();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('写');
  // ProseMirror replays an iOS Enter 200 ms after it when the page did not change; a
  // second line break would be saved as well.
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  // The new line stays in the quote (block-markers-always-hidden D4).
  expect(await raw(page)).toBe('> 引用\n> 写\n后面');
});

test('[adr:block-markers-always-hidden#4] on a phone one tap on a task’s box checks it once', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdtap-${browserName}-${run}`, {
    viewport: { width: 390, height: 664 },
    touch: true,
    iPhone: true,
  });
  await editor(page).tap();
  await pasteInto(page, '- [ ] 买花\n后面');
  const task = editor(page).locator('[data-md-task]');
  const box = (await task.boundingBox())!;
  const indent = await task.evaluate((line) => parseFloat(getComputedStyle(line).paddingLeft));
  // A tap whose touchend is not cancelled is followed by its own mouse events, which
  // must not press the box a second time.
  await page.touchscreen.tap(box.x + indent / 2, box.y + box.height / 2);
  await expect.poll(() => raw(page)).toBe('- [x] 买花\n后面');
  await expect(task).toHaveAttribute('data-md-task', 'checked');
  await page.touchscreen.tap(box.x + indent / 2, box.y + box.height / 2);
  await expect.poll(() => raw(page)).toBe('- [ ] 买花\n后面');
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  expect(await raw(page)).toBe('- [ ] 买花\n后面');
});

test('[adr:markdown-formatting#12] FMT-10 the info line sticks to the top of a long diary and says when offline', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(120_000);
  // The sync socket can be cut, as going offline would (book.spec does the same).
  let online = true;
  const sockets = new Set<{ close: () => Promise<void> }>();
  const page = await writeToday(browser, `mdinfo-${browserName}-${run}`, {
    before: (opened) =>
      opened.routeWebSocket(/\/api\/sync$/, (ws) => {
        if (!online) return void ws.close();
        sockets.add(ws);
        ws.connectToServer();
        ws.onClose(() => sockets.delete(ws));
      }),
  });
  await editor(page).click();
  await page.keyboard.type(Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行`).join('\n'));
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  const info = page.locator('.diary-info').first();
  await expect(info.getByRole('button', { name: '历史' })).toBeVisible();
  await expect(info.getByRole('button', { name: '保存状态' })).toBeVisible();

  // Scrolled far down, the text moves up under the line, which stays where it was.
  const top = () => info.evaluate((element) => element.getBoundingClientRect().top);
  const firstLine = () =>
    editor(page)
      .locator('.editor-line')
      .first()
      .evaluate((element) => element.getBoundingClientRect().top);
  // From the diary's top, the wheel moves the text up past the line, which stays on top.
  await page.keyboard.press('ControlOrMeta+Home');
  // The caret, scrolled into view, is not under the line (D12).
  const firstText = () =>
    editor(page)
      .locator('.editor-line')
      .first()
      .evaluate((element) => {
        const range = document.createRange();
        range.setStart(element.firstChild!.firstChild ?? element.firstChild!, 0);
        range.setEnd(element.firstChild!.firstChild ?? element.firstChild!, 1);
        return range.getBoundingClientRect().top;
      });
  const infoBottom = () => info.evaluate((element) => element.getBoundingClientRect().bottom);
  await expect.poll(async () => (await firstText()) >= (await infoBottom()) - 1).toBe(true);
  await page.mouse.move(640, 500);
  await page.mouse.wheel(0, 600);
  await expect.poll(async () => (await firstLine()) < (await top()) - 100).toBe(true);
  const stuck = await info.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
    return element.contains(hit);
  });
  expect(stuck).toBe(true);
  await expect(info).toBeInViewport();

  // Offline: a few words beside the icons, not only in a hover.
  online = false;
  for (const ws of sockets) await ws.close();
  await page.keyboard.type('断网时写的');
  await expect(info.locator('.info-short')).toHaveText('离线，已存在本机', { timeout: 15_000 });
  online = true;
  await expect(info.locator('.info-short')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器');
});

test('[adr:markdown-formatting#11] FMT-12 emojis come from the picker, ⌘⇧E and the colon candidates, never from another site', async ({
  browser,
  browserName,
}) => {
  test.setTimeout(90_000);
  const elsewhere: string[] = [];
  const page = await writeToday(browser, `mdemoji-${browserName}-${run}`, {
    before: async (page) => {
      page.on('request', (request) => {
        const { hostname } = new URL(request.url());
        if (hostname !== 'localhost' && hostname !== '127.0.0.1') elsewhere.push(request.url());
      });
    },
  });
  await editor(page).click();
  await page.keyboard.type('今天');

  // The info line's button opens the picker at the caret; a pick goes in and it stays open.
  await page.getByRole('button', { name: '插入表情' }).click();
  const picker = page.getByRole('dialog', { name: '表情' });
  await picker.getByRole('searchbox', { name: '搜索表情' }).fill('日落');
  await picker.getByRole('gridcell', { name: '日落', exact: true }).click();
  await expect.poll(() => raw(page)).toBe('今天🌇');
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(editor(page)).toBeFocused();

  await page.keyboard.press('ControlOrMeta+Shift+E');
  await expect(picker).toBeVisible();
  // What was picked last comes first.
  await expect(picker.getByRole('group', { name: '最近' }).getByRole('button')).toHaveText(['🌇']);
  // A category tab scrolls its group into view and is marked; "颜文字" shows the kaomoji.
  const food = picker.getByRole('button', { name: '食物与饮料' });
  await food.click();
  await expect(food).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.getByRole('gridcell', { name: '葡萄', exact: true })).toBeInViewport();
  await picker.getByRole('button', { name: '颜文字' }).click();
  await picker.getByRole('button', { name: '(≧▽≦)' }).click();
  await expect.poll(() => raw(page)).toBe('今天🌇(≧▽≦)');
  await page.keyboard.press('Escape');

  // A Chinese colon and a name: the candidates, Enter puts the first in place of the query.
  await editor(page).focus();
  await page.keyboard.type('：日出');
  const candidates = page.getByRole('listbox', { name: '表情候选' });
  await expect(candidates.getByRole('option').first()).toContainText('🌅');
  await page.keyboard.press('Enter');
  await expect(candidates).toHaveCount(0);
  await expect.poll(() => raw(page)).toBe('今天🌇(≧▽≦)🌅');
  // A colon then a space is only a colon.
  await page.keyboard.type(':sun ');
  await expect(candidates).toHaveCount(0);
  await expect(page.locator('.save-status')).toHaveText('已保存到服务器', { timeout: 15_000 });
  expect(elsewhere).toEqual([]);
});

test('[adr:markdown-formatting#11] FMT-12 on a phone the emoji panel takes the keyboard’s place and gives it back', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium emulates a phone’s coarse pointer');
  test.setTimeout(90_000);
  const page = await writeToday(browser, `mdpanel-${browserName}-${run}`, {
    viewport: { width: 375, height: 740 },
    touch: true,
    before: fakeKeyboard,
  });
  await editor(page).tap();
  await page.keyboard.type('早');
  await page.getByRole('button', { name: '格式' }).tap();
  const toolbar = page.getByRole('toolbar', { name: '格式' });
  await toolbar.getByRole('button', { name: '表情' }).tap();
  const panel = page.getByRole('dialog', { name: '表情' });
  await expect(panel).toBeVisible();
  await expect(editor(page)).not.toBeFocused();
  // The bar sits on the panel.
  const bar = (await toolbar.boundingBox())!;
  const below = (await panel.boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(below.y + 1);
  // The text being written is not under the panel or the bar.
  const line = (await editor(page).locator('.editor-line').last().boundingBox())!;
  expect(line.y + line.height).toBeLessThanOrEqual(bar.y);
  await panel.getByRole('gridcell').first().tap();
  await panel.getByRole('gridcell').first().tap();
  await expect.poll(async () => [...(await raw(page))].length).toBe(3);
  await toolbar.getByRole('button', { name: '键盘' }).tap();
  await expect(panel).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});
