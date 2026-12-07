import type { Block, Inline, Markup, Range } from '@between-pages/markup';
import type { Node } from 'prosemirror-model';
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { indexOf, positions, textOfDoc } from './schema.ts';

// The editor's Markdown formats (markdown-formatting D2, D5 第三档; block-markers-always-hidden
// D1–D3): a line's block format as classes on its `line` node, the names the reading views
// use, so `styles.css` draws both alike, and inline formats as classes on their text. While
// the editor has the focus, the markers of an inline format the selection touches (its ends
// included) show, lighter (`md-mark`); every other effective marker is hidden (`md-hidden`).
// A block's leading markers stay hidden wherever the caret is, its bullet, number, box or
// rule drawn by the line's own style (`data-md-*`), so no node of a block format sits in a
// line beside an IME composition. The one exception is an empty block under the caret:
// nothing visible is left there to hold the caret, so its leading markers show, hanging in
// the indent (`md-lead`). The caret never stops inside or before hidden leading markers.

const INLINE_CLASS: Record<Inline['kind'], string | null> = {
  strong: 'md-strong',
  emphasis: 'md-em',
  strikethrough: 'md-strike',
  code: 'md-code',
  link: 'md-link',
  autolink: 'md-link',
  escape: null,
};

const LIST = new Set<Block['kind']>(['bullet', 'ordered', 'task']);
const BULLETS = ['•', '◦', '▪'];

/**
 * The `line` node's attributes for its block format; `lead` is its shown leading markers'
 * length, null while they are hidden, when the line's style draws what they mean.
 */
function lineAttrs(block: Block, lead: number | null, empty: boolean): Record<string, string> {
  const classes = ['md-line', `md-${block.kind}`];
  if (block.kind === 'heading') classes.push(`md-h${block.level}`);
  if (block.quote) classes.push('md-quoted');
  const list = LIST.has(block.kind);
  if (list) classes.push(block.continued ? 'md-continued' : 'md-item');
  // Shown markers hang by their own width; a hidden item's text sits a list indent in.
  const level = list && lead === null ? block.level : 0;
  const attrs: Record<string, string> = {
    class: classes.join(' '),
    style: `--md-quote: ${block.quote}; --md-list: ${level}; --md-lead: ${lead ?? 0}`,
  };
  if (lead !== null) return attrs;
  // Only hidden markers left: the line keeps its height.
  if (empty) attrs['data-md-empty'] = '';
  if (block.kind === 'rule') attrs['data-md-rule'] = '';
  else if (block.kind === 'task' && !block.continued) {
    attrs['data-md-task'] = block.checked ? 'checked' : '';
    attrs['aria-label'] = block.checked ? '已完成的任务' : '未完成的任务';
  } else if (list && !block.continued)
    attrs['data-md-marker'] =
      block.kind === 'ordered'
        ? (block.label ?? '')
        : BULLETS[Math.min(block.level, BULLETS.length) - 1]!;
  return attrs;
}

/** A line's leading markers (indentation included), which a block format always has. */
const leadOf = (line: { from: number; block: Block | null }) =>
  line.block?.markers.find((marker) => marker.from === line.from);

/**
 * Every format decoration of `formats` over `doc`, whose text they were judged from, with
 * the markers that `shown` (the selection, as text indexes) touches shown and the rest
 * hidden; with `shown` null every marker is hidden.
 */
