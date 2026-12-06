import { TreeFragment, type SyntaxNode, type Tree } from '@lezer/common';
import { Autolink, Strikethrough, TaskList, parser as commonmark } from '@lezer/markdown';

/** Text indexes `[from, to)`. */
export type Range = { from: number; to: number };

export type InlineKind =
  | 'strong'
  | 'emphasis'
  | 'strikethrough'
  | 'code'
  | 'link'
  | 'autolink'
  /** A backslash that makes the next character plain, or ends a line as a hard break. */
  | 'escape';

/** One effective inline format: `[from, to)` with its markers, which the display hides. */
export type Inline = {
  kind: InlineKind;
  from: number;
  to: number;
  markers: Range[];
  /** `link` and `autolink`: an http or https address. */
  href?: string;
};

export type BlockKind = 'heading' | 'bullet' | 'ordered' | 'task' | 'quote' | 'rule';

/** The block format of one line (markdown-formatting D2). */
export type Block = {
  kind: BlockKind;
  /** A heading's level, 1–3 (4–6 show as 3); a list line's nesting, from 1; else 0. */
  level: number;
  /** How many quotes hold the line; at least 1 for `quote`. */
  quote: number;
  /** A list item's later line: no bullet of its own, indented like the item's text. */
  continued: boolean;
  /** `ordered`: the number as written, `1.` or `1)`. */
  label?: string;
  /** `task`: whether its box holds an `x`. */
  checked?: boolean;
  /** `task`: the `[ ]` or `[x]`. */
  box?: Range;
  /** The line's leading markers and indentation, a heading's closing `#`s, a whole rule. */
  markers: Range[];
};

/** A line of the text, `[from, to)` without its `\n`. */
export type Line = { from: number; to: number; block: Block | null };

/**
 * The effective formats of a text, by standard Markdown whoever wrote which character
 * (markdown-formatting D3, D4). Anything not listed is plain text.
 */
export type Markup = {
  /** Every line, in order, `\n`-separated; an empty text has one empty line. */
  lines: Line[];
  /** In order of `from`; nested formats overlap. */
  inlines: Inline[];
  /** Every effective marker, sorted and merged: what is hidden and is not body text (D9). */
  markers: Range[];
};

// D2: CommonMark with GFM strikethrough, bare autolinks and task lists; code blocks, HTML,
// entities, images, link definitions, Setext headings and tables are left as plain text.
const parser = commonmark.configure([
  Strikethrough,
  Autolink,
  TaskList,
  {
    remove: [
      'IndentedCode',
      'FencedCode',
      'HTMLBlock',
      'LinkReference',
      'SetextHeading',
      'HTMLTag',
      'Entity',
      'Image',
    ],
  },
]);

/** A link's address counts only when it is a whole ASCII http(s) address (D2). */
const LINK_URL = /^https?:\/\/[\x21-\x7e]+$/;
const AUTOLINK_URL = /^https?:\/\/\S+$/;

/** The text and tree a result was parsed from, so the next text reparses only near a change. */
const parsed = new WeakMap<Markup, { text: string; tree: Tree }>();

/**
 * Judges `text` as one Markdown document (D2, D4). With `previous`, the result for an
 * earlier version of the text, only the part near the change is parsed again. Never
 * throws; the same text always gives the same result.
 */
export function markup(text: string, previous?: Markup): Markup {
  const tree = parse(text, previous && parsed.get(previous));
  const result: Markup = { lines: [], inlines: [], markers: [] };
  result.lines = linesOf(text, tree);
  result.inlines = inlinesOf(text, tree);
  result.markers = merge([
    ...result.lines.flatMap((line) => line.block?.markers ?? []),
    ...result.inlines.flatMap((inline) => inline.markers),
  ]);
  parsed.set(result, { text, tree });
  return result;
}

