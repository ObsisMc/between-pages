import { keymap } from 'prosemirror-keymap';
import { Plugin } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { indexOf } from './schema.ts';

/** The text before a collapsed caret in its line, the caret's text index and place on screen. */
export type CaretText = { before: string; index: number; left: number; bottom: number };

/** What both editors offer the emoji entry (markdown-formatting D11). */
export type TypingOptions = {
  /**
   * The caret after each change while the editor has the focus and nothing is selected or
   * composed (at most 24 characters of its line before it); null otherwise. For the `:`
   * candidates.
   */
  onCaretText?: ((caret: CaretText | null) => void) | undefined;
  /** Sees each key before the editor's own keys; true when it took it. */
  onKey?: ((event: KeyboardEvent) => boolean) | undefined;
  /** ⌘⇧E or Ctrl+Shift+E: open the emoji picker. */
  onEmojiKey?: (() => void) | undefined;
};

/** The plugins giving `options` what they hear; they go before the editor's keymap. */
export function typingPlugins({ onCaretText, onKey, onEmojiKey }: TypingOptions): Plugin[] {
  const plugins = [
    new Plugin({
      props: {
        handleKeyDown: (_view, event) => onKey?.(event) ?? false,
        handleDOMEvents: {
          blur: () => {
            onCaretText?.(null);
            return false;
          },
        },
      },
      view: () => ({ update: (view) => onCaretText?.(caretText(view)) }),
    }),
  ];
  if (onEmojiKey)
    plugins.push(
      keymap({
        'Mod-Shift-e': () => {
          onEmojiKey();
          return true;
        },
      }),
    );
  return plugins;
}

function caretText(view: EditorView): CaretText | null {
  const { selection, doc } = view.state;
  if (!selection.empty || view.composing || !view.hasFocus()) return null;
  const { $head } = selection;
  const coords = view.coordsAtPos(selection.head);
  return {
    before: $head.parent.textBetween(0, $head.parentOffset).slice(-24),
    index: indexOf(doc, selection.head),
    left: coords.left,
    bottom: coords.bottom,
  };
}

/** The caret's box on screen, for a popover beside it. */
export function caretRect(view: EditorView): DOMRect {
  const coords = view.coordsAtPos(view.state.selection.head);
  return new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top);
}