export function formatDecorations(doc: Node, formats: Markup, shown: Range | null): DecorationSet {
  const pos = positions(doc);
  const touches = (range: Range) => !!shown && range.from <= shown.to && range.to >= shown.from;
  const out: Decoration[] = [];
  const mark = (range: Range, show: boolean) => {
    if (range.to > range.from)
      out.push(
        Decoration.inline(pos(range.from), pos(range.to), {
          class: show ? 'md-mark' : 'md-hidden',
        }),
      );
  };
  doc.forEach((line, offset, index) => {
    const info = formats.lines[index];
    const block = info?.block;
    if (!info || !block) return;
    const lead = leadOf(info);
    const empty = (lead?.to ?? info.from) >= info.to;
    const show = empty && touches(info);
    out.push(
      Decoration.node(
        offset,
        offset + line.nodeSize,
        lineAttrs(block, show ? (lead ? lead.to - lead.from : 0) : null, empty),
      ),
    );
    if (show && lead)
      out.push(Decoration.inline(pos(lead.from), pos(lead.to), { class: 'md-lead' }));
    for (const marker of block.markers) mark(marker, show);
    // One span over the quoted text, so `.md-quoted > *` lightens all of it as when reading.
    if (block.quote && info.to > info.from)
      out.push(Decoration.inline(pos(info.from), pos(info.to), { class: 'md-quote-text' }));
  });
  for (const inline of formats.inlines) {
    const cls = INLINE_CLASS[inline.kind];
    if (cls) out.push(Decoration.inline(pos(inline.from), pos(inline.to), { class: cls }));
    const show = touches(inline);
    for (const marker of inline.markers) mark(marker, show);
  }
  return DecorationSet.create(doc, out);
}

type FormatsState = { set: DecorationSet; stale: boolean; focused: boolean };

const key = new PluginKey<FormatsState>('formats');

/** The link holding text index `at`, its ends included. */
function linkAt(formats: Markup, at: number): Inline | undefined {
  return formats.inlines.find(
    (inline) =>
      (inline.kind === 'link' || inline.kind === 'autolink') &&
      inline.href &&
      inline.from <= at &&
      at <= inline.to,
  );
}

const opens = (href: string) => window.open(href, '_blank', 'noopener,noreferrer');

/** How long after a tap its own mouse events may still arrive. */
const TAP_MOUSE_MS = 1000;

const coarse = () => globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;

/**
 * The plugin drawing the formats of the shown text, judged by `formatsOf`. While `frozen()`
 * (an IME composition) the drawn formats only move with the text, and which markers show
 * does not change; the first transaction after it draws them again (D5, invariant 8).
 * A click with ⌘ or Ctrl on a link opens it; with a finger, a caret in a link shows
 * 「打开」 beside it (D5). `onTask(line)` hears a click or tap on a task's box, which the
 * line's style draws in its indent; it never moves the caret. After every change the
 * selection is kept off hidden leading markers (`skipLeads`).
 */
