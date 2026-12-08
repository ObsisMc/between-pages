import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { EmojiPanel, EmojiPopover } from '../emoji/index.ts';
import { keyboardHeight } from './FormatToolbar.tsx';

/** What the emoji entry needs of an editor: both the diary's and a field's have it. */
export type EmojiTarget = {
  /** Puts the emoji at the selection, as typing it would. */
  insert(emoji: string): void;
  focus(): void;
  blur(): void;
};

/**
 * Where the emoji picker opens for one editor (markdown-formatting D11): on a computer a
 * popover beside `at()` (the caret, or the field's button), from a button or ⌘⇧E; on a
 * phone the panel that takes the keyboard's place, toggled from the format bar, which
 * then sits on the panel.
 */
export function useEmojiEntry(
  target: () => EmojiTarget | null,
  at: () => DOMRect | null,
): {
  /** Opens the popover (a computer). */
  open(): void;
  /** The format bar's emoji button (a phone). */
  toolbar: { open: boolean; toggle(): void };
  /** Closes the panel: the editor took the focus back, and with it the keyboard. */
  closePanel(): void;
  /** While the panel is open, how high it is: the format bar sits on it. */
  panelHeight: number | null;
  element: ReactNode;
} {
  const [popover, setPopover] = useState(false);
  const [panel, setPanel] = useState<number | null>(null);
  const insert = useCallback((emoji: string) => target()?.insert(emoji), [target]);
  const toggle = useCallback(() => {
    if (panel !== null) {
      setPanel(null);
      target()?.focus();
    } else {
      setPanel(keyboardHeight());
      target()?.blur();
    }
  }, [panel, target]);
  // A press anywhere but the panel and the bar puts the panel away.
  useEffect(() => {
    if (panel === null) return;
    const outside = (event: PointerEvent) => {
      if (!(event.target as Element).closest?.('.emoji-panel, .format-toolbar')) setPanel(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [panel]);
  // The panel and the bar cover the bottom of the page where the keyboard was, which the
  // page does not make room for: room below the text, and the caret scrolled above them,
  // so the emojis picked are seen going in.
  useEffect(() => {
    if (panel === null) return;
    const bar = document.querySelector('.format-toolbar')?.getBoundingClientRect().height ?? 0;
    const covered = panel + bar;
    const body = document.body.style;
    const before = body.paddingBottom;
    body.paddingBottom = `${covered}px`;
    const caret = at();
    const room = window.innerHeight - covered;
    if (caret && caret.bottom > room) window.scrollBy(0, caret.bottom - room + 16);
    return () => {
      body.paddingBottom = before;
    };
  }, [panel, at]);
  return {
    open: () => setPopover(true),
    closePanel: () => setPanel(null),
    toolbar: { open: panel !== null, toggle },
    panelHeight: panel,
    element: (
      <>
        <EmojiPopover
          open={popover}
          onOpenChange={setPopover}
          at={at}
          onPick={insert}
          onClosed={() => target()?.focus()}
        />
        {panel !== null && <EmojiPanel height={panel} onPick={insert} />}
      </>
    ),
  };
}
