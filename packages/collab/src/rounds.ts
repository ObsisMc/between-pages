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
 * The rounds being looked at (D5): one round under the pointer, a tap, a drag or the wheel,
 * or every round from the earliest to the latest of a selection.
 */
export type RoundFocus = { first: number; last: number };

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
 * Whether a displayed round is looked at under a focus: its passages are tinted and show
 * their numbers; every other round, and every round with no focus, shows nothing (D5).
 */
export function inRoundFocus(round: number | null, focus: RoundFocus | null): boolean {
  return round !== null && focus !== null && round >= focus.first && round <= focus.last;
}

/**
 * The round a drag starting on a character looks at first (D5): the character's own, else
 * that of the nearest numbered character before it, else after it. `rounds` are displayed
 * rounds in text order, `index` the character's place among them.
 */
export function nearestRound(rounds: readonly (number | null)[], index: number): number | null {
  for (let i = Math.min(index, rounds.length - 1); i >= 0; i--)
    if (rounds[i] !== null) return rounds[i]!;
  for (let i = index + 1; i < rounds.length; i++) if (rounds[i] !== null) return rounds[i]!;
  return null;
}

/** A vertical extent, as `getBoundingClientRect` gives it. */
export type Extent = { top: number; bottom: number };

/**
 * Which passage of a stepped-to round to scroll to (D5 位置提示): none while any of them
 * shows in `view`, else the one closest to it; null for none.
 */
export function passageToReveal(passages: readonly Extent[], view: Extent): number | null {
  let best: { index: number; distance: number } | null = null;
  for (const [index, { top, bottom }] of passages.entries()) {
    if (bottom > view.top && top < view.bottom) return null;
    const distance = top >= view.bottom ? top - view.bottom : view.top - bottom;
    if (!best || distance < best.distance) best = { index, distance };
  }
  return best?.index ?? null;
}

/** A pointer or finger position in CSS pixels, and its event's time in milliseconds. */
export type StepPoint = { x: number; y: number; time: number };

/** A wheel event as `WheelEvent` gives it, its time in milliseconds. */
export type StepWheel = {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages. */
  deltaMode: number;
  ctrlKey: boolean;
  time: number;
};

/**
 * How far a finger or the mouse moves, in CSS pixels, before it counts as moved: a touch
 * moved this far sideways is a drag (D5), a mouse moved this far from where it rests lets
 * the wheel scroll again (rest-then-wheel-rounds D1).
 */
export const ROUND_MOVE = 8;
/**
 * The mouse resting this long on a numbered character makes the wheel step rounds
 * (rest-then-wheel-rounds D1): long enough that scrolling while reading goes on, short
 * enough to wait for on purpose.
 */
export const ROUND_REST_MS = 500;
/** A finger held still this long is the system's long press, which a drag leaves alone. */
export const ROUND_HOLD_MS = 500;
/** A touch starting this close to the screen's left edge is the browser's back gesture. */
export const ROUND_EDGE = 20;
/** The drag distance per round is the text's width over the rounds, within these bounds. */
const DRAG_STEP_MIN = 24;
const DRAG_STEP_MAX = 44;
/**
 * Wheel events closer together than this, one way, are one run: a trackpad swipe with its
 * inertia, or a mouse wheel's notches. Browsers do not mark inertia (WebKit bug 150020).
 */
const WHEEL_PAUSE_MS = 150;
/** A pixel delta at least this large is a mouse wheel's notch, not a trackpad's slide. */
const WHEEL_NOTCH = 40;

/**
 * The gestures that step through the rounds (text-round-numbers D5, rest-then-wheel-rounds
 * D1), as decisions over positions and times: the caller listens to the events, finds the
 * rounds under them, runs the rest timer and draws what it is told. One per text.
 */
