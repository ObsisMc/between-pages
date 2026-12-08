import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../ui/index.ts';
import { emojiQuery, searchEmojis } from './candidates.ts';
import { loadEmojis, type EmojiEntry, type Emojis } from './data.ts';
import { rememberEmoji } from './recent.ts';

/** The text before an editor's caret in its line, the caret's text index and its place on screen. */
export type CaretText = { before: string; index: number; left: number; bottom: number };

type Found = { list: EmojiEntry[]; from: number; left: number; top: number; active: number };

/**
 * The `:` / `：` candidates under the caret (markdown-formatting D11). The editor tells
 * `caret` where its caret is after each change and offers `key` each key first; a pick
 * calls `insert(emoji, from)`, which replaces the colon and the query from text index
 * `from` with the emoji. ↑↓ choose, Enter or Tab insert, Esc closes until the next colon;
 * a finger taps. Nothing matching, or a space typed, and they are gone.
 */
export function useEmojiCandidates(insert: (emoji: string, from: number) => void): {
  caret(caret: CaretText | null): void;
  key(event: KeyboardEvent): boolean;
  list: ReactNode;
} {
  const [found, setFoundState] = useState<Found | null>(null);
  const current = useRef<Found | null>(null);
  const setFound = (next: Found | null) => {
    current.current = next;
    setFoundState(next);
  };
  const emojis = useRef<Emojis | null>(null);
  const dismissed = useRef<number | null>(null);
  const asked = useRef(0);
  const inserting = useRef(insert);
  useLayoutEffect(() => {
    inserting.current = insert;
  });

  const caret = useCallback((at: CaretText | null) => {
    const query = at && emojiQuery(at.before);
    const ask = ++asked.current;
    if (!at || !query) {
      dismissed.current = null;
      return setFound(null);
    }
    const from = at.index - at.before.length + query.from;
    if (dismissed.current === from) return setFound(null);
    const show = (data: Emojis) => {
      if (ask !== asked.current) return;
      const list = searchEmojis(data.entries, query.query);
      setFound(list.length ? { list, from, left: at.left, top: at.bottom + 4, active: 0 } : null);
    };
    if (emojis.current) show(emojis.current);
    else
      void loadEmojis().then((data) => {
        emojis.current = data;
        show(data);
      });
  }, []);

  const pick = useCallback((emoji: string) => {
    const shown = current.current;
    if (!shown) return;
    setFound(null);
    rememberEmoji(emoji);
    inserting.current(emoji, shown.from);
  }, []);

  const key = useCallback(
    (event: KeyboardEvent) => {
      const shown = current.current;
      if (!shown || event.isComposing) return false;
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step) {
        const active = (shown.active + step + shown.list.length) % shown.list.length;
        setFound({ ...shown, active });
        return true;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        pick(shown.list[shown.active]!.emoji);
        return true;
      }
      if (event.key === 'Escape') {
        dismissed.current = shown.from;
        setFound(null);
        return true;
      }
      return false;
    },
    [pick],
  );

  const list =
    found &&
    createPortal(
      <ul
        role="listbox"
        aria-label="表情候选"
        className="emoji-candidates fixed z-50 flex flex-col rounded-xl border border-line bg-paper py-1 font-sans text-sm shadow-md"
        style={{ left: found.left, top: found.top }}
      >
        {found.list.map((entry, i) => (
          <li
            key={entry.emoji}
            role="option"
            aria-selected={i === found.active}
            className={cn(
              'flex cursor-pointer items-center gap-2 px-3 py-1',
              i === found.active && 'bg-accent',
            )}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => pick(entry.emoji)}
          >
            <span className="text-lg">{entry.emoji}</span>
            <span className="text-ink-soft">{entry.label}</span>
          </li>
        ))}
      </ul>,
      document.body,
    );
  return { caret, key, list };
}
