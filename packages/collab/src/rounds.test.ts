import { describe, expect, it } from 'vitest';
import {
  ROUND_EDGE,
  ROUND_GAP,
  ROUND_HOLD_MS,
  ROUND_REST_MS,
  createRoundSteps,
  groupRounds,
  inRoundFocus,
  keyRuns,
  nearestRound,
  numberRounds,
  passageToReveal,
  roundFocus,
  roundMarks,
  type RoundRun,
  type StepWheel,
} from './rounds.ts';

const MIN = 60_000;
const at = (hh: number, mm: number) => (hh * 60 + mm) * MIN;

const run = (author: string, text: string, key: number | null): RoundRun => ({
  author,
  text,
  key,
});
const rounds = (runs: RoundRun[]) => numberRounds(runs).map((r) => r.round);

describe('groupRounds', () => {
  it('[adr:text-round-numbers#4] keeps writing that never pauses over 30 minutes in one round, however long', () => {
    const times = Array.from({ length: 9 }, (_, i) => at(9, 0) + i * 15 * MIN);
    expect(new Set(groupRounds(times))).toEqual(new Set([0]));
  });

  it('[adr:text-round-numbers#4] starts a new round after a pause over 30 minutes, not at exactly 30', () => {
    expect(groupRounds([at(9, 0), at(9, 0) + ROUND_GAP, at(10, 11)])).toEqual([0, 0, 1]);
  });

  it('orders by time whatever the input order, with later rounds keyed higher', () => {
    expect(groupRounds([at(14, 0), at(9, 0), at(9, 10), at(12, 0)])).toEqual([2, 0, 0, 1]);
    expect(groupRounds([])).toEqual([]);
  });
});

describe('numberRounds', () => {
  it('[adr:text-round-numbers#5] numbers rounds 1, 2, 3 in key order and marks the end of each passage', () => {
    const runs = [
      run('a', '早上去了公园。', 4),
      run('b', '抱抱！', 4),
      run('a', '晚上又下雨了。\n', 9),
    ];
    expect(numberRounds(runs)).toEqual([
      { round: 1, mark: 7 },
      { round: 1, mark: 3 },
      { round: 2, mark: 7 },
    ]);
  });

  it('[adr:text-round-numbers#5] shows nothing when only one round is numbered', () => {
    expect(numberRounds([run('a', '今天很好。', 0), run('b', '是啊是啊', 0)])).toEqual([
      { round: null, mark: null },
      { round: null, mark: null },
    ]);
  });

  it('[adr:text-round-numbers#5] renumbers without a gap when a whole round is gone', () => {
    expect(rounds([run('a', '第一次写的', 0), run('a', '第三次写的', 7)])).toEqual([1, 2]);
  });

  it('[adr:text-round-numbers#6] leaves a short fix inside the author’s own text unnumbered and the passage whole', () => {
    const runs = [run('a', '今天去了公', 0), run('a', '园', 3), run('a', '，很开心。', 0)];
    const b = run('b', '我也想去！', 3);
    expect(numberRounds([...runs, b])).toEqual([
      { round: 1, mark: null },
      { round: null, mark: null },
      { round: 1, mark: 5 },
      { round: 2, mark: 5 },
    ]);
  });

  it('[adr:text-round-numbers#6] numbers a short reply between the other author’s text', () => {
    expect(
      rounds([run('a', '今天下雨了', 0), run('b', '抱抱', 2), run('a', '还好带了伞', 0)]),
    ).toEqual([1, 2, 1]);
  });

  it('[adr:text-round-numbers#6] leaves whitespace-only fragments unnumbered, whoever wrote them', () => {
    expect(
      rounds([run('a', '一段很长的话', 0), run('b', ' \n ', 3), run('b', '我的回复', 5)]),
    ).toEqual([1, null, 2]);
  });

  it('[adr:text-round-numbers#6] counts code points, not UTF-16 units: two emoji are a small edit', () => {
    expect(rounds([run('a', '前面的字', 0), run('a', '😀😀', 1), run('a', '后面的字', 2)])).toEqual(
      [1, null, 2],
    );
    expect(
      rounds([run('a', '前面的字', 0), run('a', '😀😀😀', 1), run('a', '后面的字', 2)]),
    ).toEqual([1, 2, 3]);
  });

  it('[adr:text-round-numbers#5] gives a round of only small edits no number', () => {
    expect(
      rounds([run('a', '第一段文字', 0), run('a', '，', 1), run('a', '第二段文字', 2)]),
    ).toEqual([1, null, 2]);
  });

  it('treats a fix at the end of the text as small when its one neighbour is the same author', () => {
    expect(rounds([run('b', '回复回复', 0), run('a', '主人的字', 1), run('a', '。', 2)])).toEqual([
      1,
      2,
      null,
    ]);
    expect(rounds([run('a', '好', 0), run('b', '对方写的话', 1)])).toEqual([1, 2]);
  });

  it('treats characters without a key as small edits that do not split the passage', () => {
    expect(
      numberRounds([
        run('a', '旧的文字', 0),
        run('a', '新打的', null),
        run('a', '旧的', 0),
        run('b', '回复', 1),
      ]),
    ).toEqual([
      { round: 1, mark: null },
      { round: null, mark: null },
      { round: 1, mark: 2 },
      { round: 2, mark: 2 },
    ]);
  });

  it('joins split runs of one author and key before measuring', () => {
    expect(
      rounds([run('a', '很长的一段', 0), run('a', '好', 1), run('a', '的', 1), run('a', '呀', 1)]),
    ).toEqual([1, 2, 2, 2]);
  });
});