function parse(text: string, before?: { text: string; tree: Tree }): Tree {
  if (!before) return parser.parse(text);
  if (before.text === text) return before.tree;
  const old = before.text;
  let start = 0;
  const shortest = Math.min(old.length, text.length);
  while (start < shortest && old.charCodeAt(start) === text.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < shortest - start &&
    old.charCodeAt(old.length - 1 - end) === text.charCodeAt(text.length - 1 - end)
  )
    end++;
  const fragments = TreeFragment.applyChanges(TreeFragment.addTree(before.tree), [
    { fromA: start, toA: old.length - end, fromB: start, toB: text.length - end },
  ]);
  return parser.parse(text, fragments);
}

// ---------------------------------------------------------------------------- blocks

type Node = { name: string; from: number; to: number; node: SyntaxNode };

function linesOf(text: string, tree: Tree): Line[] {
  const containers: Node[] = [];
  const marks: Node[] = [];
  tree.iterate({
    enter(ref) {
      const { name, from, to, node } = ref;
      const leaf = name.startsWith('ATXHeading') || name === 'HorizontalRule';
      if (leaf || name === 'Blockquote' || name === 'ListItem')
        containers.push({ name, from, to, node });
      else if (name === 'QuoteMark' || name === 'ListMark' || name === 'TaskMarker')
        marks.push({ name, from, to, node });
      if (name === 'Paragraph') {
        // A quote's later lines carry their `>` inside the paragraph they continue.
        for (const child of childNodes(node))
          if (child.name === 'QuoteMark')
            marks.push({ name: child.name, from: child.from, to: child.to, node: child });
        return false;
      }
      return leaf ? false : undefined;
    },
  });
  containers.sort((a, b) => a.from - b.from);
  marks.sort((a, b) => a.from - b.from);

  const lines: Line[] = [];
  let from = 0;
  let c = 0;
  let m = 0;
  const open: Node[] = [];
  for (;;) {
    const end = text.indexOf('\n', from);
    const to = end < 0 ? text.length : end;
    // Containers that reach into this line: started at or before its end, end at or after its start.
    while (c < containers.length && containers[c]!.from <= to) open.push(containers[c++]!);
    const here = open.filter((node) => node.to >= from && node.to > node.from);
    open.length = 0;
    open.push(...here);
    const lineMarks: Node[] = [];
    while (m < marks.length && marks[m]!.from < to) {
      if (marks[m]!.from >= from) lineMarks.push(marks[m]!);
      m++;
    }
    lines.push({ from, to, block: blockOf(text, from, to, here, lineMarks) });
    if (end < 0) break;
    from = end + 1;
  }
  return lines;
}

