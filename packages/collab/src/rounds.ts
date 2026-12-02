// Writing rounds (text-round-numbers ADR D1, D3): the server groups the writes a version
// may count into rounds, and the server and the web app number the visible text with the
// same function, so both people see the same numbers on the same version (invariant 1).

/** A pause longer than this between two counted writes starts a new round (D1). */
export const ROUND_GAP = 30 * 60_000;

/** Fragments with fewer code points than this, whitespace left out, may be small edits (D3). */
const SMALL_EDIT = 3;

/**
 * The round key of each write, by index: writes no more than `ROUND_GAP` after the
 * previous one, in time order, share a key; a longer pause starts the next key. Keys start
 * at 0 and grow with time. `times` are the server's receipt times in milliseconds, in any
 * order; who wrote does not matter.
 */
export function groupRounds(times: readonly number[]): number[] {
  const order = times.map((_, i) => i).sort((a, b) => times[a]! - times[b]!);
  const keys = new Array<number>(times.length);
  let key = -1;
  let last = -Infinity;
  for (const i of order) {
    if (times[i]! - last > ROUND_GAP) key++;
    keys[i] = key;
    last = times[i]!;
  }
  return keys;
}

/**
 * Visible text in document order: who wrote it and its round key, `null` when the key is
 * unknown (not yet confirmed, or missing from the server's list). Neighbouring runs may
 * share an author and key; they are joined before anything is measured.
 */
export type RoundRun = { author: string; text: string; key: number | null };

/** A run's displayed round, or `null` when it shows none, and where its superscript goes. */
export type NumberedRun = {
  /** The round's number from 1, or `null`: a small edit, an unknown key, or only one round. */
  round: number | null;
  /** UTF-16 offset in the run's text after which its passage's number goes, or `null`. */
  mark: number | null;
};

const significant = (text: string) => [...text.replace(/\s/gu, '')].length;

/**
 * Numbers the rounds of one diary's visible text (D3). A fragment is consecutive text of
 * one author and one key. It is a small edit, and takes no number, when it is only
 * whitespace, when its key is unknown, or when it has fewer than 3 code points besides
 * whitespace and the fragments next to it are all its own author's (whatever their round;
 * the start and end of the text have no neighbour to check). Rounds with at least one
 * other fragment are numbered 1, 2, 3… in key order; with fewer than two such rounds
 * nothing is numbered. Marks follow `roundMarks`.
 */
export function numberRounds(runs: readonly RoundRun[]): NumberedRun[] {
  type Fragment = { author: string; key: number | null; text: string; runs: number[] };
  const fragments: Fragment[] = [];
  runs.forEach((run, i) => {
    const last = fragments.at(-1);
    if (last && last.author === run.author && last.key === run.key) {
      last.text += run.text;
      last.runs.push(i);
    } else fragments.push({ author: run.author, key: run.key, text: run.text, runs: [i] });
  });
  const small = fragments.map((fragment, i) => {
    const count = significant(fragment.text);
    if (fragment.key === null || count === 0) return true;
    if (count >= SMALL_EDIT) return false;
    const neighbours = [fragments[i - 1], fragments[i + 1]].filter((f) => f !== undefined);
    return neighbours.length > 0 && neighbours.every((f) => f.author === fragment.author);
  });
  const keys = [...new Set(fragments.filter((_, i) => !small[i]).map((f) => f.key!))].sort(
    (a, b) => a - b,
  );
  const numbers = new Map(keys.map((key, i) => [key, i + 1]));
  const rounds = new Array<number | null>(runs.length).fill(null);
  if (keys.length > 1)
    fragments.forEach((fragment, i) => {
      if (small[i]) return;
      for (const run of fragment.runs) rounds[run] = numbers.get(fragment.key!)!;
    });
  const marks = roundMarks(runs.map((run, i) => ({ ...run, round: rounds[i]! })));
  return rounds.map((round, i) => ({ round, mark: marks[i]! }));
}

/**
 * Where each passage's number goes (D3), for runs already numbered by `numberRounds` (on
 * the server for history, in the browser for live text). Runs without a round are left
 * out; the numbered runs left next to each other with one author and one round form one
 * passage, so a small edit inside a passage does not split it. Its number goes after the
 * passage's last non-whitespace character, before a trailing line break. Returns, per run,
 * that UTF-16 offset in its text, or `null` when no number ends in it.
 */
