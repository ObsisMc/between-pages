import { useEffect, useRef, useState, type ReactNode } from 'react';
import { EmojiPicker as Picker } from 'frimousse';
import {
  Apple,
  Flag,
  Hand,
  Heart,
  Lightbulb,
  PawPrint,
  Plane,
  ScanFace,
  Smile,
  Volleyball,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../ui/index.ts';
import { loadEmojis, type Emojis } from './data.ts';
import { KAOMOJI } from './kaomoji.ts';
import { recentEmojis, rememberEmoji } from './recent.ts';

const resolve = () => loadEmojis().then((emojis) => emojis.picker);

/** frimousse's row width, which the category offsets below count rows by. */
const COLUMNS = 8;

/**
 * Each emojibase group's tab, by its order (2, the skin-tone components, is never shown):
 * outline icons like the kaomoji tab's, not emojis, so the row reads as one set.
 */
const ICONS: Record<number, LucideIcon> = {
  0: Smile,
  1: Hand,
  3: PawPrint,
  4: Apple,
  5: Plane,
  6: Volleyball,
  7: Lightbulb,
  8: Heart,
  9: Flag,
};

const KAOMOJI_TEXTS = new Set(KAOMOJI.flatMap((group) => group.items));

/** A button that never takes the focus from the text it adds to. */
function Keep({
  label,
  className,
  onClick,
  pressed,
  children,
}: {
  label: string;
  className: string;
  onClick(): void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      aria-pressed={pressed}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * The emoji picker (markdown-formatting D11): a search box, a row of category tabs and
 * "颜文字", "最近" (this device's picks that it can still show) and then the emojis by group
 * in Chinese, or the kaomoji by mood. A tab scrolls to its group and is marked while the
 * list shows it; while searching the tabs give way to the results. A pick goes to `onPick`
 * and stays open, so several can be added in a row. Its buttons never take the focus from
 * the text.
 */
export function EmojiPicker({
  onPick,
  className,
}: {
  onPick(emoji: string): void;
  className?: string;
}) {
  const [data, setData] = useState<Emojis>();
  const [recent, setRecent] = useState(recentEmojis);
  const [query, setQuery] = useState('');
  const [kaomoji, setKaomoji] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void loadEmojis().then((loaded) => live && setData(loaded));
    return () => {
      live = false;
    };
  }, []);

  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    setRecent(recentEmojis());
    onPick(emoji);
  };

  const categories = data?.picker.categories ?? [];
  /** Where each category's header starts in the list, as frimousse lays it out. */
  const tops = () => {
    const style = root.current?.style;
    const row = parseFloat(style?.getPropertyValue('--frimousse-row-height') ?? '') || 0;
    const header =
      parseFloat(style?.getPropertyValue('--frimousse-category-header-height') ?? '') || 0;
    let rows = 0;
    return categories.map((category, at) => {
      const top = at * header + rows * row;
      const count = data!.picker.emojis.filter((e) => e.category === category.index).length;
      rows += Math.ceil(count / COLUMNS);
      return top;
    });
  };
  const goTo = (at: number) => {
    setKaomoji(false);
    setActive(at);
    // After a switch back from the kaomoji the list is shown again before it can scroll.
    requestAnimationFrame(() => viewport.current?.scrollTo({ top: tops()[at] ?? 0 }));
  };
  const follow = () => {
    const top = (viewport.current?.scrollTop ?? 0) + 1;
    const at = tops().findLastIndex((start) => start <= top);
    setActive(Math.max(0, at));
  };

  const searching = query.trim() !== '';
  const shownRecent = data ? recent.filter((emoji) => data.known.has(emoji)).slice(0, 16) : [];
  const moods = KAOMOJI.map((group) => ({
    ...group,
    items: searching
      ? group.items.filter(
          (text) =>
            text.includes(query.trim()) ||
            [group.label, ...group.tags, '颜文字'].some((tag) => tag.includes(query.trim())),
        )
      : group.items,
  })).filter((group) => group.items.length > 0);

  return (
    <Picker.Root
      ref={root}
      locale="zh"
      resolveEmojiData={resolve}
      columns={COLUMNS}
      onEmojiSelect={({ emoji }) => pick(emoji)}
      className={cn('emoji-picker flex h-80 w-full flex-col font-sans', className)}
    >
      <Picker.Search
        placeholder={kaomoji ? '搜索颜文字' : '搜索表情'}
        aria-label={kaomoji ? '搜索颜文字' : '搜索表情'}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="mx-2 mt-2 h-9 shrink-0 rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {data && (
        <div
          role="group"
          aria-label="分类"
          className="flex shrink-0 items-center gap-0.5 overflow-x-auto px-2 pt-2"
        >
          {!searching &&
            categories.map((category, at) => {
              const Icon = ICONS[category.index] ?? Smile;
              return (
                <Keep
                  key={category.index}
                  label={category.label}
                  pressed={!kaomoji && active === at}
                  className="emoji-tab"
                  onClick={() => goTo(at)}
                >
                  <Icon className="size-4" aria-hidden />
                </Keep>
              );
            })}
          <Keep
            label="颜文字"
            pressed={kaomoji}
            className={cn('emoji-tab', searching && 'ml-auto flex-none')}
            onClick={() => setKaomoji((shown) => !shown)}
          >
            <ScanFace className="size-4" aria-hidden />
          </Keep>
        </div>
      )}
      {shownRecent.length > 0 && !searching && (
        <div className="shrink-0 px-2 pt-2" role="group" aria-label="最近">
          <p className="px-1 pb-1 text-xs text-ink-soft">最近</p>
          <div className="flex max-h-[4.5rem] flex-wrap overflow-hidden">
            {shownRecent.map((emoji) => (
              <Keep
                key={emoji}
                label={emoji}
                className={KAOMOJI_TEXTS.has(emoji) ? 'kaomoji-cell' : 'emoji-cell'}
                onClick={() => pick(emoji)}
              >
                {emoji}
              </Keep>
            ))}
          </div>
        </div>
      )}
      {kaomoji && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" role="group" aria-label="颜文字">
          {moods.length === 0 && (
            <p className="flex h-full items-center justify-center text-sm text-ink-soft">
              没有找到
            </p>
          )}
          {moods.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p className="px-1 pt-2 pb-1 text-xs text-ink-soft">{group.label}</p>
              <div className="flex flex-wrap gap-1">
                {group.items.map((text) => (
                  <Keep key={text} label={text} className="kaomoji-cell" onClick={() => pick(text)}>
                    {text}
                  </Keep>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      <Picker.Viewport
        ref={viewport}
        onScroll={follow}
        className={cn('relative min-h-0 flex-1 outline-none', kaomoji && 'hidden')}
      >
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
