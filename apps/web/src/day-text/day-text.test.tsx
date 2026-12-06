import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ROUND_REST_MS } from '@between-pages/collab';
import { stateOf } from '../../test/day-text.ts';
import { DayText, decodeText, roundLayout, visibleOthers } from './index.ts';

const ME = 'me';
const THEM = 'them';
const authorClass = (author: string) => (author === ME ? 'author-slot-1' : 'author-slot-2');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Boxes by text: a piece is drawn where its first character says, 20px a line. */
function layOut(lines: Record<string, number>) {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const line = lines[this.textContent ?? ''];
    return line === undefined
      ? new DOMRect(0, 0, 0, 0)
      : new DOMRect(0, line * 20, 300, (this.textContent ?? '').length * 20);
  });
}

describe('decodeText', () => {
  it('gives the server’s text as author runs with their text index', () => {
    const runs = decodeText(
      stateOf([
        [1, ME, '早上好'],
        [2, THEM, '晚安'],
        [1, ME, '!'],
      ]),
    );
    expect(runs).toEqual([
      { author: ME, client: 1, clock: 0, text: '早上好', index: 0 },
      { author: THEM, client: 2, clock: 0, text: '晚安', index: 3 },
      { author: ME, client: 1, clock: 3, text: '!', index: 5 },
    ]);
  });
});

describe('DayText', () => {
  it('colors each author and marks unread passages, cutting runs where they start and end', () => {
    const runs = decodeText(
      stateOf([
        [1, ME, '我的'],
        [2, THEM, '你的字'],
      ]),
    );
    const { container } = render(
      <DayText runs={runs} readerId={ME} authorClass={authorClass} unread={[{ from: 3, to: 5 }]} />,
    );
    const pieces = [...container.querySelectorAll('[data-client]')].map((el) => ({
      tag: el.tagName,
      text: el.textContent,
      className: el.className,
      clock: el.getAttribute('data-clock'),
      other: el.hasAttribute('data-other'),
    }));
    expect(pieces).toEqual([
      { tag: 'SPAN', text: '我的', className: 'author-slot-1', clock: '0', other: false },
      { tag: 'SPAN', text: '你', className: 'author-slot-2', clock: '0', other: true },
      {
        tag: 'MARK',
        text: '的字',
        className: 'author-slot-2 day-text-unread',
        clock: '1',
        other: true,
      },
    ]);
  });

  it('marks passages read during the visit light, as marks too', () => {
    const runs = decodeText(stateOf([[2, THEM, '一二三四']]));
    const { container } = render(
      <DayText
        runs={runs}
        readerId={ME}
        authorClass={authorClass}
        unread={[{ from: 3, to: 4 }]}
        kept={[{ from: 1, to: 3 }]}
      />,
    );
    expect(
      [...container.querySelectorAll('[data-client]')].map((el) => [el.tagName, el.className]),
    ).toEqual([
      ['SPAN', 'author-slot-2'],
      ['MARK', 'author-slot-2 day-text-kept'],
      ['MARK', 'author-slot-2 day-text-unread'],
    ]);
  });
});

