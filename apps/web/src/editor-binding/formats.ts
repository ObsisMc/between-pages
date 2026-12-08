import type { Block, Inline, Markup, Range } from '@between-pages/markup';
import type { Node } from 'prosemirror-model';
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { indexOf, positions, textOfDoc } from './schema.ts';

// The editor's Markdown formats (markdown-formatting D2, D5 第三档): a line's block format as
// classes on its `line` node, the names the reading views use, so `styles.css` draws both
// alike, and inline formats as classes on their text. While the editor has the focus, the
// markers of a format the selection touches (its ends included) and the leading markers of
// the lines it touches show, lighter (`md-mark`), the leading ones in a monospace face
// hanging before the text (`md-lead`); every other effective marker is hidden (`md-hidden`),
// a list item's marker drawn as a bullet, number or box and a rule as a line, as when
// reading. A caret is never inside a hidden marker, since a marker it touches shows.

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

/** The `line` node's attributes for its block format; `lead` is its shown leading markers' length. */
function lineAttrs(block: Block, lead: number | null): { class: string; style: string } {
  const classes = ['md-line', `md-${block.kind}`];
  if (block.kind === 'heading') classes.push(`md-h${block.level}`);
  if (block.quote) classes.push('md-quoted');
  const list = LIST.has(block.kind);
  if (list) classes.push(block.continued ? 'md-continued' : 'md-item');
  // Shown markers hang by their own width; a hidden item's text sits a list indent in.
  const level = list && lead === null ? block.level : 0;
  return {
    class: classes.join(' '),
    style: `--md-quote: ${block.quote}; --md-list: ${level}; --md-lead: ${lead ?? 0}`,
  };
}

/** What a hidden list item or rule draws in place of its markers, as in the reading views. */
function markerWidget(
  block: Block,
  line: number,
  onTask: ((line: number) => void) | undefined,
): (() => HTMLElement) | null {
  if (block.kind === 'rule')
    return () => {
      const rule = document.createElement('span');
      rule.className = 'md-hr';
      rule.setAttribute('role', 'separator');
      return rule;
    };
  if (!LIST.has(block.kind) || block.continued) return null;
  return () => {
    const marker = document.createElement('span');
    marker.className = 'md-marker';
    marker.contentEditable = 'false';
    if (block.kind === 'task') {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'md-box';
      box.checked = !!block.checked;
      box.setAttribute('aria-label', block.checked ? '已完成的任务' : '未完成的任务');
      // The box shows the text; a click asks for the text to change (D7), never itself.
      box.addEventListener('mousedown', (event) => event.preventDefault());
      box.addEventListener('click', (event) => {
        event.preventDefault();
        onTask?.(line);
      });
      marker.append(box);
    } else if (block.kind === 'ordered') {
      marker.classList.add('md-number');
      marker.textContent = block.label ?? '';
    } else marker.textContent = BULLETS[Math.min(block.level, BULLETS.length) - 1]!;
    return marker;
  };
}

/**
 * Every format decoration of `formats` over `doc`, whose text they were judged from, with
 * the markers that `shown` (the selection, as text indexes) touches shown and the rest
 * hidden; with `shown` null every marker is hidden.
 */
export function formatDecorations(
  doc: Node,
  formats: Markup,
  shown: Range | null,
  onTask?: (line: number) => void,
): DecorationSet {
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
    const show = touches(info);
    const lead = block.markers.find((marker) => marker.from === info.from);
    out.push(
      Decoration.node(
        offset,
        offset + line.nodeSize,
        lineAttrs(block, show ? (lead ? lead.to - lead.from : 0) : null),
      ),
    );
    if (show && lead)
      out.push(Decoration.inline(pos(lead.from), pos(lead.to), { class: 'md-lead' }));
    for (const marker of block.markers) mark(marker, show);
    const widget = show ? null : markerWidget(block, index, onTask);
    if (widget)
      out.push(
        Decoration.widget(pos(info.from), widget, {
          side: -1,
          key: `md:${index}:${block.kind}:${block.level}:${block.label ?? ''}:${block.checked ?? ''}`,
          ignoreSelection: true,
          stopEvent: () => true,
        }),
      );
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

const coarse = () => globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;

/**
 * The plugin drawing the formats of the shown text, judged by `formatsOf`. While `frozen()`
 * (an IME composition) the drawn formats only move with the text, and which markers show
 * does not change; the first transaction after it draws them again (D5, invariant 8).
 * A click with ⌘ or Ctrl on a link opens it; with a finger, a caret in a link shows
 * 「打开」 beside it (D5). `onTask(line)` hears a click on a task's box.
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
      set: formatDecorations(doc, formatsOf(textOfDoc(doc)), shown, onTask),
      stale: false,
      focused,
    };
  };
  const focus = (view: EditorView, focused: boolean) => {
    view.dispatch(view.state.tr.setMeta(key, focused));
    return false;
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
    view: (view) => linkOpener(view, formatsOf),
  });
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