export function formatsPlugin({
  formatsOf,
  frozen,
  onTask,
}: {
  formatsOf: (text: string) => Markup;
  frozen: () => boolean;
  onTask?: (line: number) => void;
}): Plugin<FormatsState> {
  const draw = (state: EditorState, focused: boolean): FormatsState => {
    const { doc, selection } = state;
    const shown = focused
      ? { from: indexOf(doc, selection.from), to: indexOf(doc, selection.to) }
      : null;
    return {
      set: formatDecorations(doc, formatsOf(textOfDoc(doc)), shown),
      stale: false,
      focused,
    };
  };
  const focus = (view: EditorView, focused: boolean) => {
    view.dispatch(view.state.tr.setMeta(key, focused));
    return false;
  };
  let touch: { x: number; y: number; line: number } | null = null;
  // When a tap's `touchend` cannot be cancelled, the browser still sends the tap's mouse
  // events after it; the box already answered the tap, so they must not press it again.
  let tapped = -Infinity;
  const tap = (view: EditorView, event: Event, line: number | null) => {
    if (line === null || !onTask) return false;
    event.preventDefault();
    onTask(line);
    return true;
  };
  return new Plugin<FormatsState>({
    key,
    state: {
      init: (_config, state) => draw(state, false),
      apply: (tr, old, _before, state) => {
        const focused = (tr.getMeta(key) as boolean | undefined) ?? old.focused;
        const changed = tr.docChanged || tr.selectionSet || focused !== old.focused;
        if (frozen())
          return { set: old.set.map(tr.mapping, tr.doc), stale: old.stale || changed, focused };
        return changed || old.stale ? draw(state, focused) : old;
      },
    },
    props: {
      decorations: (state) => key.getState(state)?.set,
      handleDOMEvents: {
        focus: (view) => focus(view, true),
        blur: (view) => focus(view, false),
        mousedown: (view, event) => {
          if (event.button !== 0) return false;
          const line = boxAt(view, event.target, event.clientX);
          if (line !== null && event.timeStamp - tapped < TAP_MOUSE_MS) {
            event.preventDefault();
            return true;
          }
          return tap(view, event, line);
        },
        touchstart: (view, event) => {
          const point = event.touches.length === 1 ? event.touches[0]! : null;
          const line = point && boxAt(view, event.target, point.clientX);
          touch = point && line !== null ? { x: point.clientX, y: point.clientY, line } : null;
          return false;
        },
        // A tap, not a scroll: the finger lifts near where it went down.
        touchend: (view, event) => {
          const start = touch;
          touch = null;
          const point = event.changedTouches[0];
          if (!start || !point) return false;
          if (Math.hypot(point.clientX - start.x, point.clientY - start.y) > 10) return false;
          tapped = event.timeStamp;
          return tap(view, event, start.line);
        },
      },
      handleClick(view, pos, event) {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const { doc } = view.state;
        const link = linkAt(formatsOf(textOfDoc(doc)), indexOf(doc, pos));
        if (!link?.href) return false;
        opens(link.href);
        return true;
      },
    },
    view: (view) => {
      const opener = linkOpener(view, formatsOf);
      // The browser moves the caret itself (arrow keys, a tap) before ProseMirror reads it,
      // and ProseMirror changes nothing when the position is the same: so on every move.
      const document = view.dom.ownerDocument;
      const moved = () => caretOffHidden(view);
      document.addEventListener('selectionchange', moved);
      return {
        update: () => {
          opener.update();
          caretOffHidden(view);
        },
        destroy: () => {
          document.removeEventListener('selectionchange', moved);
          opener.destroy();
        },
      };
    },
    appendTransaction(trs, before, state) {
      if (frozen() || !trs.some((tr) => tr.selectionSet || tr.docChanged)) return null;
      return keepOffLeads(before, state, formatsOf);
    },
  });
}

/**
 * Moves the browser's caret off the end of hidden markers onto the visible text after them
 * (invariant 3). ProseMirror puts a caret at the end of the node before it, which at a
 * line's text start is its hidden leading markers: typed or composed text would go in
 * there, unseen. The same document position, so ProseMirror reads no change.
 */
function caretOffHidden(view: EditorView) {
  if (view.composing || !view.hasFocus()) return;
  const selection = view.dom.ownerDocument.getSelection();
  const node = selection?.isCollapsed ? selection.anchorNode : null;
  if (!selection || !node || !view.dom.contains(node)) return;
  const offset = selection.anchorOffset;
  // The hidden node the caret ends: a text inside one, at its end, or one just before it.
  const hidden =
    node.nodeType === node.TEXT_NODE
      ? offset === node.textContent!.length && node.parentElement?.closest('.md-hidden')
      : (node.childNodes[offset - 1] as Element | undefined)?.closest?.('.md-hidden');
  const line = hidden && hidden.closest('.editor-line');
  if (!hidden || !line) return;
  const walker = view.dom.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  walker.currentNode = hidden;
  for (let next = walker.nextNode(); next; next = walker.nextNode())
    if (!next.parentElement?.closest('.md-hidden')) return selection.collapse(next, 0);
}

/**
 * The line whose drawn task box a press at `x` over `target` falls on: left of the line's
 * text, in the indent where its style draws the box (D2). Null anywhere else.
 */
function boxAt(view: EditorView, target: EventTarget | null, x: number): number | null {
  const line = target instanceof Element ? target.closest<HTMLElement>('[data-md-task]') : null;
  if (!line || line.parentElement !== view.dom) return null;
  const text =
    line.getBoundingClientRect().left + (parseFloat(getComputedStyle(line).paddingLeft) || 0);
  if (x >= text) return null;
  return view.state.doc.resolve(view.posAtDOM(line, 0)).index(0);
}