describe('Markdown formats (markdown-formatting D2, D8)', () => {
  const show = (parts: [number, string, string][]) =>
    render(<DayText runs={decodeText(stateOf(parts))} readerId={ME} authorClass={authorClass} />)
      .container;
  const lines = (container: HTMLElement) =>
    [...container.querySelector('.day-text')!.children].map((line) => ({
      className: line.className,
      text: line.textContent,
    }));

  it('[adr:markdown-formatting#5] [adr:markdown-formatting#6] draws one block per line with its format, effective markers not drawn', () => {
    const container = show([
      [1, ME, '# 标题\n- **很想你**\n- [x] 买花\n'],
      [2, THEM, '> 引用\n---\n1. 第一\n\n*未闭合'],
    ]);
    expect(lines(container)).toEqual([
      { className: 'md-line md-heading md-h1', text: '标题\n' },
      { className: 'md-line md-bullet md-item', text: '•很想你\n' },
      { className: 'md-line md-task md-item', text: '买花\n' },
      { className: 'md-line md-quote md-quoted', text: '引用\n' },
      { className: 'md-line md-rule', text: '\n' },
      { className: 'md-line md-ordered md-item', text: '1.第一\n' },
      { className: 'md-line', text: '\n' },
      // Not effective: a plain character, shown.
      { className: 'md-line', text: '*未闭合' },
    ]);
    expect(container.querySelector('.md-strong')!.textContent).toBe('很想你');
    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect([box.checked, box.disabled]).toEqual([true, true]);
    expect(container.querySelector('.md-hr')).not.toBeNull();
    // The markers stay text indexes away: the next piece starts after them.
    expect(container.querySelector('.md-strong')!.getAttribute('data-from')).toBe('9');
  });

  it('[adr:markdown-formatting#4] judges the text whoever wrote which character', () => {
    // They put `**` around my words: my words are bold, their markers hidden.
    const container = show([
      [2, THEM, '**'],
      [1, ME, '很想你'],
      [2, THEM, '**'],
    ]);
    const bold = container.querySelector('.md-strong')!;
    expect([bold.textContent, bold.className]).toEqual(['很想你', 'author-slot-1 md-strong']);
    expect(container.querySelector('.day-text')!.textContent).toBe('很想你');
  });

  it('[adr:markdown-formatting#9] links only http and https, in a new tab without opener, and never renders HTML', () => {
    const container = show([
      [1, ME, '[看海](https://a.example/sea) [坏](javascript:alert(1)) <b>粗</b>'],
    ]);
    const links = [...container.querySelectorAll('a')];
    expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.target, a.rel])).toEqual([
      ['看海', 'https://a.example/sea', '_blank', 'noopener noreferrer'],
    ]);
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('[坏](javascript:alert(1)) <b>粗</b>');
  });

  it('[adr:markdown-formatting#2] copies the selected part as Markdown, with hard breaks inside a paragraph', () => {
    const container = show([[1, ME, '**一段**\n同一段\n\n下一段']]);
    const pieces = [...container.querySelectorAll<HTMLElement>('[data-from]')];
    const at = (text: string) => pieces.find((el) => el.textContent?.startsWith(text))!.firstChild!;
    const range = document.createRange();
    range.setStart(at('一段'), 0);
    range.setEnd(at('下一段'), 2);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    const data = new Map<string, string>();
    const event = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => data.set(type, value) },
    });
    container.querySelector('.day-text')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    // From the bold's text: its hidden markers right at the selection's start come along.
    expect(data.get('text/plain')).toBe('**一段**  \n同一段\n\n下一');
    getSelection()!.removeAllRanges();
  });

  it('[adr:markdown-formatting#7] numbers rounds as if effective markers were spaces: markers alone take no number', () => {
    // Three characters on each side, so as text they would be a round of their own.
    const runs = decodeText(
      stateOf([
        [2, THEM, '***'],
        [1, ME, '早上写的'],
        [2, THEM, '***'],
        [3, ME, '。晚上写的。'],
      ]),
    );
    const { numbers } = roundLayout(runs, [
      { client: 1, clock: 0, length: 4, key: 0 },
      { client: 2, clock: 0, length: 6, key: 1 },
      { client: 3, clock: 0, length: 6, key: 2 },
    ]);
    expect([...numbers.entries()]).toEqual([
      [7, 1],
      [16, 2],
    ]);
  });
});

