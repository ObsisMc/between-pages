import type { Inline, Line, Markup } from '@between-pages/markup';

// The toolbar's and the shortcuts' format commands (markdown-formatting D6, D7) as pure
// functions of the text: each returns the edits to make, as text indexes of the text before
// any of them, and the selection after them. Adding a format inserts the user's own
// markers; taking one away deletes its markers, which only their writer can do, so a
// command that would delete the other person's marker changes nothing and says why.

export type TextEdit = { from: number; to: number; insert: string };

export type FormatRefusal = 'FOREIGN_FORMAT' | 'FOREIGN_TASK';

export type CommandResult =
  | { edits: TextEdit[]; selection: { from: number; to: number } }
  | { refusal: FormatRefusal }
  | null;

export type CommandContext = {
  text: string;
  formats: Markup;
  /** The selection, as text indexes. */
  from: number;
  to: number;
  /** Whether every character in `[from, to)` is the user's own. */
  owns(from: number, to: number): boolean;
};

export type InlineFormat = 'strong' | 'emphasis' | 'strikethrough' | 'code';

export type BlockFormat =
  | { kind: 'heading'; level: 1 | 2 | 3 }
  | { kind: 'paragraph' }
  | { kind: 'bullet' }
  | { kind: 'ordered' }
  | { kind: 'task' }
  | { kind: 'quote' };

const MARKER: Record<InlineFormat, string> = {
  strong: '**',
  emphasis: '*',
  strikethrough: '~~',
  code: '`',
};

/**
 * A line's leading syntax as written: quote markers, the list indentation, a list or task
 * marker or a heading's `#`s. Which of them count is `markup`'s judgement (its `block`);
 * this only says where each part lies.
 */
type Lead = { quote: number; indent: number; marker: number; end: number };
const LEAD = /^((?: {0,3}> ?)*)( *)((?:[-*+]|\d{1,9}[.)])(?: +\[[ xX]\])? +|#{1,6}(?: +|$))?/;

function leadOf(text: string, line: Line): Lead {
  const match = LEAD.exec(text.slice(line.from, line.to))!;
  const quote = line.from + match[1]!.length;
  const indent = quote + match[2]!.length;
  const marker = indent + (match[3]?.length ?? 0);
  return { quote, indent, marker, end: marker };
}

const LIST = new Set(['bullet', 'ordered', 'task']);
const isItem = (line: Line) => !!line.block && LIST.has(line.block.kind) && !line.block.continued;

/** The lines the selection touches. */
function linesIn({ formats, from, to }: CommandContext): Line[] {
  return formats.lines.filter((line) => line.to >= from && line.from <= to);
}

/** Where index `at` lands after `edits` (sorted, disjoint); inside a replaced range, at its end. */
export function mapIndex(edits: readonly TextEdit[], at: number): number {
  let shift = 0;
  for (const edit of edits) {
    if (edit.from >= at && !(edit.from === at && edit.to === at)) break;
    if (edit.to <= at) shift += edit.insert.length - (edit.to - edit.from);
    else return edit.from + shift + edit.insert.length;
  }
  return at + shift;
}

function result(context: CommandContext, edits: TextEdit[]): CommandResult {
  if (!edits.length) return null;
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  const removed = edits.filter((edit) => edit.to > edit.from);
  if (removed.some((edit) => !context.owns(edit.from, edit.to)))
    return { refusal: 'FOREIGN_FORMAT' };
  return {
    edits,
    selection: { from: mapIndex(edits, context.from), to: mapIndex(edits, context.to) },
  };
}

/** ⌘B, ⌘I, ⌘⇧X, ⌘E and the toolbar: wraps the selection, or takes the format around it away. */
export function toggleInline(context: CommandContext, format: InlineFormat): CommandResult {
  const { from, to } = context;
  const around = innermost(context.formats.inlines, format, from, to);
  if (around)
    return result(
      context,
      around.markers.map((m) => ({ ...m, insert: '' })),
    );
  const marker = MARKER[format];
  if (from === to)
    return {
      edits: [{ from, to, insert: marker + marker }],
      selection: { from: from + marker.length, to: from + marker.length },
    };
  // Each line's own part, without its leading syntax or the spaces at its ends, since a
  // marker beside a space does not open or close (CommonMark flanking).
  const edits: TextEdit[] = [];
  for (const line of linesIn(context)) {
    let start = Math.max(from, leadOf(context.text, line).end);
    let end = Math.min(to, line.to);
    while (start < end && /\s/.test(context.text[start]!)) start++;
    while (end > start && /\s/.test(context.text[end - 1]!)) end--;
    if (start >= end) continue;
    edits.push({ from: start, to: start, insert: marker }, { from: end, to: end, insert: marker });
  }
  if (!edits.length) return null;
  const done = result(context, edits);
  // The same characters stay selected, without the new markers at its ends.
  if (done && 'edits' in done)
    done.selection = {
      from: mapIndex(edits, from),
      to: mapIndex(edits, to) - (edits.at(-1)!.to === to ? marker.length : 0),
    };
  return done;
}