/** The selection moved off hidden leading markers, or null when it rests on none (D3). */
function keepOffLeads(
  before: EditorState,
  state: EditorState,
  formatsOf: (text: string) => Markup,
): Transaction | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) return null;
  const was = before.selection;
  const kept = skipLeads(
    formatsOf(textOfDoc(doc)),
    {
      anchor: indexOf(before.doc, was.anchor),
      head: indexOf(before.doc, was.head),
    },
    indexOf(doc, selection.anchor),
    indexOf(doc, selection.head),
  );
  if (!kept) return null;
  const pos = positions(doc);
  return state.tr.setSelection(TextSelection.create(doc, pos(kept.anchor), pos(kept.head)));
}

/**
 * Where a selection's ends go so that neither rests inside or before a line's hidden leading
 * markers (block-markers-always-hidden D3, invariant 3), as text indexes: onto the line's
 * text, except a head one step left of the text's start it was at, which goes on to the
 * end of the line above. `before` is the selection before the change. Null when nothing moves.
 */
export function skipLeads(
  formats: Markup,
  before: { anchor: number; head: number },
  anchor: number,
  head: number,
): { anchor: number; head: number } | null {
  const leadAt = (at: number) => {
    const line = formats.lines.find((l) => l.from <= at && at <= l.to);
    const lead = line && leadOf(line);
    return line && lead && at < lead.to ? { line, lead } : null;
  };
  const off = (at: number, head: boolean) => {
    const found = leadAt(at);
    if (!found) return at;
    const { line, lead } = found;
    // One step left from the text's start, as an arrow key moves; a click or a jump lands on the text.
    const leftwards = head && before.head === lead.to && at === lead.to - 1;
    return leftwards && line.from > 0 ? line.from - 1 : lead.to;
  };
  const kept =
    anchor === head
      ? { anchor: off(head, true), head: off(head, true) }
      : { anchor: off(anchor, false), head: off(head, true) };
  return kept.anchor === anchor && kept.head === head ? null : kept;
}

/** 「打开」 under the link the caret is in, for a finger, which has no ⌘-click (D5). */
function linkOpener(view: EditorView, formatsOf: (text: string) => Markup) {
  const holder = view.dom.parentElement;
  const button = document.createElement('a');
  button.className = 'md-open';
  button.textContent = '打开';
  button.target = '_blank';
  button.rel = 'noopener noreferrer';
  button.hidden = true;
  // A press keeps the caret and the keyboard; the click follows the link.
  button.addEventListener('mousedown', (event) => event.preventDefault());
  if (holder) {
    if (getComputedStyle(holder).position === 'static') holder.style.position = 'relative';
    holder.append(button);
  }
  const update = () => {
    const { doc, selection } = view.state;
    const link =
      holder && coarse() && view.hasFocus() && selection.empty
        ? linkAt(formatsOf(textOfDoc(doc)), indexOf(doc, selection.head))
        : undefined;
    button.hidden = !link;
    if (!link) return;
    button.href = link.href!;
    const end = view.coordsAtPos(positions(doc)(link.to));
    const box = holder!.getBoundingClientRect();
    button.style.left = `${end.left - box.left}px`;
    button.style.top = `${end.bottom - box.top + 4}px`;
  };
  return { update, destroy: () => button.remove() };
}

/**
 * The width of one character of the `md-lead` face over the font size, set on `place` as
 * `--md-mono` so a leading marker hangs exactly its own width. Left unset where nothing is
 * laid out (the stylesheet's fallback then holds).
 */
export function measureLead(place: HTMLElement) {
  const probe = document.createElement('span');
  probe.className = 'md-lead';
  probe.style.cssText = 'position: absolute; visibility: hidden; white-space: pre';
  probe.textContent = '0'.repeat(20);
  place.append(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  const ratio = probe.getBoundingClientRect().width / 20 / size;
  probe.remove();
  if (ratio > 0) place.style.setProperty('--md-mono', ratio.toFixed(4));
}