export type RoundSteps = {
  /**
   * The mouse is at `point` over the text. Moving past `ROUND_MOVE` from where it rested
   * starts a new rest there and ends a hold: true when this ended one.
   */
  pointed(point: StepPoint): boolean;
  /** The mouse left the text, or Escape: true when this ended a hold. */
  left(): boolean;
  /**
   * The caller's timer, `ROUND_REST_MS` after the mouse last moved or the page scrolled,
   * with the time now, the round under the mouse and how many there are: the round the
   * hold starts at once the mouse has rested that long on a numbered character of a text
   * of two rounds or more, else null.
   */
  rest(time: number, round: number | null, count: number): number | null;
  /** The round the wheel holds now; null while it scrolls. */
  held(): number | null;
  /**
   * A wheel event over the text, with how many rounds there are. Without a hold it scrolls
   * (null) and starts the rest again, since the text moved under the mouse. With one it
   * gives the round to look at, the same one between the notches of one run and at the
   * first or last round, and the event is cancelled: one notch, or one run of small pixel
   * deltas, is one round; down is later. Pinch zoom (`ctrlKey`) and sideways swipes are left
   * to the browser.
   */
  wheel(event: StepWheel, count: number): number | null;
  /**
   * A finger touched a character whose round, or nearest one (`nearestRound`), is `round`,
   * of `count` rounds on text `width` pixels wide; null when it touched no text.
   */
  touchStart(point: StepPoint, round: number | null, count: number, width: number): void;
  /**
   * The finger moved: the round dragged to once it went `ROUND_MOVE` sideways (more than
   * down or up) within `ROUND_HOLD_MS`, and the event is cancelled; null while undecided or
   * when it is not a drag (scrolling, the long press, the back gesture), left alone.
   */
  touchMove(point: StepPoint): number | null;
  /** The touch ended, the system took it over, or a selection appeared: true if a drag ended. */
  touchEnd(): boolean;
};

export function createRoundSteps(): RoundSteps {
  /** Where the mouse rests and since when; null off the text. */
  let rested: StepPoint | null = null;
  let held: number | null = null;
  let run = { time: -Infinity, sign: 0, notches: false };
  type Touch = { start: StepPoint; round: number; count: number; step: number };
  let touch: (Touch & { dragging: boolean }) | null = null;
  const clamp = (round: number, count: number) => Math.min(count, Math.max(1, round));
  const release = () => {
    const ended = held !== null;
    held = null;
    return ended;
  };

  /** −1, 0 or 1: how many rounds an event steps, by the run it belongs to. */
  function steps({ deltaY, deltaMode, time }: StepWheel): number {
    const sign = Math.sign(deltaY);
    const fresh = time - run.time > WHEEL_PAUSE_MS || sign !== run.sign;
    // Lines or pages: a mouse wheel's notch each (Firefox).
    const notch = deltaMode !== 0 || Math.abs(deltaY) >= WHEEL_NOTCH;
    run = { time, sign, notches: fresh ? notch : run.notches };
    return fresh || (run.notches && notch) ? sign : 0;
  }

  return {
    pointed(point) {
      if (rested && Math.hypot(point.x - rested.x, point.y - rested.y) <= ROUND_MOVE) return false;
      rested = point;
      return release();
    },
    left() {
      rested = null;
      return release();
    },
    rest(time, round, count) {
      if (held !== null || !rested || time - rested.time < ROUND_REST_MS) return null;
      if (round === null || count < 2) return null;
      held = round;
      run = { time: -Infinity, sign: 0, notches: false };
      return held;
    },
    held: () => held,
    wheel(event, count) {
      if (held === null) {
        if (rested) rested = { ...rested, time: event.time };
        return null;
      }
      if (count < 2 || event.ctrlKey) return null;
      if (event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null;
      held = clamp(held + steps(event), count);
      return held;
    },
    touchStart(start, round, count, width) {
      touch =
        round !== null && count > 1 && start.x >= ROUND_EDGE
          ? {
              start,
              round,
              count,
              step: Math.min(DRAG_STEP_MAX, Math.max(DRAG_STEP_MIN, width / count)),
              dragging: false,
            }
          : null;
    },
    touchMove({ x, y, time }) {
      if (!touch) return null;
      const dx = x - touch.start.x;
      const dy = y - touch.start.y;
      if (!touch.dragging) {
        const sideways = Math.abs(dx) >= ROUND_MOVE && Math.abs(dx) > Math.abs(dy);
        if (time - touch.start.time > ROUND_HOLD_MS || (!sideways && Math.abs(dy) >= ROUND_MOVE))
          touch = null;
        if (!touch || !sideways) return null;
        touch.dragging = true;
      }
      // Leftwards is later, so the newest round is where the finger goes on reading.
      return clamp(touch.round + Math.trunc(-dx / touch.step), touch.count);
    },
    touchEnd() {
      const dragging = touch?.dragging ?? false;
      touch = null;
      return dragging;
    },
  };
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
