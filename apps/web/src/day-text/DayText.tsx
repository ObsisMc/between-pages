import { Fragment, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { keyRuns, numberRounds, tucksRoundNumber, type KeyedRange } from '@between-pages/collab';
import type { TextRun } from './decode.ts';
import { MarginBars } from './margin-bars.tsx';
import { roundClass, useRoundFocus } from './round-focus.ts';
import { RoundStepLabel } from './RoundStepLabel.tsx';
import './day-text.css';

/** A passage by text index, `[from, to)`, sorted and disjoint. */
export type Passage = { from: number; to: number };

type Mark = 'unread' | 'kept';
type Marked = Passage & { mark: Mark };
type Segment = { run: TextRun; from: number; to: number; mark: Mark | null };

/** Characters `[from, to)` of one displayed writing round. */
type RoundSpan = { from: number; to: number; round: number };

const MARK_CLASS: Record<Mark, string> = { unread: 'day-text-unread', kept: 'day-text-kept' };

/**
 * The writing rounds of a text (text-round-numbers D3), by the same `numberRounds` as the
 * editor and the server: where each passage's number goes (the text index it follows → the
 * number) and the characters of each displayed round, in text order.
 */
export function roundLayout(
  runs: readonly TextRun[],
  rounds: readonly KeyedRange[],
): { numbers: Map<number, number>; spans: RoundSpan[] } {
  const pieces = keyRuns(runs, rounds);
  const numbered = numberRounds(pieces);
  const numbers = new Map<number, number>();
  const spans: RoundSpan[] = [];
  let index = 0;
  pieces.forEach((piece, i) => {
    const { round, mark } = numbered[i]!;
    if (round !== null && mark !== null) numbers.set(index + mark, round);
    if (round !== null) spans.push({ from: index, to: index + piece.text.length, round });
    index += piece.text.length;
  });
  return { numbers, spans };
}

const NO_ROUNDS = { numbers: new Map<number, number>(), spans: [] as RoundSpan[] };

/** The displayed round of the character at a text index, or null. */
const roundAtIndex = (spans: readonly RoundSpan[], index: number): number | null =>
  spans.find((span) => span.from <= index && index < span.to)?.round ?? null;

/**
 * The runs cut where marked passages start and end, so each piece is wholly one kind, and
 * at each round number and round boundary, so one piece ends where a number goes and holds
 * one round.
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
 * number (text-round-numbers D3, D5, D6): hidden until its round is looked at
 * (`useRoundFocus`: a drag, the wheel after a click, a selection, the mouse over it or a
 * tap), when only the rounds looked at are tinted and show their numbers; not selectable,
 * named "第 N 轮", fading in when it changes after the first render. A drag or the wheel
 * shows where it stands above the text (`RoundStepLabel`); `onRoundStep` hears each use,
 * `onRoundCount` how many rounds the text shows. No editor, session or socket.
 */
export function DayText({
  runs,
  readerId,
  authorClass,
  unread = [],
  kept = [],
  rounds,
  rootRef,
  onRoundStep,
  onRoundCount,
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
  rootRef?: RefObject<HTMLDivElement | null>;
  onRoundStep?: (() => void) | undefined;
  onRoundCount?: ((count: number) => void) | undefined;
}) {
  const { numbers, spans } = useMemo(
    () => (rounds ? roundLayout(runs, rounds) : NO_ROUNDS),
    [runs, rounds],
  );
  // The numbers of the first render come with the text; later ones fade in (D6).
  const [initial] = useState(numbers);
  const cuts = [...new Set([...numbers.keys(), ...spans.flatMap((s) => [s.from, s.to])])].sort(
    (a, b) => a - b,
  );
  const own = useRef<HTMLDivElement | null>(null);
  const root = rootRef ?? own;
  const { focus, label, handlers } = useRoundFocus(root, onRoundStep);
  const count = Math.max(0, ...spans.map((span) => span.round));
  useEffect(() => onRoundCount?.(count), [onRoundCount, count]);
  return (
    <>
      <RoundStepLabel label={label} />
      <MarginBars />
      <div className="day-text" ref={root} {...handlers}>
        {segmentsOf(runs, markedOf(unread, kept), cuts).map(({ run, from, to, mark }) => {
          const Piece = mark ? 'mark' : 'span';
          const number = numbers.get(to);
          const round = roundAtIndex(spans, from);
          return (
            <Fragment key={from}>
              <Piece
                className={[
                  authorClass(run.author),
                  mark ? MARK_CLASS[mark] : '',
                  roundClass(round, focus),
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-client={run.client}
                data-clock={run.clock + from - run.index}
                data-other={run.author === readerId ? undefined : ''}
                data-round={round ?? undefined}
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
                    roundClass(number, focus) && 'round-mark-shown',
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
