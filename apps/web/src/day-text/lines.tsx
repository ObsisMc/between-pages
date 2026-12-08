import type { ClipboardEvent, CSSProperties, ReactNode } from 'react';
import {
  markup,
  portable,
  type Block,
  type Inline,
  type Markup,
  type Range,
} from '@between-pages/markup';

// The reading views' Markdown (markdown-formatting D2, D8): one block per line with the
// line's block format as classes, each piece of text with its inline formats, effective
// markers not drawn. The class names are the ones the editor's decorations use, so
// `styles.css` draws both alike.

/** Text indexes `[from, to)` of one piece of a line. */
type Piece = { from: number; to: number };

/** One piece of a line as shown. */
export type Shown<T extends Piece> = {
  piece: T;
  /** An effective marker: not drawn (D8). */
  hidden: boolean;
  /** The inline format classes, `md-strong` and so on; empty for none. */
  classes: string;
  /** The address of the link it lies in: an http or https URL. */
  href: string | undefined;
};

export type ShownLine<T extends Piece> = { block: Block | null; pieces: Shown<T>[] };

const INLINE_CLASS: Record<Inline['kind'], string> = {
  strong: 'md-strong',
  emphasis: 'md-em',
  strikethrough: 'md-strike',
  code: 'md-code',
  link: 'md-link',
  autolink: 'md-link',
  escape: '',
};

const cache = new WeakMap<object, Markup>();

/**
 * The formats of a text read from `source` (an array of runs, held while they are shown),
 * judged once per array: every reading view of the same text shares one parse (D4).
 */
export function formatsOf(source: readonly { text: string }[]): Markup {
  let formats = cache.get(source);
  if (!formats) {
    formats = markup(source.map((run) => run.text).join(''));
    cache.set(source, formats);
  }
  return formats;
}

/**
 * Where pieces must be cut so each lies in one line and wholly inside or outside every
 * format and marker: after each line's `\n`, and at every format's and marker's edges.
 */
export function formatCuts(formats: Markup): number[] {
  const cuts = new Set<number>();
  for (const line of formats.lines) cuts.add(line.to + 1);
  for (const inline of formats.inlines) cuts.add(inline.from).add(inline.to);
  for (const marker of formats.markers) cuts.add(marker.from).add(marker.to);
  return [...cuts].sort((a, b) => a - b);
}

/**
 * `pieces`, in text order and cut at `formatCuts`, grouped into the text's lines. A line
 * keeps its `\n` in its last piece, so the text reads and wraps as before; each piece knows
 * whether it is a hidden marker and which formats hold it.
 */
export function shownLines<T extends Piece>(formats: Markup, pieces: readonly T[]): ShownLine<T>[] {
  const lines = formats.lines.map((line) => ({ block: line.block, pieces: [] as Shown<T>[] }));
  let line = 0;
  let marker = 0;
  let next = 0;
  let open: Inline[] = [];
  for (const piece of pieces) {
    while (line < formats.lines.length - 1 && piece.from > formats.lines[line]!.to) line++;
    while (marker < formats.markers.length && formats.markers[marker]!.to <= piece.from) marker++;
    while (next < formats.inlines.length && formats.inlines[next]!.from <= piece.from)
      open.push(formats.inlines[next++]!);
    open = open.filter((inline) => inline.to > piece.from);
    const link = open.find((inline) => inline.href !== undefined);
    lines[line]!.pieces.push({
      piece,
      hidden: (formats.markers[marker]?.from ?? Infinity) <= piece.from,
      classes: [...new Set(open.map((inline) => INLINE_CLASS[inline.kind]))]
        .filter(Boolean)
        .join(' '),
      href: link?.href,
    });
  }
  return lines;
}

/**
 * The class and custom properties of a line (D2): `md-line`, and for a block format
 * `md-<kind>`, `md-h<level>` for a heading, `md-quoted` inside a quote, `md-item` on a list
 * item's first line and `md-continued` on its later ones. `--md-quote` is how many quotes
 * hold it, `--md-list` its list nesting.
 */
export function lineLook(block: Block | null): { className: string; style?: CSSProperties } {
  if (!block) return { className: 'md-line' };
  const classes = ['md-line', `md-${block.kind}`];
  const list = block.kind === 'bullet' || block.kind === 'ordered' || block.kind === 'task';
  if (block.kind === 'heading') classes.push(`md-h${block.level}`);
  if (block.quote) classes.push('md-quoted');
  if (list) classes.push(block.continued ? 'md-continued' : 'md-item');
  const style = { '--md-quote': block.quote, '--md-list': list ? block.level : 0 };
  return { className: classes.join(' '), style: style as CSSProperties };
}

const BULLETS = ['•', '◦', '▪'];

/**
 * What stands in for a line's hidden block marker: a list item's bullet or number, a task's
 * box (never pressed in a reading view), a rule's line. Nothing for other lines.
 */
export function LineMarker({ block }: { block: Block | null }): ReactNode {
  if (!block || block.continued) return null;
  switch (block.kind) {
    case 'bullet':
      return (
        <span className="md-marker" aria-hidden="true">
          {BULLETS[(block.level - 1) % BULLETS.length]}
        </span>
      );
    case 'ordered':
      return (
        <span className="md-marker md-number" aria-hidden="true">
          {block.label}
        </span>
      );
    case 'task':
      return (
        <span className="md-marker">
          <input
            type="checkbox"
            className="md-box"
            checked={!!block.checked}
            disabled
            aria-label={block.checked ? '已完成的任务' : '未完成的任务'}
          />
        </span>
      );
    case 'rule':
      return <span className="md-hr" role="separator" />;
    default:
      return null;
  }
}

/**
 * A copy handler for a reading view whose pieces carry `data-from`, their first text index:
 * the clipboard gets the selected part of `text` as Markdown, with hard breaks where a
 * paragraph's lines break (D1, `portable`). Hidden markers right at either end of the
 * selection come with it, so selected bold words paste bold. A selection that does not
 * start and end in the view is left to the browser.
 */
export function copyAsMarkdown(text: string, markers: readonly Range[]) {
  return (event: ClipboardEvent<HTMLElement>) => {
    const root = event.currentTarget;
    const selection = root.ownerDocument.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
    let from = indexAt(root, range.startContainer, range.startOffset, text.length);
    let to = indexAt(root, range.endContainer, range.endOffset, text.length);
    for (const marker of markers) {
      if (marker.to === from) from = marker.from;
      if (marker.from === to) to = marker.to;
    }
    if (to <= from) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', portable(text, from, to));
  };
}

/** The text index at a DOM point of a reading view: inside a piece, or the next piece's start. */
function indexAt(root: HTMLElement, node: Node, offset: number, end: number): number {
  const element = node instanceof Element ? node : node.parentElement;
  const piece = element?.closest<HTMLElement>('[data-from]');
  if (piece && root.contains(piece) && node.nodeType === Node.TEXT_NODE)
    return Number(piece.dataset.from) + offset;
  for (const candidate of root.querySelectorAll<HTMLElement>('[data-from]')) {
    const range = root.ownerDocument.createRange();
    range.selectNodeContents(candidate);
    if (range.comparePoint(node, offset) <= 0) return Number(candidate.dataset.from);
  }
  return end;
}
