import { Fragment, useMemo, useState, type Ref } from 'react';
import { keyRuns, numberRounds, tucksRoundNumber, type KeyedRange } from '@between-pages/collab';
import type { TextRun } from './decode.ts';
import { MarginBars } from './margin-bars.tsx';
import './day-text.css';

/** A passage by text index, `[from, to)`, sorted and disjoint. */
export type Passage = { from: number; to: number };

type Mark = 'unread' | 'kept';
type Marked = Passage & { mark: Mark };
type Segment = { run: TextRun; from: number; to: number; mark: Mark | null };

const MARK_CLASS: Record<Mark, string> = { unread: 'day-text-unread', kept: 'day-text-kept' };

/**
 * Where each passage's writing-round number goes (text-round-numbers D3): the text index it
 * follows → the number, by the same `numberRounds` as the editor and the server.
 */
export function roundNumbers(
  runs: readonly TextRun[],
  rounds: readonly KeyedRange[],
): Map<number, number> {
  const pieces = keyRuns(runs, rounds);
  const numbered = numberRounds(pieces);
  const out = new Map<number, number>();
  let index = 0;
  pieces.forEach((piece, i) => {
    const { round, mark } = numbered[i]!;
    if (round !== null && mark !== null) out.set(index + mark, round);
    index += piece.text.length;
  });
  return out;
}

/**
 * The runs cut where marked passages start and end, so each piece is wholly one kind, and
 * at each round number, so one piece ends where a number goes.
 */
function segmentsOf(
  runs: readonly TextRun[],
  marked: readonly Marked[],
  cuts: readonly number[],
): Segment[] {
  const segments: Segment[] = [];
  let next = 0;
  let cut = 0;
  for (const run of runs) {
    const end = run.index + run.text.length;
    for (let from = run.index; from < end;) {
      while (next < marked.length && marked[next]!.to <= from) next++;
      while (cut < cuts.length && cuts[cut]! <= from) cut++;
      const passage = marked[next];
      const inside = !!passage && passage.from <= from;
      const to = Math.min(
        inside ? Math.min(end, passage.to) : Math.min(end, passage?.from ?? end),
        cuts[cut] ?? end,
      );
      segments.push({ run, from, to, mark: inside ? passage.mark : null });
      from = to;
    }
  }
  return segments;
}

/** Both kinds of passage in text order; a character unread is never also kept. */
const markedOf = (unread: readonly Passage[], kept: readonly Passage[]): Marked[] =>
  [
    ...unread.map((p) => ({ ...p, mark: 'unread' as const })),
    ...kept.map((p) => ({ ...p, mark: 'kept' as const })),
  ].sort((a, b) => a.from - b.from);

/**
 * One diary's text, read-only, each author's characters in their color (EDIT-13) and the
 * reader's unread passages marked (unread-and-day-page D2, the in-diary rule), and the
 * passages read during this visit marked light (`kept`, read-marks-until-leaving D1). Both
 * are `<mark>` pieces, so a piece read while it is shown stays the same element and keeps
 * what was set on it, such as a jump's flash. Every piece carries its clientID and first
 * clock; the other person's also `data-other`, which is what `visibleOthers` measures for
 * the read tracker. With `rounds`, the server's keys, each passage ends in its writing-round
 * number (text-round-numbers D3, D6): not selectable, named "第 N 轮", fading in when it
 * appears or changes after the first render. No editor, session or socket.
 */
export function DayText({
  runs,
  readerId,
  authorClass,
  unread = [],
  kept = [],
  rounds,
  rootRef,
}: {
  runs: readonly TextRun[];
  readerId: string;
  /** The class that colors an author's text; empty for none. */
  authorClass: (author: string) => string;
  unread?: readonly Passage[];
  /** Read during this visit; disjoint from `unread`. */
  kept?: readonly Passage[];
  /** The server's round keys of the visible text; none shows no numbers. */
  rounds?: readonly KeyedRange[] | undefined;
  rootRef?: Ref<HTMLDivElement>;
}) {
  const numbers = useMemo(
    () => (rounds ? roundNumbers(runs, rounds) : new Map<number, number>()),
    [runs, rounds],
  );
  // The numbers of the first render come with the text; later ones fade in (D6).
  const [initial] = useState(numbers);
  const cuts = [...numbers.keys()].sort((a, b) => a - b);
  return (
    <>
      <MarginBars />
      <div className="day-text" ref={rootRef}>
        {segmentsOf(runs, markedOf(unread, kept), cuts).map(({ run, from, to, mark }) => {
          const Piece = mark ? 'mark' : 'span';
          const number = numbers.get(to);
          return (
            <Fragment key={from}>
              <Piece
                className={[authorClass(run.author), mark ? MARK_CLASS[mark] : '']
                  .filter(Boolean)
                  .join(' ')}
                data-client={run.client}
                data-clock={run.clock + from - run.index}
                data-other={run.author === readerId ? undefined : ''}
              >
                {run.text.slice(from - run.index, to - run.index)}
              </Piece>
              {number !== undefined && (
                <sup
                  key={`${to}:${number}`}
                  className={[
                    'round-mark',
                    initial.get(to) !== number && 'round-mark-enter',
                    tucksRoundNumber(run.text[to - run.index - 1]) && 'round-mark-tucked',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  role="img"
                  aria-label={`第 ${number} 轮`}
                >
                  {number}
                </sup>
              )}
            </Fragment>
          );
        })}
      </div>
    </>
  );
}