describe('margin bars', () => {
  /** Each piece's boxes, one per line it runs over: 一 on line 0, 二三 over lines 1 and 2. */
  const LINES: Record<string, number[]> = { 一: [0], 二三: [1, 2], 四: [2], 五: [4] };
  const bars = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('.unread-bar')].map((bar) => [
      bar.style.top,
      bar.style.height,
    ]);

  it('draws one bar beside each line that holds unread text, none for kept text', () => {
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      const lines = LINES[this.textContent ?? ''] ?? [];
      return lines.map((line) => new DOMRect(0, line * 30 + 5, 40, 20)) as unknown as DOMRectList;
    });
    const runs = decodeText(stateOf([[2, THEM, '一二三四五']]));
    const marks = (
      unread: { from: number; to: number }[],
      kept: { from: number; to: number }[],
    ) => (
      <DayText runs={runs} readerId={ME} authorClass={authorClass} unread={unread} kept={kept} />
    );
    const { container, rerender } = render(
      marks(
        [
          { from: 1, to: 3 },
          { from: 3, to: 4 },
        ],
        [{ from: 4, to: 5 }],
      ),
    );
    // 二三 and 四 share line 2: one bar there.
    expect(bars(container)).toEqual([
      ['35px', '20px'],
      ['65px', '20px'],
    ]);
    // Read on: what is left unread moves the bars with it.
    rerender(marks([{ from: 0, to: 1 }], [{ from: 1, to: 5 }]));
    expect(bars(container)).toEqual([['5px', '20px']]);
    expect(container.querySelector('.unread-bars')!.getAttribute('aria-hidden')).toBe('true');
  });
});

describe('visibleOthers', () => {
  it('[adr:book-frontend-workspace#5] names only the other person’s characters inside the clip', () => {
    const runs = decodeText(
      stateOf([
        [2, THEM, '看得见'],
        [1, ME, '我自己'],
        [2, THEM, '在下面'],
      ]),
    );
    const { container } = render(<DayText runs={runs} readerId={ME} authorClass={authorClass} />);
    // The first piece is on screen, the own one too, the last one below the clip.
    layOut({ 看得见: 1, 我自己: 4, 在下面: 40 });
    expect(visibleOthers(container, { top: 0, bottom: 300 })).toEqual([
      { client: 2, clock: 0, length: 3 },
    ]);
    // Nothing is shown where the clip has no height (a hidden page).
    expect(visibleOthers(container, { top: 0, bottom: 0 })).toEqual([]);
  });

  it('counts only the characters of a long piece that are inside the clip', () => {
    const runs = decodeText(stateOf([[2, THEM, '一二三四五六']]));
    const { container } = render(<DayText runs={runs} readerId={ME} authorClass={authorClass} />);
    layOut({ 一二三四五六: 0 });
    // One character a line: lines 2–3 (characters 三, 四) are inside 40–80.
    // jsdom has no text geometry; without it a partly shown piece counts for nothing.
    expect(visibleOthers(container, { top: 40, bottom: 80 })).toEqual([]);
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value(this: Range) {
        return new DOMRect(0, this.startOffset * 20, 20, 20);
      },
    });
    try {
      expect(visibleOthers(container, { top: 40, bottom: 80 })).toEqual([
        { client: 2, clock: 2, length: 2 },
      ]);
    } finally {
      delete (Range.prototype as Partial<Range>).getBoundingClientRect;
    }
  });
});