function blockOf(
  text: string,
  from: number,
  to: number,
  here: Node[],
  marks: Node[],
): Block | null {
  const quote = here.filter((node) => node.name === 'Blockquote').length;
  const items = here.filter((node) => node.name === 'ListItem');
  const item = items.at(-1);
  const rule = here.find((node) => node.name === 'HorizontalRule' && node.from >= from);
  const heading = here.find((node) => node.name.startsWith('ATXHeading') && node.from >= from);
  const lead = (at: number): Range[] => (at > from ? [{ from, to: at }] : []);
  // The line's leading markers end after its last quote, list or task mark and the spaces after it.
  const last = marks.filter((mark) => mark.name !== 'TaskMarker').at(-1);
  const contentAt = (at: number) => {
    let i = at;
    while (i < to && text[i] === ' ') i++;
    return i;
  };
  const base = { level: 0, quote, continued: false };

  if (rule) return { ...base, kind: 'rule' as const, markers: [{ from, to }] };
  const listMark = item && marks.find((mark) => mark.name === 'ListMark' && mark.from >= item.from);
  if (item) {
    const kind: BlockKind = item.node.parent?.name === 'OrderedList' ? 'ordered' : 'bullet';
    const level = items.length;
    if (!listMark) {
      const end = last ? contentAt(last.to) : contentAt(from);
      return { ...base, kind, level, continued: true, markers: lead(end) };
    }
    const box = marks.find((mark) => mark.name === 'TaskMarker' && mark.from > listMark.from);
    if (box) {
      const checked = text[box.from + 1] !== ' ';
      const markers = lead(contentAt(box.to));
      return { ...base, kind: 'task' as const, level, checked, box: rangeOf(box), markers };
    }
    const label = kind === 'ordered' ? text.slice(listMark.from, listMark.to) : undefined;
    const markers = lead(contentAt(listMark.to));
    return label === undefined
      ? { ...base, kind, level, markers }
      : { ...base, kind, level, label, markers };
  }
  if (heading) {
    const level = Math.min(3, Number(heading.name.slice(-1)));
    const headerMarks: Range[] = [];
    for (let child = heading.node.firstChild; child; child = child.nextSibling)
      if (child.name === 'HeaderMark') headerMarks.push(rangeOf(child));
    const [open, close] = headerMarks;
    const markers = lead(contentAt(open?.to ?? from));
    // A closing sequence hides with the spaces before it.
    if (close && close.from > open!.to) {
      let start = close.from;
      while (start > open!.to && text[start - 1] === ' ') start--;
      markers.push({ from: start, to: close.to });
    }
    return { ...base, kind: 'heading' as const, level, markers };
  }
  if (quote) {
    const end = last ? Math.min(last.to + (text[last.to] === ' ' ? 1 : 0), to) : from;
    return { ...base, kind: 'quote' as const, markers: lead(end) };
  }
  return null;
}

// ---------------------------------------------------------------------------- inline

function inlinesOf(text: string, tree: Tree): Inline[] {
  const inlines: Inline[] = [];
  tree.iterate({
    enter(ref) {
      const { name, from, to, node } = ref;
      switch (name) {
        case 'StrongEmphasis':
        case 'Emphasis':
        case 'Strikethrough': {
          const mark = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
          const kind = name === 'StrongEmphasis' ? 'strong' : name.toLowerCase();
          inlines.push({ kind: kind as InlineKind, from, to, markers: childRanges(node, mark) });
          return undefined;
        }
        case 'InlineCode':
          // A code span over lines is what a fenced block becomes once those are off (D2).
          if (text.slice(from, to).includes('\n')) return false;
          inlines.push({ kind: 'code', from, to, markers: childRanges(node, 'CodeMark') });
          return false;
        case 'Link': {
          const link = linkOf(text, node);
          if (link) inlines.push(link);
          return undefined;
        }
        case 'URL': {
          const href = text.slice(from, to);
          if (node.parent?.name !== 'Link' && AUTOLINK_URL.test(href))
            inlines.push({ kind: 'autolink', from, to, markers: [], href });
          return false;
        }
        case 'Escape':
          inlines.push({ kind: 'escape', from, to, markers: [{ from, to: from + 1 }] });
          return false;
        case 'HardBreak':
          if (text[from] === '\\')
            inlines.push({ kind: 'escape', from, to: from + 1, markers: [{ from, to: from + 1 }] });
          return false;
        default:
          return undefined;
      }
    },
  });
  return inlines.sort((a, b) => a.from - b.from || b.to - a.to);
}

/**
 * An inline link `[text](https://…)`, or null: its address hides with the markers, so it
 * counts only as a whole ASCII http(s) address without a title or angle brackets, and
 * not after `!` (images are plain text, D2).
 */
function linkOf(text: string, node: SyntaxNode): Inline | null {
  const marks = childRanges(node, 'LinkMark');
  const url = node.getChild('URL');
  if (marks.length !== 4 || !url || node.getChild('LinkTitle')) return null;
  const href = text.slice(url.from, url.to);
  if (!LINK_URL.test(href)) return null;
  if (text[node.from - 1] === '!' && !escaped(text, node.from - 1)) return null;
  const [open, close] = marks;
  return {
    kind: 'link',
    from: node.from,
    to: node.to,
    markers: [open!, { from: close!.from, to: node.to }],
    href,
  };
}