/** The innermost format of `kind` holding `[from, to]`, its markers included. */
function innermost(
  inlines: readonly Inline[],
  kind: Inline['kind'],
  from: number,
  to: number,
): Inline | undefined {
  return inlines
    .filter((inline) => inline.kind === kind && inline.from <= from && to <= inline.to)
    .sort((a, b) => a.to - a.from - (b.to - b.from))[0];
}

/** ⌘K: makes the selection a link to fill in, or takes the link around it away. */
export function toggleLink(context: CommandContext): CommandResult {
  const { from, to } = context;
  const around = innermost(context.formats.inlines, 'link', from, to);
  if (around)
    return result(
      context,
      around.markers.map((m) => ({ ...m, insert: '' })),
    );
  if (context.text.slice(from, to).includes('\n')) return null;
  // The caret waits between the parentheses for the address.
  const at = from === to ? from + 1 : to + 3;
  return {
    edits: [
      { from, to: from, insert: '[' },
      { from: to, to, insert: '](' + ')' },
    ],
    selection: { from: at, to: at },
  };
}

/** ⌘⌥1–3, ⌘⌥0, ⌘⇧7, ⌘⇧8, ⌘⇧9, ⌘⇧. and the toolbar, on every line the selection touches. */
export function setBlock(context: CommandContext, format: BlockFormat): CommandResult {
  const { text } = context;
  const touched = linesIn(context);
  const lines = touched.length > 1 ? touched.filter((l) => l.to > leadOf(text, l).end) : touched;
  const edits: TextEdit[] = [];
  if (format.kind === 'quote') {
    // Only a written `>` counts: a lazy line inside a quote has none to take away.
    const all = lines.every((line) => leadOf(text, line).quote > line.from);
    for (const line of lines) {
      if (!all) edits.push({ from: line.from, to: line.from, insert: '> ' });
      else {
        const gt = text.indexOf('>', line.from);
        edits.push({ from: gt, to: text[gt + 1] === ' ' ? gt + 2 : gt + 1, insert: '' });
      }
    }
    return result(context, edits);
  }
  const same = (line: Line) =>
    format.kind === 'heading'
      ? line.block?.kind === 'heading' && line.block.level === format.level
      : line.block?.kind === format.kind && !line.block.continued;
  const all = format.kind !== 'paragraph' && lines.every(same);
  lines.forEach((line, i) => {
    const lead = leadOf(text, line);
    const kind = line.block?.kind;
    const marked = kind === 'heading' || (kind && LIST.has(kind) && !line.block!.continued);
    // The part a block format owns: a heading's `#`s, or a list item's indentation and marker.
    const own = marked
      ? { from: kind === 'heading' ? lead.indent : lead.quote, to: lead.end }
      : null;
    let insert = '';
    if (!all && format.kind !== 'paragraph') {
      const indent = kind && LIST.has(kind) ? text.slice(lead.quote, lead.indent) : '';
      insert =
        format.kind === 'heading'
          ? '#'.repeat(format.level) + ' '
          : indent +
            (format.kind === 'bullet' ? '- ' : format.kind === 'task' ? '- [ ] ' : `${i + 1}. `);
    }
    if (format.kind === 'paragraph' && kind !== 'heading') return;
    const at = own ?? { from: lead.quote, to: lead.quote };
    if (at.from === at.to && !insert) return;
    if (text.slice(at.from, at.to) === insert) return;
    edits.push({ ...at, insert });
  });
  return result(context, edits);
}

/** ⌘Enter, and a click on a task's box: checks or unchecks the task on `line` (D7). */
export function toggleTask(context: CommandContext, line?: number): CommandResult {
  const at =
    line ?? context.formats.lines.findIndex((l) => l.from <= context.from && context.from <= l.to);
  const box = context.formats.lines[at]?.block?.box;
  if (!box) return null;
  const inside = box.from + 1;
  if (!context.owns(inside, inside + 1)) return { refusal: 'FOREIGN_TASK' };
  const checked = context.text[inside] !== ' ';
  return {
    edits: [{ from: inside, to: inside + 1, insert: checked ? ' ' : 'x' }],
    selection: { from: context.from, to: context.to },
  };
}

