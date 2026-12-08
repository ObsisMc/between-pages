import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type RefObject,
  type TouchEvent,
} from 'react';
import { Bold, ChevronDown, Italic, Keyboard, List, ListTodo, Quote, Smile } from 'lucide-react';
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
/** The visual viewport less than this shorter than the window is no keyboard. */
const KEYBOARD_MIN = 100;

/** How high the emoji panel replacing the keyboard is: the keyboard's last height. */
export function keyboardHeight(): number {
  return lastKeyboard > KEYBOARD_MIN ? lastKeyboard : KEYBOARD_GUESS;
}

/**
 * The on-screen keyboard, by `visualViewport`: `up` while it is shorter than the window by
 * a keyboard, and `inset`, how far above the window's bottom the visible part ends, where
 * the bar sits. Scrolled with the keyboard up, iOS pans the visible part down the window,
 * so `inset` alone falls to 0 while the keyboard is still there.
 */
function useKeyboard(): { up: boolean; inset: number } {
  const [keyboard, setKeyboard] = useState({ up: false, inset: 0 });
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const height = window.innerHeight - viewport.height;
      const inset = Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height);
      if (height > KEYBOARD_MIN) lastKeyboard = height;
      setKeyboard((old) =>
        old.up === height > KEYBOARD_MIN && old.inset === inset
          ? old
          : { up: height > KEYBOARD_MIN, inset },
      );
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return keyboard;
}

const BUTTONS: { label: string; action: FormatAction; Icon: typeof Bold }[] = [
  { label: '粗体', action: { inline: 'strong' }, Icon: Bold },
  { label: '斜体', action: { inline: 'emphasis' }, Icon: Italic },
  { label: '列表', action: { block: { kind: 'bullet' } }, Icon: List },
  { label: '任务', action: { block: { kind: 'task' } }, Icon: ListTodo },
  { label: '引用', action: { block: { kind: 'quote' } }, Icon: Quote },
];

/** How long after a tap its own click may still arrive. */
const TAP_CLICK_MS = 1000;
let lastTap = -Infinity;
let touchStart: { x: number; y: number } | null = null;

/**
 * A button's press that keeps the editor's focus, and with it the keyboard, and the
 * selection: a finger's tap acts on `touchend`, cancelled so iOS neither moves the focus
 * nor clicks (a cancelled `pointerdown` does not keep it there); when the `touchend` cannot
 * be cancelled, the click that follows does not act again. A mouse acts on click, its
 * press cancelled for the same focus.
 */
function press(action: () => void) {
  const keep = (event: { preventDefault(): void }) => event.preventDefault();
  return {
    onPointerDown: keep,
    onMouseDown: keep,
    onTouchStart: (event: TouchEvent) => {
      const point = event.touches[0];
      touchStart =
        point && event.touches.length === 1 ? { x: point.clientX, y: point.clientY } : null;
    },
    onTouchEnd: (event: TouchEvent) => {
      const start = touchStart;
      const point = event.changedTouches[0];
      touchStart = null;
      if (!start || !point || Math.hypot(point.clientX - start.x, point.clientY - start.y) > 10)
        return;
      if (event.cancelable) event.preventDefault();
      lastTap = event.timeStamp;
      action();
    },
    onClick: (event: MouseEvent) => {
      if (event.timeStamp - lastTap < TAP_CLICK_MS) return;
      action();
    },
  };
}

/** This device's choice to show the whole bar instead of 「Aa」 (phone-toolbar-on-demand D1). */
const OPEN_KEY = 'between-pages:format-toolbar-open';

function storedOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1';
  } catch {
    // Storage unavailable: folded, the default.
    return false;
  }
}

function storeOpen(open: boolean) {
  try {
    if (open) localStorage.setItem(OPEN_KEY, '1');
    else localStorage.removeItem(OPEN_KEY);
  } catch {
    // Not remembered; this page still shows the choice.
  }
}

/** The caret's box, while it is in an editable text. */
function caretBox(): DOMRect | null {
  const selection = document.getSelection();
  const active = document.activeElement;
  if (!selection?.rangeCount || !(active instanceof HTMLElement) || !active.isContentEditable)
    return null;
  const range = selection.getRangeAt(0).cloneRange();
  range.collapse(false);
  const box = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return box.height ? box : null;
}

