import { useMemo } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/index.ts';
import { EmojiPicker } from './EmojiPicker.tsx';

/**
 * The picker on a computer (markdown-formatting D11), beside the box `at` gives when it
 * opens: the caret in the text, or the field's button. Its search box takes the focus;
 * closing it gives the focus back through `onClosed`.
 */
export function EmojiPopover({
  open,
  onOpenChange,
  at,
  onPick,
  onClosed,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  at: () => DOMRect | null;
  onPick(emoji: string): void;
  onClosed?: () => void;
}) {
  const anchor = useMemo(
    () => ({ current: { getBoundingClientRect: () => at() ?? new DOMRect() } }),
    [at],
  );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        aria-label="表情"
        className="w-80 p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed?.();
        }}
      >
        <EmojiPicker onPick={onPick} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * The phone's panel in the keyboard's place (D11), `height` high, the same as the keyboard
 * it replaces; a tap adds one emoji and it stays open.
 */
export function EmojiPanel({ height, onPick }: { height: number; onPick(emoji: string): void }) {
  return (
    <div
      role="dialog"
      aria-label="表情"
      className="emoji-panel fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper"
      style={{ height }}
    >
      <EmojiPicker onPick={onPick} className="h-full" />
    </div>
  );
}
