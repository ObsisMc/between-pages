import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { roundMarks, tucksRoundNumber } from '@between-pages/collab';
import type { ResponseOf } from '@between-pages/contracts';
import { ApiError, callApi } from '../api/client.ts';
import {
  copyAsMarkdown,
  formatCuts,
  formatsOf,
  LineMarker,
  lineLook,
  RoundStepLabel,
  roundClass,
  shownLines,
  useRoundFocus,
} from '../day-text/index.ts';
import { Button } from '../ui/index.ts';
import { fullLabel } from './format.ts';

type Version = ResponseOf<'historyVersion'>;

/**
 * One committed version, read-only, as the server renders it (kernel D6), in its Markdown
 * formats as the feed shows text (markdown-formatting D8). The text is
 * fetched here and held only while it is shown: diary text stays out of the query cache
 * (ADR-0006 §8). There is no way to restore it; copying and pasting it back is new input.
 * Each passage ends in the writing-round number the server gave its runs (text-round-numbers
 * D4, D6), placed by the same `roundMarks` as the live text, not selectable, hidden until
 * its round is looked at as in the feed (`useRoundFocus`, D5), with the feed's drag, wheel
 * and label.
 */
export function HistoryPreview({
  diaryId,
  publicId,
  userId,
  currentChanged,
  onClose,
}: {
  diaryId: string;
  publicId: string;
  userId: string;
  /** New text reached the current diary since the preview opened. */
  currentChanged: boolean;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<{ publicId: string; version?: Version; failed?: string }>();

  useEffect(() => {
    let current = true;
    callApi('historyVersion', { params: { diaryId, publicId } }).then(
      (version) => current && setLoaded({ publicId, version }),
      (error: unknown) =>
        current &&
        setLoaded({
          publicId,
          failed:
            error instanceof ApiError && error.code === 'VERSION_UNREADABLE'
              ? '这个版本暂时无法读取'
              : '读取失败，请稍后再试',
        }),
    );
    return () => {
      current = false;
    };
  }, [diaryId, publicId]);

  const text = useRef<HTMLDivElement | null>(null);
  const { focus, label, handlers } = useRoundFocus(text);

  const shown = loaded?.publicId === publicId ? loaded : undefined;
  return (
    <section className="mt-3" aria-label="历史版本预览">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-accent px-4 py-2">
        <p className="text-sm text-ink-soft">
          历史版本{shown?.version ? ` · ${fullLabel(shown.version.committedAt)}` : ''}，只读
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          返回当前正文
        </Button>
      </header>
      {currentChanged && (
        <p className="mt-3 rounded-xl bg-notice px-4 py-3 text-sm" role="status">
          当前正文有更新
        </p>
      )}
      {!shown && <p className="mt-3 text-sm text-ink-soft">正在读取…</p>}
      {shown?.failed && (
        <p className="mt-3 rounded-xl bg-notice px-4 py-3 text-sm" role="alert">
          {shown.failed}
        </p>
      )}
      <RoundStepLabel label={label} />
      {/* Rendered before the version comes, so its gestures listen from the start. */}
      <div
        ref={text}
        hidden={!shown?.version}
        className="history-text py-4 text-[1.0625rem] leading-[1.9] whitespace-pre-wrap text-ink"
        onCopy={
          shown?.version
            ? copyAsMarkdown(textOf(shown.version.runs), formatsOf(shown.version.runs).markers)
            : undefined
        }
        {...handlers}
      >
        {shown?.version && <VersionText runs={shown.version.runs} userId={userId} focus={focus} />}
      </div>
    </section>
  );
}

const textOf = (runs: Version['runs']) => runs.map((run) => run.text).join('');

type Piece = {
  run: Version['runs'][number] & { round: number | null };
  from: number;
  to: number;
  numbered: boolean;
};

/**
 * The server's runs cut into pieces at the formats' edges and where a passage's number
 * goes (`roundMarks`; a server without rounds gives none), each knowing whether its number
 * follows it.
 */
function piecesOf(runs: Version['runs'], cuts: readonly number[]): Piece[] {
  const rounded = runs.map((run) => ({ ...run, round: run.round ?? null }));
  const marks = roundMarks(rounded);
  const pieces: Piece[] = [];
  let index = 0;
  let cut = 0;
  rounded.forEach((run, i) => {
    const start = index;
    const end = start + run.text.length;
    const mark = marks[i];
    const at = mark === null || mark === undefined ? null : start + mark;
    for (let from = start; from < end;) {
      while (cut < cuts.length && cuts[cut]! <= from) cut++;
      let to = Math.min(cuts[cut] ?? end, end);
      if (at !== null && from < at && at < to) to = at;
      pieces.push({ run, from, to, numbered: to === at });
      from = to;
    }
    index = end;
  });
  return pieces;
}

/** One version's text in lines, each author's color, its round tints and numbers. */
function VersionText({
  runs,
  userId,
  focus,
}: {
  runs: Version['runs'];
  userId: string;
  focus: ReturnType<typeof useRoundFocus>['focus'];
}) {
  const formats = formatsOf(runs);
  const text = useMemo(() => textOf(runs), [runs]);
  const pieces = useMemo(() => piecesOf(runs, formatCuts(formats)), [runs, formats]);
  return shownLines(formats, pieces).map((line, i) => {
    const look = lineLook(line.block);
    return (
      <div key={i} className={look.className} style={look.style}>
        <LineMarker block={line.block} />
        {line.pieces.map(({ piece: { run, from, to, numbered }, hidden, classes, href }) => {
          const shown = (
            <span
              className={[
                run.author === userId ? 'author-self' : 'author-other',
                classes,
                roundClass(run.round, focus),
              ]
                .filter(Boolean)
                .join(' ')}
              data-from={from}
              data-round={run.round ?? undefined}
            >
              {text.slice(from, to)}
            </span>
          );
          return (
            <Fragment key={from}>
              {hidden ? null : href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {shown}
                </a>
              ) : (
                shown
              )}
              {numbered && (
                <sup
                  className={[
                    'round-mark',
                    tucksRoundNumber(text[to - 1]) && 'round-mark-tucked',
                    roundClass(run.round, focus) && 'round-mark-shown',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  role="img"
                  aria-label={`第 ${run.round} 轮`}
                >
                  {run.round}
                </sup>
              )}
            </Fragment>
          );
        })}
      </div>
    );
  });
}
