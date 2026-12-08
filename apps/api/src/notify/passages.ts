import { markup } from '@between-pages/markup';
import type { DiaryPassages, Passage } from '../mail/render.ts';
import type { FreshDiary, VisibleRun } from '../reader/reader.ts';
import type { ClockRange } from '../store/reading.ts';

// What a "有新内容" mail shows of the diaries (email-preview-passages D1–D5): every passage
// of new text, newest diary first, each with up to 30 graphemes of context the recipient can
// already read, within a budget of new text. It decides only what is shown; what counts as
// new stays with `reader`, and every new character is reported whether shown or not.

/** New graphemes one mail shows at most (D4). */
const NEW_LIMIT = 500;
/** Passages one mail shows at most (D4). */
const PASSAGE_LIMIT = 30;
/** Context graphemes on each side of a passage (D2). */
const CONTEXT = 30;
/** Passages closer than this, in one paragraph, are shown as one (D1). */
const JOIN = 2 * CONTEXT;
const CUT = '……';

type Kind = 'new' | 'context' | 'hidden';
/** One grapheme cluster of the visible text and the clock range of its characters. */
type Glyph = { text: string; kind: Kind } & ClockRange;

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const BREAK = /\n/;
const SPACE = /^\s+$/u;

const inside = (ranges: readonly ClockRange[], clientId: number, clock: number) =>
  ranges.some((r) => r.clientId === clientId && r.from <= clock && clock < r.to);

/**
 * A run cut where new or unsettled text starts or ends. New is the list unread not yet
 * reported; the partner's unsettled text is hidden, never context (D2); everything else
 * visible, the recipient's own text included, may be context.
 */
function glyphsOf(run: VisibleRun, diary: FreshDiary): Glyph[] {
  const edges = new Set([run.from, run.to]);
  for (const r of [...diary.fresh, ...diary.unsettled])
    if (r.clientId === run.clientId)
      for (const edge of [r.from, r.to]) if (edge > run.from && edge < run.to) edges.add(edge);
  const points = [...edges].sort((a, b) => a - b);
  return points.slice(1).flatMap((to, i) => {
    const from = points[i]!;
    const kind: Kind = inside(diary.fresh, run.clientId, from)
      ? 'new'
      : !run.mine && inside(diary.unsettled, run.clientId, from)
        ? 'hidden'
        : 'context';
    let clock = from;
    return [...graphemes.segment(run.text.slice(from - run.from, to - run.from))].map(
      ({ segment }) => {
        const glyph = { text: segment, kind, clientId: run.clientId, from: clock };
        clock += segment.length;
        return { ...glyph, to: clock };
      },
    );
  });
}

/**
 * Whether a glyph may extend a passage as context: readable and in the same paragraph. New
 * whitespace at a passage's edge is no text of its own and may stand beside its context.
 */
const readable = (glyph: Glyph | undefined) =>
  glyph !== undefined &&
  !BREAK.test(glyph.text) &&
  (glyph.kind === 'context' || (glyph.kind === 'new' && SPACE.test(glyph.text)));

type Span = { start: number; end: number };

/** Maximal runs of new glyphs, joined across short context gaps in one paragraph (D1). */
function spansOf(glyphs: readonly Glyph[]): Span[] {
  const spans: Span[] = [];
  for (let i = 0; i < glyphs.length; i++) {
    if (glyphs[i]!.kind !== 'new') continue;
    let end = i;
    while (glyphs[end]?.kind === 'new') end++;
    const last = spans.at(-1);
    if (last && i - last.end < JOIN && glyphs.slice(last.end, i).every(readable)) last.end = end;
    else spans.push({ start: i, end });
    i = end - 1;
  }
  return spans;
}

/**
 * The glyphs without the text's effective Markdown markers (markdown-formatting D10,
 * invariant 7): a mail shows the words only, never `**` or `- [ ]`, and the markers are
 * neither new text nor context.
 */
function withoutMarkers(glyphs: Glyph[]): Glyph[] {
  const { markers } = markup(glyphs.map((glyph) => glyph.text).join(''));
  if (!markers.length) return glyphs;
  let index = 0;
  let marker = 0;
  return glyphs.filter((glyph) => {
    const at = index;
    index += glyph.text.length;
    while (marker < markers.length && markers[marker]!.to <= at) marker++;
    return !(markers[marker] && markers[marker]!.from <= at);
  });
}

const fold = (text: string) => text.replace(/[^\S\n]+/g, ' ').replace(/\s*\n\s*/g, '\n');

