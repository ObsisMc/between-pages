import type { EmojiData } from 'frimousse';

// The parts of emojibase-data's datasets read here (its own types need the `emojibase`
// package).
type Source = {
  emoji: string;
  label: string;
  hexcode: string;
  group?: number;
  version: number;
  tags?: string[];
  skins?: { emoji: string; tone?: number | number[] }[];
};
type Messages = {
  groups: { key: string; message: string; order: number }[];
  skinTones: { key: string; message: string }[];
};
type Shortcodes = Record<string, string | string[]>;

/** One emoji as the `:` candidates search it: its Chinese name and tags, English shortcodes. */
export type EmojiEntry = { emoji: string; label: string; tags: string[]; shortcodes: string[] };

export type Emojis = { picker: EmojiData; entries: EmojiEntry[] };

const TONES = ['light', 'medium-light', 'medium', 'medium-dark', 'dark'] as const;

/**
 * The Chinese emoji data (markdown-formatting D11, invariant 11): emojibase-data bundled as
 * the app's own chunks, which the worker precaches with the page files, so it is never
 * fetched from anyone else and opens offline. Loaded once, on first use.
 */
export function loadEmojis(): Promise<Emojis> {
  loading ??= Promise.all([
    import('emojibase-data/zh/data.json'),
    import('emojibase-data/zh/messages.json'),
    import('emojibase-data/en/shortcodes/github.json'),
  ]).then(([data, messages, shortcodes]) =>
    emojisOf(
      data.default as unknown as Source[],
      messages.default as unknown as Messages,
      shortcodes.default as unknown as Shortcodes,
    ),
  );
  loading.catch(() => (loading = undefined));
  return loading;
}
let loading: Promise<Emojis> | undefined;

/** The picker's data and the search entries, as frimousse's own loader would shape them. */
export function emojisOf(data: Source[], messages: Messages, shortcodes: Shortcodes): Emojis {
  const groups = messages.groups.filter((group) => group.key !== 'component');
  const shown = data.filter(
    (emoji) => emoji.group !== undefined && groups.some((group) => group.order === emoji.group),
  );
  const skinTones = Object.fromEntries(
    messages.skinTones.map((tone) => [tone.key, tone.message]),
  ) as EmojiData['skinTones'];
  const picker: EmojiData = {
    locale: 'zh',
    categories: groups.map((group) => ({ index: group.order, label: group.message })),
    skinTones,
    emojis: shown.map((emoji) => {
      const tones = emoji.skins?.filter((skin) => typeof skin.tone === 'number');
      return {
        emoji: emoji.emoji,
        category: emoji.group!,
        label: emoji.label,
        version: emoji.version,
        tags: emoji.tags ?? [],
        skins: tones?.length
          ? (Object.fromEntries(
              tones.map((skin) => [TONES[(skin.tone as number) - 1], skin.emoji]),
            ) as EmojiData['emojis'][number]['skins'])
          : undefined,
      };
    }),
  };
  const entries = shown.map((emoji) => ({
    emoji: emoji.emoji,
    label: emoji.label,
    tags: emoji.tags ?? [],
    shortcodes: [shortcodes[emoji.hexcode] ?? []].flat(),
  }));
  return { picker, entries };
}
