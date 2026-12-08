import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import pg from 'pg';
import { devLogin } from './login.ts';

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

async function signedIn(browser: Browser, name: string, touch = false): Promise<Page> {
  const page = await (await browser.newContext({ hasTouch: touch })).newPage();
  await page.goto('/login');
  await devLogin(page, name);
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

/**
 * Puts the caret right after `text` in an editor, as a click there would. ProseMirror takes
 * a DOM selection only on `selectionchange`, which comes after the call returns, so this
 * returns once that event has passed; a key pressed before it acts at the old caret. An
 * update in between (a round key arriving, a caret) makes ProseMirror write its old
 * selection back over the new one; the event then sees the old caret, and the caret is
 * placed again, so only an event that sees it where it was put counts. A caret the click
 * already put there needs no event.
 */
async function caretAfter(editor: Locator, text: string) {
  await editor.click();
  await editor.evaluate(
    (root, wanted) =>
      new Promise<void>((resolve, reject) => {
        const target = () => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const at = node.textContent!.indexOf(wanted);
            if (at >= 0) return { node, offset: at + wanted.length };
          }
          return null;
        };
        const place = () => {
          const at = target();
          if (!at) {
            document.removeEventListener('selectionchange', changed);
            return reject(new Error(`no text ${wanted}`));
          }
          getSelection()!.collapse(at.node, at.offset);
        };
        // Counted in characters from the start, as one place can be named by several nodes.
        const before = (node: Node, offset: number) => {
          const range = document.createRange();
          range.setStart(root, 0);
          range.setEnd(node, offset);
          return range.toString().length;
        };
        const there = () => {
          const at = target();
          const selection = getSelection()!;
          return (
            !!at &&
            selection.isCollapsed &&
            !!selection.anchorNode &&
            root.contains(selection.anchorNode) &&
            before(selection.anchorNode, selection.anchorOffset) === before(at.node, at.offset)
          );
        };
        const changed = () => {
          if (!there()) return place();
          document.removeEventListener('selectionchange', changed);
          resolve();
        };
        // The click may already have put it there: placing it again changes nothing, so no
        // event would come, and none is pending.
        if (there()) return resolve();
        document.addEventListener('selectionchange', changed);
        place();
      }),
    text,
  );
}

/**
 * The box, in the window, of characters `from` to `to` of the first `text` in an editor. The
 * text may span text nodes, since decorations such as the unread fade split them as time
 * passes; the round numbers between them are not part of it.
 */
function textBox(editor: Locator, text: string, from = 0, to = text.length) {
  return editor.evaluate(
    (root, [wanted, start, end]) => {
      const nodes: Text[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.parentElement?.closest('.ProseMirror-widget')) nodes.push(node as Text);
      }
      const at = nodes
        .map((node) => node.data)
        .join('')
        .indexOf(wanted as string);
      if (at < 0) throw new Error(`no text ${wanted}`);
      // The node and offset of a character index; an end belongs to the node it closes.
      const point = (index: number, closing: boolean) => {
        let passed = 0;
        for (const node of nodes) {
          if (closing ? index <= passed + node.length : index < passed + node.length) {
            return [node, index - passed] as const;
          }
          passed += node.length;
        }
        throw new Error(`no character ${index}`);
      };
      const range = document.createRange();
      range.setStart(...point(at + (start as number), false));
      range.setEnd(...point(at + (end as number), true));
      const { left, right, top, bottom } = range.getBoundingClientRect();
      return { left, right, top, bottom };
    },
    [text, from, to] as const,
  );
}

/**
 * Scrolls the box `scroller` holding `text` by 120 px, made tall enough to, and says how far
 * it scrolled and how far each number shown moved against the text: 0 when it moved with it.
 * Measured at once, before any later layout could put a number back.
 */
function scrolledNumbers(text: Locator, scroller: string) {
  return text.evaluate((root, selector) => {
    const box = root.closest<HTMLElement>(selector)!;
    const room = box.appendChild(document.createElement('div'));
    room.style.height = '200vh';
    const marks = [...root.querySelectorAll('.round-mark-shown')];
    const offsets = () =>
      marks.map((mark) => mark.getBoundingClientRect().top - root.getBoundingClientRect().top);
    const before = offsets();
    const start = box.scrollTop;
    box.scrollTop += 120;
    const scrolled = box.scrollTop - start;
    const after = offsets();
    box.scrollTop = start;
    room.remove();
    return { scrolled, moved: after.map((top, i) => Math.round(top - before[i]!)) };
  }, scroller);
}