describe('roundMarks', () => {
  it('puts the number after the last non-whitespace character, before a line break', () => {
    expect(
      roundMarks([
        { author: 'a', text: '第一段\n', round: 1 },
        { author: 'a', text: '\n', round: 1 },
        { author: 'b', text: '回复\n', round: 2 },
      ]),
    ).toEqual([3, null, 2]);
  });

  it('starts a new passage for the same round of another author', () => {
    expect(
      roundMarks([
        { author: 'a', text: '甲', round: 1 },
        { author: 'b', text: '乙', round: 1 },
        { author: 'a', text: '丙', round: 1 },
      ]),
    ).toEqual([1, 1, 1]);
  });
});

describe('keyRuns', () => {
  const runs = [
    { author: 'a', client: 1, clock: 0, text: '甲乙丙丁' },
    { author: 'b', client: 2, clock: 5, text: '戊己' },
  ];

  it('splits runs where keys change and gives unkeyed text its author’s fallback', () => {
    const ranges = [
      { client: 1, clock: 0, length: 2, key: 0 },
      { client: 2, clock: 5, length: 2, key: 3 },
    ];
    expect(keyRuns(runs, ranges, (author) => (author === 'a' ? 9 : null))).toEqual([
      { author: 'a', client: 1, clock: 0, text: '甲乙', key: 0 },
      { author: 'a', client: 1, clock: 2, text: '丙丁', key: 9 },
      { author: 'b', client: 2, clock: 5, text: '戊己', key: 3 },
    ]);
  });

  it('leaves characters outside every range without a key', () => {
    expect(keyRuns(runs, [{ client: 1, clock: 1, length: 1, key: 2 }]).map((p) => p.key)).toEqual([
      null,
      2,
      null,
      null,
    ]);
  });
});

describe('roundFocus and inRoundFocus', () => {
  const looked = (focus: ReturnType<typeof roundFocus>) =>
    [1, 2, 3, 4, 5].filter((round) => inRoundFocus(round, focus));

  it('[adr:text-round-numbers#9] looks at one round only, never its neighbours', () => {
    expect(looked(roundFocus([3]))).toEqual([3]);
    expect(looked(roundFocus([1]))).toEqual([1]);
  });

  it('[adr:text-round-numbers#9] looks at every round of a selection, from the earliest to the latest', () => {
    // A selection over rounds 4, unnumbered small edits and 2 covers 3 between them too.
    expect(looked(roundFocus([4, null, 2, 4]))).toEqual([2, 3, 4]);
  });

  it('[adr:text-round-numbers#9] looks at nothing without a numbered round', () => {
    expect(roundFocus([null, null])).toBeNull();
    expect(looked(null)).toEqual([]);
    expect(inRoundFocus(null, roundFocus([2]))).toBe(false);
  });
});

