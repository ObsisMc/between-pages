import { Fragment, Schema, Slice, type Node } from 'prosemirror-model';
import type { Transform } from 'prosemirror-transform';

/**
 * One `line` node per line of `Y.Text('body')` (markdown-formatting D2): the text stays
 * flat with `\n` between lines (ADR-0006 §11), and a line never holds a `\n` (invariant
 * 13). Splitting a line is inserting one `\n`, joining two is deleting one, so Enter inside
 * the other person's text never deletes and re-creates their characters, as a tree of
 * paragraphs in Yjs would (yjs-standard spike). Line `k` (from 0) holds text index `i` at
 * position `i + 1 + k`.
 */
export const schema = new Schema({
  nodes: {
    doc: { content: 'line+' },
    line: {
      content: 'text*',
      marks: '',
      code: true,
      whitespace: 'pre',
      parseDOM: [{ tag: 'div', preserveWhitespace: 'full' }],
      toDOM: () => ['div', { class: 'editor-line' }, 0],
    },
    text: {},
  },
});

/** The lines of a text as `line` nodes. */
function linesOf(text: string): Node[] {
  return text.split('\n').map((line) => schema.node('line', null, line ? schema.text(line) : []));
}

export function docOf(text: string): Node {
  return schema.node('doc', null, linesOf(text));
}

/** The `Y.Text` length of a document: its characters plus one `\n` between each two lines. */
export function lengthOf(doc: Node): number {
  return doc.content.size - doc.childCount - 1;
}

/**
 * Text index of a document position. A position between two lines counts as the end of
 * the line before it, where its `\n` starts.
 */
export function indexOf(doc: Node, pos: number): number {
  const at = Math.min(Math.max(pos, 0), doc.content.size);
  const $pos = doc.resolve(at);
  if ($pos.depth === 0) {
    const line = $pos.index(0);
    return line === 0 ? 0 : at - line - 1;
  }
  return at - 1 - $pos.index(0);
}

/** Document position of a text index, clamped to the text; a `\n` index is its line's end. */
export function posOf(doc: Node, index: number): number {
  return positions(doc)(index);
}

/**
 * Converts many text indexes of one document, as decorations need: the line starts are
 * read once and each index is found by binary search (markdown-formatting 技术设计).
 */
export function positions(doc: Node): (index: number) => number {
  const starts: number[] = [];
  let at = 0;
  doc.forEach((line) => {
    starts.push(at);
    at += line.content.size + 1;
  });
  const length = at - 1;
  return (index) => {
    const i = Math.min(Math.max(index, 0), length);
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= i) low = mid;
      else high = mid - 1;
    }
    return i + 1 + low;
  };
}

/** Text between two `Y.Text` indexes, clamped to the document, lines joined by `\n`. */
export function textOf(doc: Node, from: number, to: number): string {
  const start = Math.max(from, 0);
  const end = Math.min(to, lengthOf(doc));
  if (start >= end) return '';
  const pos = positions(doc);
  return doc.textBetween(pos(start), pos(end), '\n');
}

/** The whole text of a document, as `Y.Text` holds it. */
export function textOfDoc(doc: Node): string {
  return doc.textBetween(0, doc.content.size, '\n');
}

/**
 * Replaces text indexes `[from, to)` with `text` (invariant 13): every `\n` in it splits a
 * line, and removing a `\n` joins two. This is the one place text with line breaks enters
 * a document: typing Enter, the browser's paragraph and line-break input, pasting, remote
 * updates and rebuilding all come here, so no `line` node ever holds a `\n`.
 */
export function replaceText(tr: Transform, from: number, to: number, text: string): Transform {
  const pos = positions(tr.doc);
  const start = pos(from);
  const end = pos(Math.max(from, to));
  if (!text.includes('\n')) {
    if (text) return tr.replaceWith(start, end, schema.text(text));
    return start < end ? tr.delete(start, end) : tr;
  }
  // A slice open on both sides: its first line continues the line at `start`, its last
  // line the one at `end`, and each `\n` between them closes one line and opens the next.
  const slice = new Slice(Fragment.fromArray(linesOf(text)), 1, 1);
  return tr.replace(start, end, slice);
}