/** Whether the character at `at` follows an odd run of backslashes. */
function escaped(text: string, at: number): boolean {
  let count = 0;
  while (at - 1 - count >= 0 && text[at - 1 - count] === '\\') count++;
  return count % 2 === 1;
}

function childRanges(node: SyntaxNode, name: string): Range[] {
  const ranges: Range[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (child.name === name) ranges.push(rangeOf(child));
  return ranges;
}

function rangeOf(node: { from: number; to: number }): Range {
  return { from: node.from, to: node.to };
}

function merge(ranges: Range[]): Range[] {
  const sorted = ranges.filter((r) => r.to > r.from).sort((a, b) => a.from - b.from);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

// ---------------------------------------------------------------------------- export

/**
 * The text for other Markdown tools (D1): two spaces before every line break inside a
 * paragraph, a quote's or a list item's included, so each still breaks there; none before
 * an empty line, after a heading or a rule, or between two list items, which are apart
 * anyway, and none where the line already ends in a hard break or inside inline code.
 * With `from` and `to`, only that part of the text, still judged as part of the whole, as
 * a copied selection is.
 */
export function portable(text: string, from = 0, to = text.length): string {
  const tree = parser.parse(text);
  const breaks: number[] = [];
  tree.iterate({
    from,
    to,
    enter(ref) {
      // A task item's text is a `Task` node in place of its paragraph.
      if (ref.name !== 'Paragraph' && ref.name !== 'Task') return undefined;
      const skip = [...childNodes(ref.node)].filter(
        (child) => child.name === 'InlineCode' || child.name === 'HardBreak',
      );
      for (let at = text.indexOf('\n', Math.max(ref.from, from)); at >= 0 && at < ref.to;) {
        if (at >= to) break;
        if (!skip.some((child) => child.from <= at && at < child.to)) breaks.push(at);
        at = text.indexOf('\n', at + 1);
      }
      return false;
    },
  });
  let out = '';
  let at = from;
  for (const end of breaks.sort((a, b) => a - b)) {
    out += text.slice(at, end) + '  ';
    at = end;
  }
  return out + text.slice(at, to);
}

/**
 * Pasted text back as this app keeps it (D1): a line-end hard break, two or more spaces or
 * an unescaped `\` before a `\n`, is dropped, since every line break here is one already.
 * `withoutHardBreaks(portable(text))` is `text` when no line of `text` ended that way.
 */
export function withoutHardBreaks(text: string): string {
  // An odd run of backslashes ends in a hard break; an even one is escaped backslashes.
  return text.replace(/( {2,}|\\+)\n/g, (_, end: string) =>
    end[0] !== '\\' ? '\n' : `${end.slice(end.length % 2)}\n`,
  );
}

/**
 * The text without its effective markers, as words to read where no format is shown: list
 * excerpts and email previews (D8, D9).
 */
export function stripMarkers(
  text: string,
  markers: readonly Range[] = markup(text).markers,
): string {
  let out = '';
  let at = 0;
  for (const { from, to } of markers) {
    out += text.slice(at, from);
    at = Math.max(at, to);
  }
  return out + text.slice(at);
}

/**
 * The text with every character of `markers` turned into a space, so its length and every
 * index stay the same: what writing rounds number (D9), where a space is no text.
 */
export function blankMarkers(text: string, markers: readonly Range[], offset = 0): string {
  let out = '';
  let at = 0;
  for (const { from, to } of markers) {
    const start = Math.max(from - offset, at);
    const end = Math.min(to - offset, text.length);
    if (end <= start) continue;
    out += text.slice(at, start) + ' '.repeat(end - start);
    at = end;
  }
  return out + text.slice(at);
}

function* childNodes(node: SyntaxNode): Generator<SyntaxNode> {
  for (let child = node.firstChild; child; child = child.nextSibling) yield child;
}