export function roundMarks(
  runs: readonly { author: string; text: string; round: number | null }[],
): (number | null)[] {
  const marks = new Array<number | null>(runs.length).fill(null);
  let passage: { author: string; round: number; run: number; offset: number } | null = null;
  const close = () => {
    if (passage && passage.run >= 0) marks[passage.run] = passage.offset;
    passage = null;
  };
  runs.forEach((run, i) => {
    if (run.round === null) return;
    if (passage?.author !== run.author || passage.round !== run.round) {
      close();
      passage = { author: run.author, round: run.round, run: -1, offset: 0 };
    }
    const end = run.text.trimEnd().length;
    if (end > 0) {
      passage.run = i;
      passage.offset = end;
    }
  });
  close();
  return marks;
}

/**
 * Full-width punctuation drawn in the left half of its square in Chinese fonts: a round
 * number after one of these moves back into the empty right half, so it sits by the text
 * (text-round-numbers D3; Ray 2026-12-02). Quotation marks are left out: their width
 * depends on the font, so moving back could cover them.
 */
const HALF_EMPTY_PUNCTUATION = new Set('。，、；：！？）】」』》〉〕〗］｝');

/** Whether a round number after `char` moves back into its empty right half. */
export function tucksRoundNumber(char: string | undefined): boolean {
  return char !== undefined && HALF_EMPTY_PUNCTUATION.has(char);
}

/**
 * The rounds being looked at (D5): one round under the pointer or a tap, or every round from
 * the earliest to the latest of a selection. All of them show as `current`.
 */
export type RoundFocus = { first: number; last: number };

/** How a round shows under a focus (D5): hidden (null), the focus, or just before or after it. */
export type RoundRole = 'before' | 'current' | 'after';

/** The focus over the displayed rounds of the characters looked at; null when none has one. */
export function roundFocus(rounds: Iterable<number | null>): RoundFocus | null {
  let focus: RoundFocus | null = null;
  for (const round of rounds) {
    if (round === null) continue;
    focus = focus
      ? { first: Math.min(focus.first, round), last: Math.max(focus.last, round) }
      : { first: round, last: round };
  }
  return focus;
}

/**
 * The role of a displayed round under a focus: its passages are tinted by role and show
 * their numbers; every other round, and every round with no focus, shows nothing (D5).
 */
export function roundRole(round: number | null, focus: RoundFocus | null): RoundRole | null {
  if (round === null || !focus) return null;
  if (round >= focus.first && round <= focus.last) return 'current';
  if (round === focus.first - 1) return 'before';
  if (round === focus.last + 1) return 'after';
  return null;
}

/** Characters `[clock, clock + length)` of one clientID and their round key (D4). */
export type KeyedRange = { client: number; clock: number; length: number; key: number };

/** A visible piece of one author, clientID and key, as `numberRounds` takes it. */
export type KeyedPiece = RoundRun & { client: number; clock: number };

/**
 * Visible author runs (as `authorRuns` gives them) split where their characters' keys
 * change, in document order: a character takes the key of the range that holds it, or
 * `unkeyed(author)` when none does (the browser's own unconfirmed text, D4), else `null`.
 */
export function keyRuns(
  runs: readonly { author: string; client: number; clock: number; text: string }[],
  ranges: readonly KeyedRange[],
  unkeyed: (author: string) => number | null = () => null,
): KeyedPiece[] {
  const byClient = new Map<number, KeyedRange[]>();
  for (const range of ranges) {
    const list = byClient.get(range.client);
    if (list) list.push(range);
    else byClient.set(range.client, [range]);
  }
  for (const list of byClient.values()) list.sort((a, b) => a.clock - b.clock);
  const pieces: KeyedPiece[] = [];
  const push = (run: (typeof runs)[number], from: number, to: number, key: number | null) => {
    if (to <= from) return;
    const text = run.text.slice(from - run.clock, to - run.clock);
    const last = pieces.at(-1);
    if (
      last?.client === run.client &&
      last.key === key &&
      last.author === run.author &&
      last.clock + last.text.length === from
    )
      last.text += text;
    else pieces.push({ author: run.author, client: run.client, clock: from, text, key });
  };
  for (const run of runs) {
    const end = run.clock + run.text.length;
    const list = byClient.get(run.client) ?? [];
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]!.clock + list[mid]!.length <= run.clock) low = mid + 1;
      else high = mid;
    }
    let at = run.clock;
    const fallback = unkeyed(run.author);
    for (let i = low; i < list.length && list[i]!.clock < end; i++) {
      const range = list[i]!;
      const from = Math.max(range.clock, at);
      const to = Math.min(range.clock + range.length, end);
      if (to <= from) continue;
      push(run, at, from, fallback);
      push(run, from, to, range.key);
      at = to;
    }
    push(run, at, end, fallback);
  }
  return pieces;
}