/** Tab and ⇧Tab on list items: one level in, under the item above's text, or one level out. */
export function indentItems(context: CommandContext, direction: 1 | -1): CommandResult {
  const { text, formats } = context;
  const touched = linesIn(context).filter(isItem);
  if (!touched.length) return null;
  const edits: TextEdit[] = [];
  for (const line of touched) {
    const lead = leadOf(text, line);
    const width = lead.indent - lead.quote;
    // The items above it in the same list, nearest first.
    const above: { width: number; content: number }[] = [];
    for (let i = formats.lines.indexOf(line) - 1; i >= 0; i--) {
      const prior = formats.lines[i]!;
      if (!prior.block || !LIST.has(prior.block.kind)) break;
      if (prior.block.continued) continue;
      const priorLead = leadOf(text, prior);
      above.push({
        width: priorLead.indent - priorLead.quote,
        content: priorLead.end - priorLead.quote,
      });
    }
    if (direction === 1) {
      const parent = above.find((item) => item.width <= width);
      if (!parent || parent.content <= width) continue;
      edits.push({ from: lead.quote, to: lead.quote, insert: ' '.repeat(parent.content - width) });
    } else {
      if (!width) continue;
      const parent = above.find((item) => item.width < width);
      edits.push({ from: lead.quote, to: lead.quote + width - (parent?.width ?? 0), insert: '' });
    }
  }
  return result(context, edits) ?? { edits: [], selection: { from: context.from, to: context.to } };
}

/**
 * Enter in a list item: the next item, numbered on; on an item with nothing after its
 * marker, the list ends there instead (its marker deleted). Enter on a line with written
 * quote markers: the next line in the same quote; on one with nothing after them, one
 * quote level ends there instead. Null leaves it a plain split.
 */
export function continueBlock(context: CommandContext): CommandResult {
  const { text, from, to } = context;
  const line = context.formats.lines.find((l) => l.from <= from && to <= l.to);
  if (!line?.block) return null;
  const lead = leadOf(text, line);
  if (from < lead.end) return null;
  const item = isItem(line);
  if (!item && !(line.block.quote && lead.quote > line.from)) return null;
  if (line.to === lead.end) {
    const ended = result(
      context,
      item
        ? [{ from: lead.quote, to: lead.end, insert: '' }]
        : [{ from: text.lastIndexOf('>', lead.quote - 1), to: lead.end, insert: '' }],
    );
    return ended && 'refusal' in ended ? null : ended;
  }
  let next = '';
  if (item) {
    const block = line.block;
    const marker = text.slice(lead.indent, lead.end);
    next =
      text.slice(lead.quote, lead.indent) +
      (block.kind === 'ordered'
        ? marker.replace(/\d+/, (n) => String(Number(n) + 1))
        : block.kind === 'task'
          ? marker.replace(/\[[ xX]\]/, '[ ]')
          : marker);
  }
  const insert = '\n' + text.slice(line.from, lead.quote) + next;
  const at = from + insert.length;
  return { edits: [{ from, to, insert }], selection: { from: at, to: at } };
}

/**
 * A space typed after `【】` or `【 】` at a list item's text start, or after `》` at a line's
 * start (after any quote markers): what a Chinese keyboard gives for `[ ]` and `>`, written
 * as the task box and the quote marker instead, the space included
 * (block-markers-always-hidden D4). Null leaves the space a space: anywhere else, or when
 * the characters to replace are the other person's.
 */
export function convertLead(context: CommandContext): CommandResult {
  const { text, from, to } = context;
  if (from !== to) return null;
  const line = context.formats.lines.find((l) => l.from <= from && from <= l.to);
  if (!line) return null;
  const lead = leadOf(text, line);
  const typed = text.slice(lead.end, from);
  const edit =
    isItem(line) && line.block!.kind !== 'task' && /^【 ?】$/.test(typed)
      ? { from: lead.end, to: from, insert: '[ ] ' }
      : lead.end === lead.quote && typed === '》'
        ? { from: lead.end, to: from, insert: '> ' }
        : null;
  if (!edit) return null;
  const done = result(context, [edit]);
  return done && 'refusal' in done ? null : done;
}

/**
 * Backspace right after a list item's, a heading's or a quote's leading markers: takes the
 * list marker with its indentation, the heading's `#`s, else one quote marker, away instead
 * of joining the line to the one above.
 */
export function unmarkLine(context: CommandContext): CommandResult {
  const { text, from, to } = context;
  if (from !== to) return null;
  const line = context.formats.lines.find((l) => l.from <= from && from <= l.to);
  if (!line?.block) return null;
  const lead = leadOf(text, line);
  if (from !== lead.end || from === line.from) return null;
  // The whole list lead goes, indentation included (block-markers-always-hidden D4).
  if (isItem(line)) return result(context, [{ from: lead.quote, to: lead.end, insert: '' }]);
  if (line.block.kind === 'heading')
    return result(context, [{ from: lead.indent, to: lead.end, insert: '' }]);
  if (line.block.quote && lead.quote === lead.end) {
    const gt = text.lastIndexOf('>', lead.quote - 1);
    return result(context, [{ from: gt, to: lead.quote, insert: '' }]);
  }
  return null;
}
