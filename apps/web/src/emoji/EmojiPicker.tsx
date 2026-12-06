import { useState } from 'react';
import { EmojiPicker as Picker } from 'frimousse';
import { cn } from '../ui/index.ts';
import { loadEmojis } from './data.ts';
import { recentEmojis, rememberEmoji } from './recent.ts';

const resolve = () => loadEmojis().then((emojis) => emojis.picker);

/**
 * The emoji picker (markdown-formatting D11): a search box, then "最近" (this device's
 * picks) and the emojis by group, in Chinese. A pick goes to `onPick` and stays open, so
 * several can be added in a row. Its buttons never take the focus from the text.
 */
export function EmojiPicker({
  onPick,
  className,
}: {
  onPick(emoji: string): void;
  className?: string;
}) {
  const [recent, setRecent] = useState(recentEmojis);
  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    setRecent(recentEmojis());
    onPick(emoji);
  };
  return (
    <Picker.Root
      locale="zh"
      resolveEmojiData={resolve}
      columns={8}
      onEmojiSelect={({ emoji }) => pick(emoji)}
      className={cn('emoji-picker flex h-80 w-full flex-col font-sans', className)}
    >
      <Picker.Search
        placeholder="搜索表情"
        aria-label="搜索表情"
        className="mx-2 mt-2 h-9 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {recent.length > 0 && (
        <div className="px-2 pt-2" role="group" aria-label="最近">
          <p className="px-1 pb-1 text-xs text-ink-soft">最近</p>
          <div className="flex flex-wrap">
            {recent.slice(0, 16).map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="emoji-cell"
                aria-label={emoji}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => pick(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}
      <Picker.Viewport className="relative min-h-0 flex-1 outline-none">
        <Picker.Loading className="flex h-full items-center justify-center text-sm text-ink-soft">
          正在载入…
        </Picker.Loading>
        <Picker.Empty className="flex h-full items-center justify-center text-sm text-ink-soft">
          没有找到
        </Picker.Empty>
        <Picker.List
          className="select-none pb-2"
          components={{
            CategoryHeader: ({ category, ...props }) => (
              <div {...props} className="bg-paper px-3 pt-2 pb-1 text-xs text-ink-soft">
                {category.label}
              </div>
            ),
            Row: ({ children, ...props }) => (
              <div {...props} className="px-2">
                {children}
              </div>
            ),
            Emoji: ({ emoji, ...props }) => (
              <button {...props} className="emoji-cell">
                {emoji.emoji}
              </button>
            ),
          }}
        />
      </Picker.Viewport>
    </Picker.Root>
  );
}
