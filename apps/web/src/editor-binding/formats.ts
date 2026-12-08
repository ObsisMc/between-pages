import type { Block, Inline, Markup } from '@between-pages/markup';
import type { Node } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { positions, textOfDoc } from './schema.ts';

// The editor's Markdown formats (markdown-formatting D2, D5 第二档): a line's block format as
// classes on its `line` node, the names the reading views use, so `styles.css` draws both
// alike; inline formats as classes on their text; every effective marker shown, light
// (`md-mark`). A line's leading markers (`md-lead`) are set in a monospace face and hang
// before its text, so a wrapped line starts under the text, not under `- `.

const INLINE_CLASS: Record<Inline['kind'], string | null> = {
  strong: 'md-strong',
  emphasis: 'md-em',
  strikethrough: 'md-strike',
  code: 'md-code',
  link: 'md-link',
  autolink: 'md-link',
  escape: null,
};

/** The `line` node's attributes for its block format, its leading markers `lead` long. */
function lineAttrs(block: Block, lead: number): { class: string; style: string } {
  const classes = ['md-line', `md-${block.kind}`];
  if (block.kind === 'heading') classes.push(`md-h${block.level}`);
  if (block.quote) classes.push('md-quoted');
  const list = block.kind === 'bullet' || block.kind === 'ordered' || block.kind === 'task';
  if (list) classes.push(block.continued ? 'md-continued' : 'md-item');
  return { class: classes.join(' '), style: `--md-quote: ${block.quote}; --md-lead: ${lead}` };
}

/** Every format decoration of `formats` over `doc`, whose text they were judged from. */
export function formatDecorations(doc: Node, formats: Markup): DecorationSet {
  const pos = positions(doc);
  const out: Decoration[] = [];
  doc.forEach((line, offset, index) => {
    const info = formats.lines[index];
    if (!info?.block) return;
    const lead = info.block.markers.find((marker) => marker.from === info.from);
    out.push(
      Decoration.node(
        offset,
        offset + line.nodeSize,
        lineAttrs(info.block, lead ? lead.to - lead.from : 0),
      ),
    );
    if (lead) out.push(Decoration.inline(pos(lead.from), pos(lead.to), { class: 'md-lead' }));
    // One span over the quoted text, so `.md-quoted > *` lightens all of it as when reading.
    if (info.block.quote && info.to > info.from)
      out.push(Decoration.inline(pos(info.from), pos(info.to), { class: 'md-quote-text' }));
  });
  for (const inline of formats.inlines) {
    const cls = INLINE_CLASS[inline.kind];
    if (cls) out.push(Decoration.inline(pos(inline.from), pos(inline.to), { class: cls }));
  }
  for (const marker of formats.markers)
    out.push(Decoration.inline(pos(marker.from), pos(marker.to), { class: 'md-mark' }));
  return DecorationSet.create(doc, out);
}

type FormatsState = { set: DecorationSet; stale: boolean };

/**
 * The plugin drawing the formats of the shown text, judged by `formatsOf`. While `frozen()`
 * (an IME composition) the drawn formats only move with the text; the first transaction
 * after it draws them again (D5, invariant 8).
 */
export function formatsPlugin(
  formatsOf: (text: string) => Markup,
  frozen: () => boolean,
): Plugin<FormatsState> {
  const key = new PluginKey<FormatsState>('formats');
  const draw = (doc: Node): FormatsState => ({
    set: formatDecorations(doc, formatsOf(textOfDoc(doc))),
    stale: false,
  });
  return new Plugin<FormatsState>({
    key,
    state: {
      init: (_config, state) => draw(state.doc),
      apply: (tr, old, _before, state) => {
        if (frozen())
          return { set: old.set.map(tr.mapping, tr.doc), stale: old.stale || tr.docChanged };
        return tr.docChanged || old.stale ? draw(state.doc) : old;
      },
    },
    props: { decorations: (state) => key.getState(state)?.set },
  });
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