describe('nearestRound', () => {
  it('takes the character’s round, else the nearest numbered one before it, else after it', () => {
    const rounds = [null, 2, null, null, 1, null];
    expect(nearestRound(rounds, 1)).toBe(2);
    expect(nearestRound(rounds, 3)).toBe(2);
    expect(nearestRound(rounds, 5)).toBe(1);
    expect(nearestRound(rounds, 0)).toBe(2);
    expect(nearestRound([null, null], 1)).toBeNull();
  });
});

describe('passageToReveal', () => {
  const view = { top: 100, bottom: 500 };

  it('scrolls nowhere while any passage of the round shows, even in part', () => {
    expect(
      passageToReveal(
        [
          { top: 600, bottom: 640 },
          { top: 480, bottom: 520 },
        ],
        view,
      ),
    ).toBe(null);
    expect(passageToReveal([], view)).toBeNull();
  });

  it('picks the passage closest to the view when all are off it', () => {
    const passages = [
      { top: 0, bottom: 20 },
      { top: 560, bottom: 600 },
      { top: 900, bottom: 960 },
    ];
    expect(passageToReveal(passages, view)).toBe(1);
    expect(passageToReveal(passages.slice(0, 1), view)).toBe(0);
  });
});

describe('createRoundSteps', () => {
  const wheel = (time: number, deltaY: number, more: Partial<StepWheel> = {}): StepWheel => ({
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    ctrlKey: false,
    time,
    ...more,
  });
  /** The mouse rested on round 2 of four at (100, 100); feeds wheel events. */
  const restedOn = (round = 2) => {
    const steps = createRoundSteps();
    steps.pointed({ x: 100, y: 100, time: -ROUND_REST_MS });
    expect(steps.rest(0, round, 4)).toBe(round);
    const feed = (...events: StepWheel[]) => events.map((event) => steps.wheel(event, 4));
    return { steps, feed };
  };

  it('[adr:rest-then-wheel-rounds#1] [adr:rest-then-wheel-rounds#4] holds the wheel only once the mouse rested half a second on a numbered round', () => {
    const steps = createRoundSteps();
    steps.pointed({ x: 100, y: 100, time: 0 });
    expect(steps.rest(ROUND_REST_MS - 1, 2, 4)).toBeNull();
    expect(steps.wheel(wheel(ROUND_REST_MS - 1, 100), 4)).toBeNull();
    // Scrolling moved the text under the mouse: the rest starts again.
    expect(steps.rest(ROUND_REST_MS + 100, 2, 4)).toBeNull();
    expect(steps.rest(2 * ROUND_REST_MS - 1, 2, 4)).toBe(2);
    expect(steps.held()).toBe(2);
    // Already holding: the timer firing again changes nothing.
    expect(steps.rest(3 * ROUND_REST_MS, 3, 4)).toBeNull();

    // Small jitter keeps the rest; on no round, or a text of one round, nothing holds.
    const other = createRoundSteps();
    other.pointed({ x: 100, y: 100, time: 0 });
    expect(other.pointed({ x: 105, y: 104, time: 300 })).toBe(false);
    expect(other.rest(ROUND_REST_MS, null, 4)).toBeNull();
    expect(other.rest(ROUND_REST_MS, 1, 1)).toBeNull();
    expect(other.held()).toBeNull();
    expect(other.wheel(wheel(ROUND_REST_MS, 100), 4)).toBeNull();
    expect(createRoundSteps().rest(ROUND_REST_MS, 2, 4)).toBeNull();
  });

  it('[adr:rest-then-wheel-rounds#2] steps one round per mouse wheel notch, down to later, and stops at the ends', () => {
    const { feed } = restedOn();
    // Notches of a spun wheel come close together; each one counts.
    expect(feed(wheel(0, 100), wheel(30, 100), wheel(60, 100))).toEqual([3, 4, 4]);
    expect(feed(wheel(500, -100), wheel(800, -100), wheel(1100, -100), wheel(1400, -100))).toEqual([
      3, 2, 1, 1,
    ]);
    // Lines or pages (Firefox): one notch each, however small.
    expect(feed(wheel(2000, 3, { deltaMode: 1 }), wheel(2010, 3, { deltaMode: 1 }))).toEqual([
      2, 3,
    ]);
  });

  it('[adr:rest-then-wheel-rounds#2] steps one round per trackpad swipe, its inertia included', () => {
    const { feed } = restedOn();
    // A swipe that speeds up and its inertia tailing off, 16 ms apart, then a pause.
    const swipe = (from: number, sign: number) =>
      [2, 6, 18, 60, 120, 80, 30, 12, 4, 1].map((delta, i) => wheel(from + i * 16, sign * delta));
    expect(feed(...swipe(0, 1)).filter((r) => r !== 2)).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
    expect(feed(...swipe(1000, 1)).at(-1)).toBe(4);
    // Turning back without a pause is a new swipe.
    expect(feed(wheel(1200, -5), wheel(1216, -9)).at(-1)).toBe(3);
  });

  it('[adr:rest-then-wheel-rounds#3] lets the wheel scroll once the mouse moves away or leaves, and for zoom and sideways swipes', () => {
    const { steps, feed } = restedOn();
    expect(feed(wheel(0, 100, { ctrlKey: true }), wheel(500, 2, { deltaX: 30 }))).toEqual([
      null,
      null,
    ]);
    expect(steps.pointed({ x: 105, y: 104, time: 600 })).toBe(false);
    expect(steps.held()).toBe(2);
    expect(steps.pointed({ x: 109, y: 100, time: 700 })).toBe(true);
    expect(steps.held()).toBeNull();
    expect(feed(wheel(800, 100))).toEqual([null]);
    // That scroll restarted the rest; resting again holds again, from the round there.
    expect(steps.rest(800 + ROUND_REST_MS - 1, 3, 4)).toBeNull();
    expect(steps.rest(800 + ROUND_REST_MS, 3, 4)).toBe(3);
    expect(steps.left()).toBe(true);
    expect(steps.left()).toBe(false);
    expect(steps.rest(5000, 3, 4)).toBeNull();
  });

  /** A finger on round 2 of 4, on text 400 px wide (a step of 44 px), at (200, 300). */
  const touched = (x = 200) => {
    const steps = createRoundSteps();
    steps.touchStart({ x, y: 300, time: 0 }, 2, 4, 400);
    return steps;
  };

  it('[adr:text-round-numbers#10] [adr:drag-right-for-later#1] drags sideways through the rounds, right to later, a step each 24–44 px', () => {
    const steps = touched();
    expect(steps.touchMove({ x: 204, y: 301, time: 50 })).toBeNull();
    expect(steps.touchMove({ x: 210, y: 302, time: 80 })).toBe(2);
    expect(steps.touchMove({ x: 250, y: 330, time: 200 })).toBe(3);
    expect(steps.touchMove({ x: 300, y: 330, time: 300 })).toBe(4);
    expect(steps.touchMove({ x: 400, y: 330, time: 400 })).toBe(4);
    expect(steps.touchMove({ x: 120, y: 330, time: 500 })).toBe(1);
    expect(steps.touchEnd()).toBe(true);
    expect(steps.touchMove({ x: 100, y: 330, time: 600 })).toBeNull();

    // Narrow text with many rounds steps every 24 px.
    const narrow = createRoundSteps();
    narrow.touchStart({ x: 200, y: 0, time: 0 }, 1, 20, 300);
    expect(narrow.touchMove({ x: 248, y: 0, time: 10 })).toBe(3);
  });

  it('[adr:text-round-numbers#10] leaves scrolling, the long press and the back gesture alone', () => {
    // Down first: a scroll, even if it turns sideways later.
    const scroll = touched();
    expect(scroll.touchMove({ x: 198, y: 290, time: 30 })).toBeNull();
    expect(scroll.touchMove({ x: 120, y: 285, time: 60 })).toBeNull();
    expect(scroll.touchEnd()).toBe(false);
    // Held still past the long press: the system's selection or magnifier.
    const held = touched();
    expect(held.touchMove({ x: 150, y: 300, time: ROUND_HOLD_MS + 1 })).toBeNull();
    // From the left edge: the browser's back gesture.
    const edge = touched(ROUND_EDGE - 1);
    expect(edge.touchMove({ x: 100, y: 300, time: 30 })).toBeNull();
    // Off the text, or a text of one round.
    const off = createRoundSteps();
    off.touchStart({ x: 200, y: 300, time: 0 }, null, 4, 400);
    expect(off.touchMove({ x: 100, y: 300, time: 30 })).toBeNull();
    off.touchStart({ x: 200, y: 300, time: 0 }, 1, 1, 400);
    expect(off.touchMove({ x: 100, y: 300, time: 30 })).toBeNull();
  });
});
