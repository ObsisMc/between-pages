import { describe, expect, it } from 'vitest';
import {
  ROUND_GAP,
  groupRounds,
  keyRuns,
  numberRounds,
  roundFocus,
  roundMarks,
  roundRole,
  type RoundRun,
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

describe('roundFocus and roundRole', () => {
  const roles = (focus: ReturnType<typeof roundFocus>) =>
    [1, 2, 3, 4, 5, 6].map((round) => roundRole(round, focus));

  it('[adr:text-round-numbers#9] shows the round looked at and the one just before and after it', () => {
    expect(roles(roundFocus([3]))).toEqual([null, 'before', 'current', 'after', null, null]);
    // The first and last rounds have no neighbour on one side.
    expect(roles(roundFocus([1]))).toEqual(['current', 'after', null, null, null, null]);
    expect(roles(roundFocus([6]))).toEqual([null, null, null, null, 'before', 'current']);
  });

  it('[adr:text-round-numbers#9] makes every round of a selection current, from the earliest to the latest', () => {
    // A selection over rounds 4, unnumbered small edits and 2 covers 3 between them too.
    expect(roles(roundFocus([4, null, 2, 4]))).toEqual([
      'before',
      'current',
      'current',
      'current',
      'after',
      null,
    ]);
  });

  it('[adr:text-round-numbers#9] shows nothing without a numbered round in view', () => {
    expect(roundFocus([null, null])).toBeNull();
    expect(roles(null)).toEqual([null, null, null, null, null, null]);
    expect(roundRole(null, roundFocus([2]))).toBeNull();
  });
});