const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test('[adr:text-round-numbers#1] [adr:text-round-numbers#10] [adr:rest-then-wheel-rounds#2] [adr:rest-then-wheel-rounds#5] both people see the same numbers, shown only for the rounds looked at', async ({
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
  // A number ending a line takes no room: each line stays one line high.
  expect(
    await editorIn(mine(a)).evaluate((element) =>
      [...element.children].map((line) =>
        Math.round(
          line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight),
        ),
      ),
    ),
  ).toEqual([1, 1]);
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
  // The tinted text, its lines joined by `\n`: the editor holds one element per line
  // (markdown-formatting D2), so a line break is the step from one line to the next.
  const tintedIn = (page: Page) =>
    theirs(page)
      .locator('.round-current')
      .evaluateAll((tints) => {
        let text = '';
        let line: Element | null = null;
        for (const tint of tints) {
          const at = tint.closest('.editor-line');
          if (line && at !== line) text += '\n';
          text += tint.textContent;
          line = at;
        }
        return text;
      });
  const tinted = () => tintedIn(b);
  const MORNING = '早上去公园散步，风很大。抱抱！';
  const EVENING = '（又去了一次）\n晚上又补了一段。';
  // The first time a diary of more rounds shows, how to step through them is told once.
  const hint = b.getByText('鼠标在字上停一下再滚动滚轮，看前后写的');
  await expect(hint).toBeVisible();

  // A plain click on B's reply tints that round alone, with its numbers, and names neither
  // author nor time, nor asks the server (rest-then-wheel-rounds D2).
  const asked: string[] = [];
  b.on('request', (request) => {
    if (/\/characters\//.test(request.url())) asked.push(request.url());
  });
  const morning = theirs(b).locator('.diary-editor [class*="author-slot"]', { hasText: '抱抱！' });
  await morning.click();
  await expect.poll(() => tinted()).toBe(MORNING);
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(3);
  await expect(theirs(b).locator('.round-mark-shown').first()).toHaveCSS('opacity', '1');
  await expect(theirs(b).locator('.author-info')).toHaveCount(0);
  await shot(b, 'rounds-click-tints-round');

  // The mouse resting there: where it stands shows above the text, and the wheel steps to
  // the next round instead of scrolling (rest-then-wheel-rounds D1).
  const label = theirs(b).locator('.round-step-label-shown');
  await expect(label).toHaveText('第 1 轮 / 共 2');
  await b.evaluate(() =>
    window.addEventListener('wheel', (event) => {
      document.body.dataset.wheelKept = String(event.defaultPrevented);
    }),
  );
  await b.mouse.wheel(0, 100);
  await expect.poll(() => tinted()).toBe(EVENING);
  await expect(b.locator('body')).toHaveAttribute('data-wheel-kept', 'true');
  await expect(label).toHaveText('第 2 轮 / 共 2');
  await expect(hint).toBeHidden();
  await shot(b, 'rounds-wheel-step');
  await b.mouse.wheel(0, -100);
  await expect.poll(() => tinted()).toBe(MORNING);
  await expect(label).toHaveText('第 1 轮 / 共 2');

  // The box of the words themselves: the piece holding them starts with the line break.
  const reply = await textBox(editorIn(theirs(b)), '晚上又补了一段。');
  const middle = { x: (reply.left + reply.right) / 2, y: (reply.top + reply.bottom) / 2 };

  // The mouse moved on to the evening passage: the label goes and the hover looks at its
  // round; resting there holds the wheel again, from that round.
  await b.mouse.move(middle.x, middle.y);
  await expect.poll(() => tinted()).toBe(EVENING);
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(2);
  await shot(b, 'rounds-hover');
  await expect(label).toHaveText('第 2 轮 / 共 2');
  // The numbers shown move with the text when the box holding the day scrolls, at once.
  expect(await scrolledNumbers(editorIn(theirs(b)), '.day-scroll')).toEqual({
    scrolled: 120,
    moved: [0, 0],
  });
  // Escape ends it until the mouse moves: the wheel scrolls.
  await b.keyboard.press('Escape');
  await expect(label).toHaveCount(0);
  await b.mouse.wheel(0, -100);
  await expect(b.locator('body')).toHaveAttribute('data-wheel-kept', 'false');
  await b.mouse.move(0, 0);
  await expect(theirs(b).locator('.round-mark-shown')).toHaveCount(0);
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);

  const charBox = (text: string, at: number) => textBox(editorIn(theirs(b)), text, at, at + 1);
  const off = async () => {
    await b.mouse.move(0, 0);
    await b.keyboard.press('Escape');
  };

  // The right edge of a line's last character is that character, never the line break
  // after it, which starts the next round's passage.
  const bang = await charBox('抱抱！', 2);
  await b.mouse.move(bang.right - 1, bang.top + 1);
  await expect.poll(() => tinted()).toBe(MORNING);
  await off();
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);

  // A click past a line's end, to write on there, looks at no round, before or after the
  // mouse leaves; nor does it light the next line's.
  await b.mouse.click(bang.right + 20, (bang.top + bang.bottom) / 2);
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);
  await b.mouse.move(0, 0);
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);
  await off();

  // The character right after a number is hit by its own glyph, not the raised number tucked
  // into the punctuation before it: hovering "散" looks at its round, and a click on the right
  // of "）" at the round it closes.
  const after = await charBox('散步', 0);
  await b.mouse.move((after.left + after.right) / 2, (after.top + after.bottom) / 2);
  await expect.poll(() => tinted()).toBe(MORNING);
  const paren = await charBox('一次）', 2);
  await b.mouse.click(paren.right - 2, (paren.top + paren.bottom) / 2);
  await b.mouse.move(0, 0);
  await expect.poll(() => tinted()).toBe(EVENING);
  await off();
  await expect(theirs(b).locator('.round-current')).toHaveCount(0);

  // A drag that selects text looks at the rounds selected.
  await b.mouse.move(reply.left + 2, middle.y);
  await b.mouse.down();
  await b.mouse.move(reply.right - 2, middle.y, { steps: 5 });
  await b.mouse.up();
  await b.mouse.move(0, 0);
  await expect.poll(() => tinted()).toBe(EVENING);
  expect(asked).toEqual([]);

  // A finger (Chromium drives touch through CDP): dragging sideways from the reply steps
  // through the rounds from its own, right to later, showing where it stands; lifting it
  // ends all of it. A drag that starts downwards is a scroll and looks at nothing.
  if (browserName === 'chromium') {
    const phone = await signedIn(browser, `rn${browserName}${run}b`, true);
    await phone.goto(`/days/${date}`);
    await expect.poll(() => numbers(theirs(phone))).toEqual(['1', '2', '1', '1', '2']);
    const box = (await theirs(phone)
      .locator('.diary-editor [class*="author-slot"]', { hasText: '抱抱！' })
      .boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await phone.context().newCDPSession(phone);
    const finger = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      ...points: { x: number; y: number }[]
    ) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const label = theirs(phone).locator('.round-step-label-shown');
    // Chromium sends no move within its 15 px touch slop, so the first one goes 20 px.
    await finger('touchStart', { x, y });
    await finger('touchMove', { x: x + 20, y });
    await expect.poll(() => tintedIn(phone)).toBe(MORNING);
    await expect(label).toHaveText('第 1 轮 / 共 2');
    await finger('touchMove', { x: x + 70, y: y + 3 });
    await expect.poll(() => tintedIn(phone)).toBe(EVENING);
    await expect(label).toHaveText('第 2 轮 / 共 2');
    await shot(phone, 'rounds-touch-drag');
    await finger('touchEnd');
    await expect.poll(() => tintedIn(phone)).toBe('');
    await expect(theirs(phone).locator('.round-mark-shown')).toHaveCount(0);
    await expect(label).toHaveCount(0);

    await finger('touchStart', { x, y });
    await finger('touchMove', { x: x + 2, y: y + 30 });
    await finger('touchMove', { x: x + 70, y: y + 30 });
    await finger('touchEnd');
    expect(await tintedIn(phone)).toBe('');
  }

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
  await expect(feed.locator('.round-mark-shown')).toHaveCount(3);
  await expect(feed.locator('.round-current', { hasText: '抱抱！' })).toHaveCount(1);
  expect(await scrolledNumbers(feed, '.day-feed-scroll')).toEqual({
    scrolled: 120,
    moved: [0, 0, 0],
  });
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
  // The editor copies its own selection, which follows the page's on `selectionchange`;
  // once it has, the selection looks at every round and all five numbers show.
  await expect(mine(a).locator('.round-mark-shown')).toHaveCount(5);
  await a.keyboard.press('ControlOrMeta+c');
  // As Markdown, the paragraph's line break a hard break (markdown-formatting D1).
  await expect(a.locator('body')).toHaveAttribute(
    'data-copied',
    '早上去公园（又去了一次）散步，风很大。抱抱！  \n晚上又补了一段。',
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
