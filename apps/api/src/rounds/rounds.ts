import type * as Y from 'yjs';
import { authorRuns, groupRounds, numberRounds } from '@between-pages/collab';
import { blankMarkers, markup } from '@between-pages/markup';
import type { DiaryQueries, RoundSource } from '../store/store.ts';

// Writing rounds of one diary version (text-round-numbers D2, D4). Which writes count is
// the same whoever looks, owner or partner, so both get the same keys for the same version
// (invariant 1): the operations of the characters visible in it, and every operation
// committed in a share up to it, even when its characters are gone since. A character
// written while nothing was shared and no longer visible never counts (invariant 2).
// Keys are integers only; no time leaves this module (invariant 12).

/** A visible character run and its round key, as the contracts' `RoundRange`. */
export type RoundRange = { client: number; clock: number; length: number; key: number };

/** Visible text of one version in document order, as `authorRuns` yields it. */
export type VisibleRun = { author: string; client: number; clock: number; text: string };

/** The keys of one version: every visible run split by key, and each counted operation's key. */
export type VersionRounds = { ranges: RoundRange[]; keys: Map<string, number> };

/** A commit's change to the rounds its readers hold (D4). */
export type RoundUpdate = {
  /** The key of the characters this commit wrote; absent when it wrote none that count. */
  roundKey?: number;
  /** Every visible character's key, when the commit changed any key already held. */
  rounds?: RoundRange[];
};

export const visibleRuns = (doc: Y.Doc, bindings: ReadonlyMap<number, string>): VisibleRun[] =>
  authorRuns(doc, bindings);

/** Stored ranges by clientID, sorted by clock, for lookups by character. */
function byClient(sources: readonly RoundSource[]) {
  const out = new Map<number, RoundSource[]>();
  for (const source of sources) {
    const list = out.get(source.clientId);
    if (list) list.push(source);
    else out.set(source.clientId, [source]);
  }
  for (const list of out.values()) list.sort((a, b) => a.from - b.from);
  return out;
}

/** The parts of a visible run, each with the stored range that holds it; parts without one are left out. */
function* pieces(run: VisibleRun, ranges: readonly RoundSource[] | undefined) {
  if (!ranges) return;
  const end = run.clock + run.text.length;
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ranges[mid]!.to <= run.clock) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < ranges.length && ranges[i]!.from < end; i++) {
    const range = ranges[i]!;
    const from = Math.max(range.from, run.clock);
    const to = Math.min(range.to, end);
    if (from < to) yield { from, to, source: range };
  }
}

/**
 * The round keys of the version `version` whose visible text is `visible` (D2, D4): every
 * visible character with a stored range gets its operation's key; characters without one
 * are left out, and readers treat them as small edits.
 */
export function roundsAt(
  visible: readonly VisibleRun[],
  version: number,
  sources: readonly RoundSource[],
): VersionRounds {
  const index = byClient(sources);
  const counted = new Map<string, number>();
  for (const source of sources)
    if (source.shared && source.version <= version)
      counted.set(source.operation, source.receivedAt);
  const parts = visible.flatMap((run) => [...pieces(run, index.get(run.client))]);
  for (const { source } of parts) counted.set(source.operation, source.receivedAt);
  const operations = [...counted.keys()];
  const grouped = groupRounds(operations.map((op) => counted.get(op)!));
  const keys = new Map(operations.map((op, i) => [op, grouped[i]!]));
  const ranges: RoundRange[] = [];
  for (const { from, to, source } of parts) {
    const key = keys.get(source.operation)!;
    const last = ranges.at(-1);
    if (last?.client === source.clientId && last.key === key && last.clock + last.length === from)
      last.length += to - from;
    else ranges.push({ client: source.clientId, clock: from, length: to - from, key });
  }
  return { ranges, keys };
}

/**
 * What a commit at `version` changes for readers who hold the keys of the version before
 * (D4): the key of what it wrote, and the full list when any operation still visible
 * after it got a different key than before. Nothing is predicted from the kind of edit.
 */
export function roundUpdate(
  before: readonly VisibleRun[],
  after: readonly VisibleRun[],
  version: number,
  sources: readonly RoundSource[],
): RoundUpdate {
  const old = roundsAt(before, version - 1, sources);
  const now = roundsAt(after, version, sources);
  const written = sources.find((s) => s.version === version && now.keys.has(s.operation));
  const changed = [...now.keys].some(
    ([operation, key]) => old.keys.has(operation) && old.keys.get(operation) !== key,
  );
  return {
    ...(written ? { roundKey: now.keys.get(written.operation)! } : {}),
    ...(changed ? { rounds: now.ranges } : {}),
  };
}

/**
 * The keys of the diary's state at `version` (`doc`, or how to build it), read in the
 * caller's snapshot; `undefined` when they cannot be worked out, such as for a state that
 * fails its check. Numbers are only shown, so their failure never fails the read they ride
 * on (text-round-numbers 失败与恢复).
 */
export async function readRounds(
  queries: DiaryQueries,
  diaryId: string,
  doc: Y.Doc | (() => Promise<Y.Doc>),
  version: number,
  bindings?: ReadonlyMap<number, string>,
): Promise<RoundRange[] | undefined> {
  try {
    const state = typeof doc === 'function' ? await doc() : doc;
    const visible = visibleRuns(state, bindings ?? (await queries.bindings(diaryId)));
    return roundsAt(visible, version, await queries.roundSources(diaryId)).ranges;
  } catch {
    return undefined;
  }
}

/** `visibleRuns`, or null when the text cannot be read for rounds (an unbound clientID). */
export function tryVisibleRuns(
  doc: Y.Doc,
  bindings: ReadonlyMap<number, string>,
): VisibleRun[] | null {
  try {
    return visibleRuns(doc, bindings);
  } catch {
    return null;
  }
}

/**
 * One version as author runs split by round, each with its displayed number or `null`
 * (D4 history): numbered by the same `numberRounds` the web app runs on live text, with the
 * effective Markdown markers blanked first (markdown-formatting D9).
 */
export function numberedRuns(
  visible: readonly VisibleRun[],
  version: number,
  sources: readonly RoundSource[],
): { author: string; text: string; round: number | null }[] {
  const index = byClient(sources);
  const { keys } = roundsAt(visible, version, sources);
  const keyed: { author: string; text: string; key: number | null }[] = [];
  for (const run of visible) {
    let at = run.clock;
    const push = (to: number, key: number | null) => {
      if (to > at)
        keyed.push({
          author: run.author,
          key,
          text: run.text.slice(at - run.clock, to - run.clock),
        });
      at = to;
    };
    for (const { from, to, source } of pieces(run, index.get(run.client))) {
      push(from, null);
      push(to, keys.get(source.operation)!);
    }
    push(run.clock + run.text.length, null);
  }
  // Effective markers are no text, so a passage of markers alone takes no number
  // (markdown-formatting D9); spaces keep every index.
  const text = keyed.map((piece) => piece.text).join('');
  const blank = blankMarkers(text, markup(text).markers);
  let offset = 0;
  const numbered = numberRounds(
    keyed.map((piece) => {
      const start = offset;
      offset += piece.text.length;
      return { ...piece, text: blank.slice(start, offset) };
    }),
  );
  const runs: { author: string; text: string; round: number | null }[] = [];
  keyed.forEach(({ author, text }, i) => {
    const { round } = numbered[i]!;
    const last = runs.at(-1);
    if (last?.author === author && last.round === round) last.text += text;
    else runs.push({ author, text, round });
  });
  return runs;
}
