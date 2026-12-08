import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Smile } from 'lucide-react';
import { createMarkdownEditor, type MarkdownEditor } from '../editor-binding/index.ts';
import { EmojiPicker, useEmojiCandidates } from '../emoji/index.ts';
import { cn } from '../ui/index.ts';
import { useEmojiEntry, type EmojiTarget } from './emoji-entry.tsx';
import { useCoarsePointer } from './FormatToolbar.tsx';

/**
 * A multi-line Markdown field for a short text kept as a string: a gift card, a wish's or
 * an anniversary's note (markdown-formatting D11). It writes like the diary editor;
 * `value` and `onChange` work as an input's. On a phone it has no format bar, and its
 * emoji button opens the picker right under the field, the keyboard put away, so the
 * field stays in sight (phone-toolbar-on-demand D4).
 */
export function MarkdownField({
  value,
  onChange,
  label,
  maxLength,
  placeholder,
  className,
}: {
  value: string;
  onChange(value: string): void;
  /** The caption above the field, also its accessible name. */
  label: string;
  maxLength: number;
  placeholder?: string;
  className?: string;
}) {
  const place = useRef<HTMLDivElement>(null);
  const editor = useRef<MarkdownEditor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);
  const coarse = useCoarsePointer();
  const target = useCallback(
    (): EmojiTarget | null =>
      editor.current && {
        insert: (emoji) => editor.current?.insert(emoji),
        focus: () => editor.current?.view.focus(),
        blur: () => (editor.current?.view.dom as HTMLElement | undefined)?.blur(),
      },
    [],
  );
  const entry = useEmojiEntry(
    target,
    useCallback(() => button.current?.getBoundingClientRect() ?? null, []),
  );
  const candidates = useEmojiCandidates((emoji, from) => editor.current?.insert(emoji, from));
  // The editor is made once and calls these; they reach the latest props and state.
  const latest = useRef({ onChange, open: entry.open, candidates });
  useLayoutEffect(() => {
    latest.current = { onChange, open: entry.open, candidates };
  });

  useEffect(() => {
    const created = createMarkdownEditor(place.current!, {
      value,
      onChange: (text) => latest.current.onChange(text),
      label,
      maxLength,
      placeholder,
      onCaretText: (caret) => latest.current.candidates.caret(caret),
      onKey: (event) => latest.current.candidates.key(event),
      onEmojiKey: () => latest.current.open(),
    });
    editor.current = created;
    return () => {
      created.destroy();
      editor.current = null;
    };
    // The editor is made once; a new value from outside reaches it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => editor.current?.setText(value), [value]);

  // The picker under the field comes into sight with it; a press outside both puts it away.
  useEffect(() => {
    if (!picking) return;
    group.current?.scrollIntoView({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!group.current?.contains(event.target as Node)) setPicking(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [picking]);

  const togglePicker = () => {
    if (picking) {
      setPicking(false);
      editor.current?.view.focus();
    } else {
      setPicking(true);
      (editor.current?.view.dom as HTMLElement | undefined)?.blur();
    }
  };

  // A caption, not a `<label>`: a label passes its clicks on to the field's first button.
  return (
    <div ref={group} className={cn('grid gap-1.5 text-sm text-ink-soft', className)}>
      <span onClick={() => editor.current?.view.focus()}>{label}</span>
      <div
        className="markdown-field relative w-full min-w-0 rounded-xl border border-input bg-background px-3 py-2 pr-10 font-sans text-base leading-relaxed text-foreground focus-within:ring-2 focus-within:ring-ring"
        onFocus={(event) => {
          if ((event.target as Node) !== button.current) setPicking(false);
        }}
      >
        <div ref={place} />
        <button
          ref={button}
          type="button"
          aria-label="插入表情"
          aria-expanded={coarse ? picking : undefined}
          title="插入表情（⌘⇧E）"
          className="absolute right-2 bottom-2 flex size-7 items-center justify-center rounded-md text-ink-soft hover:bg-accent"
          onPointerDown={(event) => event.preventDefault()}
          onClick={coarse ? togglePicker : entry.open}
        >
          <Smile aria-hidden="true" className="size-4" />
        </button>
        {entry.element}
        {candidates.list}
      </div>
      {picking && (
        <div
          role="dialog"
          aria-label="表情"
          className="h-64 overflow-hidden rounded-xl border border-line bg-paper"
        >
          <EmojiPicker onPick={(emoji) => editor.current?.insert(emoji)} className="h-full" />
        </div>
      )}
    </div>
  );
}
