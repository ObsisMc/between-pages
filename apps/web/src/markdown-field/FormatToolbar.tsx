import { useEffect, useState, useSyncExternalStore } from 'react';
import { Bold, Italic, Keyboard, List, ListTodo, Quote, Smile } from 'lucide-react';
import type { FormatAction } from '../editor-binding/index.ts';
import { cn } from '../ui/index.ts';

const COARSE = '(pointer: coarse)';

/** Whether the main pointer is a finger: the toolbar is for phones only (markdown-formatting D6). */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = globalThis.matchMedia?.(COARSE);
      query?.addEventListener('change', changed);
      return () => query?.removeEventListener('change', changed);
    },
    // Without matchMedia (jsdom) the pointer counts as a mouse.
    () => globalThis.matchMedia?.(COARSE).matches ?? false,
  );
}

// The keyboard's last height seen, which the emoji panel takes over (D11).
let lastKeyboard = 0;
const KEYBOARD_GUESS = 300;

/** How high the emoji panel replacing the keyboard is: the keyboard's last height. */
export function keyboardHeight(): number {
  return lastKeyboard > 100 ? lastKeyboard : KEYBOARD_GUESS;
}

/** How far the on-screen keyboard reaches up from the window's bottom, by `visualViewport`. */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height);
      if (inset > 100) lastKeyboard = inset;
      setInset(inset);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
}

const BUTTONS: { label: string; action: FormatAction; Icon: typeof Bold }[] = [
  { label: '粗体', action: { inline: 'strong' }, Icon: Bold },
  { label: '斜体', action: { inline: 'emphasis' }, Icon: Italic },
  { label: '列表', action: { block: { kind: 'bullet' } }, Icon: List },
  { label: '任务', action: { block: { kind: 'task' } }, Icon: ListTodo },
  { label: '引用', action: { block: { kind: 'quote' } }, Icon: Quote },
];

/**
 * The bar over the phone keyboard while writing (D6): bold, italic, list, task, quote and,
 * at the right, emoji. Its buttons never take the focus, so the keyboard stays up and the
 * selection stays where it was.
 */
export function FormatToolbar({
  onFormat,
  emoji,
  above,
}: {
  onFormat(action: FormatAction): void;
  /** The emoji panel's height while it is open in the keyboard's place: the bar sits on it. */
  above?: number | null | undefined;
  /** The emoji panel's toggle; `open` shows the keyboard button that brings the keyboard back. */
  emoji?: { open: boolean; toggle(): void; disabled?: boolean } | undefined;
}) {
  const inset = useKeyboardInset();
  return (
    <div
      role="toolbar"
      aria-label="格式"
      className="format-toolbar fixed inset-x-0 z-50 flex items-center gap-1 border-t border-line bg-paper/95 px-2 py-1 font-sans backdrop-blur-sm"
      style={{ bottom: above ?? inset }}
    >
      {BUTTONS.map(({ label, action, Icon }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          className="flex size-10 items-center justify-center rounded-lg text-ink active:bg-accent"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onFormat(action)}
        >
          <Icon aria-hidden="true" className="size-5" />
        </button>
      ))}
      {emoji && (
        <button
          type="button"
          aria-label={emoji.open ? '键盘' : '表情'}
          disabled={emoji.disabled}
          className={cn(
            'ml-auto flex size-10 items-center justify-center rounded-lg text-ink active:bg-accent',
            'disabled:opacity-40',
          )}
          onPointerDown={(event) => event.preventDefault()}
          onClick={emoji.toggle}
        >
          {emoji.open ? (
            <Keyboard aria-hidden="true" className="size-5" />
          ) : (
            <Smile aria-hidden="true" className="size-5" />
          )}
        </button>
      )}
    </div>
  );
}