/** Adjacent pieces of one kind joined, whitespace folded, the passage's ends trimmed. */
function piecesOf(parts: { text: string; fresh: boolean }[]): Passage {
  const out: Passage = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last && last.fresh === part.fresh) last.text += part.text;
    else out.push({ ...part });
  }
  for (const piece of out) piece.text = fold(piece.text);
  if (out[0]) out[0].text = out[0].text.trimStart();
  const end = out.at(-1);
  if (end) end.text = end.text.trimEnd();
  return out.filter((piece) => piece.text !== '');
}

/** Clock ranges of `glyphs`, consecutive characters of one writer instance joined. */
function rangesOf(glyphs: readonly Glyph[]): ClockRange[] {
  const out: ClockRange[] = [];
  for (const { clientId, from, to } of glyphs) {
    const last = out.at(-1);
    if (last && last.clientId === clientId && last.to === from) last.to = to;
    else out.push({ clientId, from, to });
  }
  return out;
}

const counts = (glyph: Glyph) => glyph.kind === 'new' && !SPACE.test(glyph.text);

export type Shown = {
  diaries: DiaryPassages[];
  more: boolean;
  /** Every character the mail shows, by diary, for the check before a retry (D5). */
  ranges: { diaryId: string; ranges: ClockRange[] }[];
};

/**
 * The passages of `diaries` a mail shows (D1–D4). Diaries go newest date first, two of one
 * date in the space's slot order (the owner whose ID sorts first); passages in document order.
 */
export function passagesOf(
  diaries: readonly FreshDiary[],
  viewerId: string,
  partnerId: string,
): Shown {
  const owner = (d: FreshDiary) => (d.ownDiary ? viewerId : partnerId);
  const ordered = diaries.toSorted(
    (a, b) => b.diaryDate.localeCompare(a.diaryDate) || owner(a).localeCompare(owner(b)),
  );
  const out: Shown = { diaries: [], more: false, ranges: [] };
  let left = NEW_LIMIT;
  let passageCount = 0;
  for (const diary of ordered) {
    const glyphs = withoutMarkers(diary.visible.flatMap((run) => glyphsOf(run, diary)));
    const passages: Passage[] = [];
    const shown: Glyph[] = [];
    for (const span of spansOf(glyphs)) {
      const fresh = glyphs.slice(span.start, span.end);
      const worth = fresh.filter(counts).length;
      if (!worth) continue;
      if (!left || passageCount === PASSAGE_LIMIT) {
        out.more = true;
        break;
      }
      // New whitespace at either edge shows nothing; a leading line break is no context.
      let first = span.start;
      while (SPACE.test(glyphs[first]!.text)) first++;
      let last = span.end;
      while (SPACE.test(glyphs[last - 1]!.text)) last--;
      let start = first;
      while (first - start < CONTEXT && readable(glyphs[start - 1])) start--;
      let end = last;
      let cutAfter: boolean;
      if (worth > left) {
        // Cut the new text where the budget runs out; nothing after it is shown.
        let taken = 0;
        end = first;
        while (taken < left) if (counts(glyphs[end++]!)) taken++;
        cutAfter = true;
        out.more = true;
        left = 0;
      } else {
        while (end - last < CONTEXT && readable(glyphs[end])) end++;
        cutAfter = end < glyphs.length && !BREAK.test(glyphs[end]!.text);
        left -= worth;
      }
      const cutBefore = start > 0 && !BREAK.test(glyphs[start - 1]!.text);
      const kept = glyphs.slice(start, end);
      passages.push(
        piecesOf([
          ...(cutBefore ? [{ text: CUT, fresh: false }] : []),
          ...kept.map((g, i) => ({
            text: g.text,
            fresh: g.kind === 'new' && start + i >= first && start + i < last,
          })),
          ...(cutAfter ? [{ text: CUT, fresh: false }] : []),
        ]),
      );
      shown.push(...kept);
      passageCount++;
    }
    if (passages.length) {
      out.diaries.push({
        date: diary.diaryDate,
        whose: diary.ownDiary ? 'mine' : 'partner',
        passages,
      });
      out.ranges.push({ diaryId: diary.diaryId, ranges: rangesOf(shown) });
    }
    if (out.more) break;
  }
  // A diary is named as whose only beside another of its date.
  for (const d of out.diaries)
    if (out.diaries.filter((o) => o.date === d.date).length < 2) d.whose = null;
  return out;
}
