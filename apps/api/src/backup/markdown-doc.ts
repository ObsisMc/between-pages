import { markup } from '@between-pages/markup';
import type { DocBody } from '../google/docs.ts';

// A Markdown text in a readable copy (markdown-formatting D10): its effective formats become
// the Doc's own styles and its effective markers are left out, markers that do not take
// effect stay as written, and every line stays one paragraph. Offsets are UTF-16 code units
// into the text the Doc gets, as Docs indexes count.

export type Rgb = readonly [number, number, number];

/** What one Doc holds while it is built: `renderDay` and the Together Docs fill it. */
export type DocParts = Required<Omit<DocBody, 'text'>> & { text: string };

export const emptyParts = (): DocParts => ({
  text: '',
  headings: [],
  colors: [],
  styles: [],
  indents: [],
  lists: [],
});

/** How far one level of a quote or a task list sits in. */
const INDENT_PT = 18;
/** Where a list item's later lines start, past the bullet, per level. */
const ITEM_TEXT_PT = 36;
/** Quoted text in a lighter shade of its author's color. */
const QUOTE_LIGHTEN = 0.45;

const lighter = (rgb: Rgb): Rgb => rgb.map((c) => c + (1 - c) * QUOTE_LIGHTEN) as unknown as Rgb;

const STYLE = {
  strong: { bold: true },
  emphasis: { italic: true },
  strikethrough: { strikethrough: true },
  code: { code: true },
} as const;

/**
 * Appends `runs` (one text by author, already free of control characters) to `doc` with
 * its Markdown formats (D10): bold, italic, strikethrough as text styles, code in a
 * monospace face on light grey, links as links, headings 1–3 as `HEADING_4`–`HEADING_6`,
 * lists as Docs lists nested by leading tabs, a task as "☐ " or "☑ " before its text, a
 * quote indented in a lighter color, a rule as "———". Each character keeps its author's
 * color by `colorOf`. `around` is plain text in the first run's color, never judged with the
 * Markdown (invariant 3): `before` opens the first line, or is a line of its own when that
 * line is a heading, list item, quote or rule; `after` closes the last line.
 */
export function appendMarkdown(
  doc: DocParts,
  runs: readonly { author: string; text: string }[],
  colorOf: (author: string) => Rgb | null,
  around: { before?: string; after?: string } = {},
) {
  const source = runs.map((run) => run.text).join('');
  // Each character's run: a run's shown text is one color range, as before formats.
  const runOf: number[] = [];
  runs.forEach((run, r) => {
    for (let i = 0; i < run.text.length; i++) runOf.push(r);
  });
  const { lines, inlines, markers } = markup(source);
  const hidden = new Uint8Array(source.length);
  for (const marker of markers) hidden.fill(1, marker.from, marker.to);
  // Where each source index lands in the Doc's text: a hidden character, where the next
  // shown one goes.
  const at = new Array<number>(source.length + 1);
  let quoted = false;
  const shades = new Map<Rgb, Rgb>();
  /** The color range being extended, and its run. */
  let open: { range: DocParts['colors'][number]; run: number } | null = null;
  /** Appends `part` in the color of the run holding source index `of`; none without one. */
  const emit = (part: string, of: number | undefined) => {
    const start = doc.text.length;
    doc.text += part;
    const run = of === undefined ? undefined : runOf[of];
    const rgb = run === undefined ? null : colorOf(runs[run]!.author);
    if (!rgb || !part) return;
    let color = rgb;
    if (quoted) shades.set(rgb, (color = shades.get(rgb) ?? lighter(rgb)));
    if (open && open.run === run && open.range.end === start && open.range.rgb === color)
      open.range.end += part.length;
    else {
      open = { range: { start, end: start + part.length, rgb: color }, run: run! };
      doc.colors.push(open.range);
    }
  };

  const { before = '', after = '' } = around;
  if (before && lines[0]?.block) {
    emit(before, 0);
    emit('\n', 0);
  }
  lines.forEach((line, k) => {
    const block = line.block;
    if (k) {
      at[line.from - 1] = doc.text.length;
      emit('\n', line.from - 1);
    }
    quoted = (block?.quote ?? 0) > 0;
    const start = doc.text.length;
    if (!k && before && !block) emit(before, 0);
    const list = block?.kind === 'bullet' || block?.kind === 'ordered';
    if (list && !block.continued) emit('\t'.repeat(block.level - 1), undefined);
    if (block?.kind === 'task' && !block.continued)
      emit(block.checked ? '☑ ' : '☐ ', block.box?.from ?? line.from);
    for (let i = line.from; i < line.to; i++) {
      at[i] = doc.text.length;
      if (!hidden[i]) emit(source[i]!, i);
    }
    if (block?.kind === 'rule') emit('———', line.from);
    at[line.to] = doc.text.length;
    if (k === lines.length - 1 && after) emit(after, Math.max(line.from, line.to - 1));
    const end = doc.text.length;
    if (!block || end === start) return;
    if (block.kind === 'heading')
      doc.headings.push({ start, end, level: (3 + block.level) as 4 | 5 | 6 });
    let points = block.quote * INDENT_PT;
    if (list && block.continued) points += block.level * ITEM_TEXT_PT;
    if (block.kind === 'task') points += (block.level - 1) * INDENT_PT;
    if (list && !block.continued) {
      const ordered = block.kind === 'ordered';
      const last = doc.lists.at(-1);
      // A list goes on through the next item of its kind on the next line.
      if (last && last.ordered === ordered && last.end + 1 === start) last.end = end;
      else doc.lists.push({ start, end, ordered });
    } else if (points) doc.indents.push({ start, end, points });
  });

  for (const inline of inlines) {
    const start = at[inline.from]!;
    const end = at[inline.to]!;
    if (start >= end) continue;
    if (inline.kind === 'link' || inline.kind === 'autolink') {
      if (inline.href) doc.styles.push({ start, end, link: inline.href });
    } else if (inline.kind !== 'escape') doc.styles.push({ start, end, ...STYLE[inline.kind] });
  }
}