/**
 * Keeps the caret's line above `element` (D3). The keyboard and the bar cover the bottom
 * of the page, which the page does not make room for: room below the text while they show,
 * and when the caret moves, or the bar appears or changes, a caret line under them is
 * scrolled up. A caret further down, off the screen, is left where it is: the user
 * scrolled away from it. While the emoji panel is open, the panel's entry does both.
 */
function useCaretAbove(element: RefObject<HTMLElement | null>, mode: string, inset: number) {
  const covers = mode === 'folded' || mode === 'open';
  useEffect(() => {
    if (!covers) return;
    const body = document.body.style;
    const before = body.paddingBottom;
    const bar = element.current?.getBoundingClientRect().height ?? 0;
    body.paddingBottom = `${inset + bar + 16}px`;
    return () => {
      body.paddingBottom = before;
    };
  }, [element, covers, mode, inset]);
  useEffect(() => {
    if (!covers) return;
    const lift = () => {
      const caret = caretBox();
      const top = element.current?.getBoundingClientRect().top;
      if (!caret || top === undefined) return;
      if (caret.bottom > top && caret.top < window.innerHeight)
        window.scrollBy(0, caret.bottom - top + 8);
    };
    lift();
    document.addEventListener('selectionchange', lift);
    return () => document.removeEventListener('selectionchange', lift);
  }, [element, covers, mode]);
}

/**
 * The phone's format bar (markdown-formatting D6, phone-toolbar-on-demand): only while the
 * keyboard is up or the emoji panel takes its place, nothing otherwise. Folded it is one
 * round 「Aa」 at the right; open, a bar with bold, italic, list, task, quote and, at the
 * right, emoji and 收起 where 「Aa」 was; which one this device remembers. With the emoji
 * panel open the bar is open, without 收起. Its buttons never take the focus (`press`), so
 * the keyboard stays up and the selection stays where it was; the caret's line is kept
 * above it.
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
  const { up, inset } = useKeyboard();
  const [chosen, setChosen] = useState(storedOpen);
  const shown = useRef<HTMLDivElement>(null);
  const panel = above !== null && above !== undefined;
  const mode = panel ? 'panel' : !up ? 'none' : chosen ? 'open' : 'folded';
  useCaretAbove(shown, mode, inset);
  if (mode === 'none') return null;
  const choose = (open: boolean) => {
    setChosen(open);
    storeOpen(open);
  };
  const button = 'flex size-10 items-center justify-center rounded-lg text-ink active:bg-accent';
  if (mode === 'folded')
    return (
      <div ref={shown} className="format-toolbar fixed right-2 z-50" style={{ bottom: inset + 8 }}>
        <button
          type="button"
          aria-label="格式"
          aria-expanded="false"
          className="flex size-9 items-center justify-center rounded-full border border-line bg-paper font-sans text-sm font-semibold text-ink shadow-md active:bg-accent"
          {...press(() => choose(true))}
        >
          Aa
        </button>
      </div>
    );
  return (
    <div
      ref={shown}
      role="toolbar"
      aria-label="格式"
      className="format-toolbar fixed inset-x-0 z-50 flex items-center gap-1 border-t border-line bg-paper/95 px-2 py-1 font-sans backdrop-blur-sm"
      style={{ bottom: panel ? above : inset }}
    >
      {BUTTONS.map(({ label, action, Icon }) => (
        <button
          key={label}
          type="button"
          aria-label={label}
          className={button}
          {...press(() => onFormat(action))}
        >
          <Icon aria-hidden="true" className="size-5" />
        </button>
      ))}
      {emoji && (
        <button
          type="button"
          aria-label={emoji.open ? '键盘' : '表情'}
          disabled={emoji.disabled}
          className={cn('ml-auto', button, 'disabled:opacity-40')}
          {...press(() => {
            if (!emoji.disabled) emoji.toggle();
          })}
        >
          {emoji.open ? (
            <Keyboard aria-hidden="true" className="size-5" />
          ) : (
            <Smile aria-hidden="true" className="size-5" />
          )}
        </button>
      )}
      {!panel && (
        <>
          <span aria-hidden="true" className={cn('mx-0.5 h-6 w-px bg-line', !emoji && 'ml-auto')} />
          <button
            type="button"
            aria-label="收起"
            className={button}
            {...press(() => choose(false))}
          >
            <ChevronDown aria-hidden="true" className="size-5" />
          </button>
        </>
      )}
    </div>
  );
}