describe('round numbers', () => {
  const runs = decodeText(
    stateOf([
      [1, ME, '早上写了一段。\n'],
      [2, THEM, '抱抱'],
    ]),
  );
  const numbers = (container: HTMLElement) =>
    [...container.querySelectorAll('.round-mark')].map((el) => [
      el.textContent,
      el.getAttribute('aria-label'),
      el.classList.contains('round-mark-enter'),
    ]);

  it('[adr:text-round-numbers#9] ends each passage in its number with the text, fading only later changes', () => {
    const rounds = [
      { client: 1, clock: 0, length: 8, key: 0 },
      { client: 2, clock: 0, length: 2, key: 4 },
    ];
    const { container, rerender } = render(
      <DayText runs={runs} readerId={ME} authorClass={authorClass} rounds={rounds} />,
    );
    expect(numbers(container)).toEqual([
      ['1', '第 1 轮', false],
      ['2', '第 2 轮', false],
    ]);
    // Before the line break, and the text itself has no number in it.
    expect(container.querySelector('.round-mark')!.previousSibling?.textContent).toBe(
      '早上写了一段。',
    );
    expect(
      [...container.querySelectorAll('[data-client]')].map((el) => el.textContent).join(''),
    ).toBe('早上写了一段。\n抱抱');

    rerender(
      <DayText
        runs={runs}
        readerId={ME}
        authorClass={authorClass}
        rounds={[
          { client: 1, clock: 0, length: 8, key: 5 },
          { client: 2, clock: 0, length: 2, key: 4 },
        ]}
      />,
    );
    expect(numbers(container)).toEqual([
      ['2', '第 2 轮', true],
      ['1', '第 1 轮', true],
    ]);
  });

  /** Three rounds: mine in the morning, theirs at noon, mine in the evening. */
  function threeRounds(props: Partial<Parameters<typeof DayText>[0]> = {}) {
    const three = decodeText(
      stateOf([
        [1, ME, '早上写的。'],
        [2, THEM, '中午回的'],
        [3, ME, '晚上补的。'],
      ]),
    );
    const view = render(
      <DayText
        runs={three}
        readerId={ME}
        authorClass={authorClass}
        rounds={[
          { client: 1, clock: 0, length: 5, key: 0 },
          { client: 2, clock: 0, length: 4, key: 1 },
          { client: 3, clock: 0, length: 5, key: 2 },
        ]}
        {...props}
      />,
    );
    const { container } = view;
    const piece = (text: string) =>
      [...container.querySelectorAll('[data-round]')].find((el) => el.textContent === text)!;
    const looked = () => ({
      current: [...container.querySelectorAll('.round-current')].map((el) => el.textContent),
      shown: [...container.querySelectorAll('.round-mark-shown')].map((el) => el.textContent),
    });
    const label = () => container.querySelector('.round-step-label-shown')?.textContent ?? null;
    return { ...view, piece, looked, label };
  }
  const NOTHING = { current: [], shown: [] };
  const ROUND = {
    1: { current: ['早上写的。'], shown: ['1'] },
    2: { current: ['中午回的'], shown: ['2'] },
    3: { current: ['晚上补的。'], shown: ['3'] },
  };

  it('[adr:text-round-numbers#9] looks at the rounds of the characters selected, not of a piece only touched or a line break', () => {
    const { container } = render(
      <DayText
        runs={decodeText(
          stateOf([
            [1, ME, '早上写的。'],
            [2, THEM, '\n中午回的'],
          ]),
        )}
        readerId={ME}
        authorClass={authorClass}
        rounds={[
          { client: 1, clock: 0, length: 5, key: 0 },
          { client: 2, clock: 0, length: 5, key: 1 },
        ]}
      />,
    );
    const text = (wanted: string) =>
      [...container.querySelectorAll('[data-round]')].find((el) => el.textContent === wanted)!
        .firstChild!;
    const current = () =>
      [...container.querySelectorAll('.round-current')].map((el) => el.textContent);
    const select = (range: Range) => {
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      act(() => void document.dispatchEvent(new Event('selectionchange')));
    };
    // From the very end of the morning's text into the noon reply: only the reply's round.
    const fromEnd = document.createRange();
    fromEnd.setStart(text('早上写的。'), 5);
    fromEnd.setEnd(text('中午回的'), 2);
    select(fromEnd);
    // The reply's line break ends the morning's line (markdown-formatting D2), a piece of its own.
    expect(current()).toEqual(['\n', '中午回的']);
    // The morning's line with the line break after it: only the morning's round.
    const line = document.createRange();
    line.setStart(text('早上写的。'), 0);
    line.setEnd(text('\n'), 1);
    select(line);
    expect(current()).toEqual(['早上写的。']);
    getSelection()!.removeAllRanges();
    act(() => void document.dispatchEvent(new Event('selectionchange')));
  });

  it('[adr:text-round-numbers#9] shows numbers only for the rounds looked at: by mouse, tap or selection', () => {
    const { container, piece, looked } = threeRounds();
    expect(container.querySelectorAll('.round-mark')).toHaveLength(3);
    expect(looked()).toEqual(NOTHING);

    // The mouse over the middle round: that round alone, with its number.
    fireEvent.pointerMove(piece('中午回的'));
    expect(looked()).toEqual(ROUND[2]);
    fireEvent.pointerLeave(container.querySelector('.day-text')!);
    expect(looked()).toEqual(NOTHING);

    // A finger has no hover; a tap stays until a press outside.
    fireEvent.pointerMove(piece('晚上补的。'), { pointerType: 'touch' });
    expect(looked()).toEqual(NOTHING);
    fireEvent.click(piece('早上写的。'), { detail: 1 });
    expect(looked()).toEqual(ROUND[1]);
    fireEvent.pointerDown(document.body);
    expect(looked()).toEqual(NOTHING);

    // A selection from the first round into the second looks at both.
    const range = document.createRange();
    range.setStart(piece('早上写的。').firstChild!, 2);
    range.setEnd(piece('中午回的').firstChild!, 1);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    act(() => void document.dispatchEvent(new Event('selectionchange')));
    expect(looked()).toEqual({ current: ['早上写的。', '中午回的'], shown: ['1', '2'] });
    getSelection()!.removeAllRanges();
    act(() => void document.dispatchEvent(new Event('selectionchange')));
    expect(looked()).toEqual(NOTHING);
  });

  it('[adr:rest-then-wheel-rounds#1] [adr:rest-then-wheel-rounds#2] [adr:rest-then-wheel-rounds#3] steps rounds by the wheel once the mouse rested, else scrolls', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const onRoundStep = vi.fn();
      const onRoundCount = vi.fn();
      const { piece, looked, label } = threeRounds({ onRoundStep, onRoundCount });
      expect(onRoundCount).toHaveBeenLastCalledWith(3);
      const at = { clientX: 100, clientY: 40 };
      const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
      fireEvent.pointerMove(piece('中午回的'), at);
      expect(looked()).toEqual(ROUND[2]);
      // Before it rested the wheel scrolls, and scrolling starts the rest again.
      wait(ROUND_REST_MS - 100);
      expect(fireEvent.wheel(piece('中午回的'), { deltaY: 100, ...at })).toBe(true);
      wait(ROUND_REST_MS - 100);
      expect(label()).toBeNull();
      wait(100);
      expect(label()).toBe('第 2 轮 / 共 3');
      expect(onRoundStep).not.toHaveBeenCalled();

      // Down is later; the page does not scroll, and at the last round nothing changes.
      expect(fireEvent.wheel(piece('中午回的'), { deltaY: 100, ...at })).toBe(false);
      expect(looked()).toEqual(ROUND[3]);
      expect(label()).toBe('第 3 轮 / 共 3');
      expect(fireEvent.wheel(piece('中午回的'), { deltaY: 100, ...at })).toBe(false);
      expect(looked()).toEqual(ROUND[3]);
      expect(onRoundStep).toHaveBeenCalled();
      // The mouse barely moving over another round keeps the held one, before the hover.
      fireEvent.pointerMove(piece('早上写的。'), { clientX: 104, clientY: 44 });
      expect(looked()).toEqual(ROUND[3]);
      fireEvent.wheel(piece('中午回的'), { deltaY: -100, ...at });
      fireEvent.wheel(piece('中午回的'), { deltaY: -100, ...at });
      expect(looked()).toEqual(ROUND[1]);

      // Moved away: the hover shows again, the label goes, the wheel scrolls.
      const away = { clientX: 140, clientY: 40 };
      fireEvent.pointerMove(piece('晚上补的。'), away);
      expect(looked()).toEqual(ROUND[3]);
      expect(label()).toBeNull();
      expect(fireEvent.wheel(piece('晚上补的。'), { deltaY: 100, ...away })).toBe(true);
      // Resting there holds again from its round; Escape ends that until the mouse moves.
      wait(ROUND_REST_MS);
      expect(label()).toBe('第 3 轮 / 共 3');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(label()).toBeNull();
      expect(fireEvent.wheel(piece('晚上补的。'), { deltaY: -100, ...away })).toBe(true);
      wait(ROUND_REST_MS);
      expect(label()).toBeNull();
      fireEvent.pointerLeave(piece('晚上补的。').parentElement!);
      expect(looked()).toEqual(NOTHING);
    } finally {
      vi.useRealTimers();
    }
  });

  it('[adr:rest-then-wheel-rounds#4] never holds the wheel on an unnumbered character', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const { container, label } = threeRounds({});
      const text = container.querySelector<HTMLElement>('.day-text')!;
      fireEvent.pointerMove(text, { clientX: 300, clientY: 90 });
      act(() => void vi.advanceTimersByTime(2 * ROUND_REST_MS));
      expect(label()).toBeNull();
      expect(fireEvent.wheel(text, { deltaY: 100, clientX: 300, clientY: 90 })).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  /** A touch event at `x` on `target`, as a finger on a phone sends it. */
  const touch = (type: string, target: Element, x: number, y = 10) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const point = { clientX: x, clientY: y, target };
    Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point] });
    act(() => void target.dispatchEvent(event));
    return event;
  };

  it('[adr:text-round-numbers#10] [adr:drag-right-for-later#1] drags sideways through the rounds from the one under the finger, until it lifts', () => {
    const { piece, looked, label } = threeRounds();
    const noon = piece('中午回的');
    touch('touchstart', noon, 200);
    expect(touch('touchmove', noon, 203).defaultPrevented).toBe(false);
    // Sideways past 8 px: the round under the finger; each step right is a later one.
    expect(touch('touchmove', noon, 210).defaultPrevented).toBe(true);
    expect(looked()).toEqual(ROUND[2]);
    expect(label()).toBe('第 2 轮 / 共 3');
    touch('touchmove', noon, 230);
    expect(looked()).toEqual(ROUND[3]);
    touch('touchmove', noon, 160);
    expect(looked()).toEqual(ROUND[1]);
    touch('touchend', noon, 160);
    expect(looked()).toEqual(NOTHING);
    expect(label()).toBeNull();

    // Down first is a scroll, left alone.
    touch('touchstart', noon, 200);
    expect(touch('touchmove', noon, 201, 30).defaultPrevented).toBe(false);
    expect(touch('touchmove', noon, 250, 30).defaultPrevented).toBe(false);
    expect(looked()).toEqual(NOTHING);
  });

  it('[adr:text-round-numbers#10] brings a stepped-to round into view only when it is wholly off it', () => {
    layOut({ 早上写的: 0, '早上写的。': 0, 中午回的: 1, '晚上补的。': 200 });
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? '');
    };
    const { piece, looked } = threeRounds();
    const noon = piece('中午回的');
    touch('touchstart', noon, 200);
    touch('touchmove', noon, 210);
    expect(scrolled).toEqual([]);
    touch('touchmove', noon, 170);
    expect(looked()).toEqual(ROUND[1]);
    expect(scrolled).toEqual([]);
    touch('touchmove', noon, 240);
    expect(looked()).toEqual(ROUND[3]);
    expect(scrolled).toEqual(['晚上补的。']);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('moves a number back into the empty half of full-width punctuation only', () => {
    const { container } = render(
      <DayText
        runs={runs}
        readerId={ME}
        authorClass={authorClass}
        rounds={[
          { client: 1, clock: 0, length: 8, key: 0 },
          { client: 2, clock: 0, length: 2, key: 4 },
        ]}
      />,
    );
    // After "。" it moves back; after "抱" it keeps its gap.
    expect(
      [...container.querySelectorAll('.round-mark')].map((el) =>
        el.classList.contains('round-mark-tucked'),
      ),
    ).toEqual([true, false]);
  });

  it('[adr:text-round-numbers#11] shows no numbers without the server’s keys or with one round', () => {
    const { container, rerender } = render(
      <DayText runs={runs} readerId={ME} authorClass={authorClass} />,
    );
    expect(numbers(container)).toEqual([]);
    rerender(
      <DayText
        runs={runs}
        readerId={ME}
        authorClass={authorClass}
        rounds={[
          { client: 1, clock: 0, length: 8, key: 1 },
          { client: 2, clock: 0, length: 2, key: 1 },
        ]}
      />,
    );
    expect(numbers(container)).toEqual([]);
  });
});
