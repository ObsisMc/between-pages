import type { EmojiData } from 'frimousse';
import { KAOMOJI } from './kaomoji.ts';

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

/**
 * `picker` is frimousse's data, `entries` what the `:` candidates search (emojis, then
 * kaomoji), `known` every emoji, skin tone and kaomoji this device can show, which "最近"
 * keeps to.
 */
export type Emojis = { picker: EmojiData; entries: EmojiEntry[]; known: ReadonlySet<string> };

/** Whether this device draws `emoji` as one color glyph. */
export type Draws = (emoji: string) => boolean;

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
      canvasDraws(),
    ),
  );
  loading.catch(() => (loading = undefined));
  return loading;
}
let loading: Promise<Emojis> | undefined;

/**
 * The picker's data and the search entries, as frimousse's own loader would shape them,
 * without the emojis of a version newer than this device's emoji font draws: frimousse
 * leaves them out only for the data it fetches itself, and a font without them shows an
 * empty box.
 */
export function emojisOf(
  data: Source[],
  messages: Messages,
  shortcodes: Shortcodes,
  draws: Draws,
): Emojis {
  const groups = messages.groups.filter((group) => group.key !== 'component');
  const newest = newestDrawn(data, draws);
  const shown = data.filter(
    (emoji) =>
      emoji.group !== undefined &&
      groups.some((group) => group.order === emoji.group) &&
      emoji.version <= newest,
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
  const entries: EmojiEntry[] = shown.map((emoji) => ({
    emoji: emoji.emoji,
    label: emoji.label,
    tags: emoji.tags ?? [],
    shortcodes: [shortcodes[emoji.hexcode] ?? []].flat(),
  }));
  for (const group of KAOMOJI) {
    for (const text of group.items) {
      entries.push({
        emoji: text,
        label: group.label,
        tags: [...group.tags, '颜文字'],
        shortcodes: [],
      });
    }
  }
  const known = new Set(entries.map((entry) => entry.emoji));
  for (const emoji of shown) for (const skin of emoji.skins ?? []) known.add(skin.emoji);
  return { picker, entries, known };
}

/**
 * The newest emoji version whose first emoji this device draws, as frimousse decides it for
 * the data it fetches; every version when it draws none of them (no color emoji font to
 * judge by).
 */
function newestDrawn(data: Source[], draws: Draws): number {
  const first = new Map<number, string>();
  for (const emoji of data) if (!first.has(emoji.version)) first.set(emoji.version, emoji.emoji);
  const versions = [...first.keys()].sort((a, b) => b - a);
  return versions.find((version) => draws(first.get(version)!)) ?? versions[0] ?? 0;
}

const SIZE = 20;
const FONT =
  "'Apple Color Emoji', 'Noto Color Emoji', 'Twemoji Mozilla', 'Android Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', sans-serif";

/**
 * Draws on a canvas twice in two colors: a color emoji keeps its own pixels, a missing one
 * (a box, or a fallback symbol) takes the fill color, and an unknown sequence draws as its
 * parts, wider than one emoji. Without a canvas everything counts as drawn.
 */
export function canvasDraws(): Draws {
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  } catch {
    // No canvas: nothing can be judged.
  }
  if (!context) return () => true;
  const canvas = context;
  canvas.canvas.width = SIZE;
  canvas.canvas.height = SIZE;
  canvas.font = `${SIZE / 2}px ${FONT}`;
  canvas.textBaseline = 'top';
  const pixels = (emoji: string, color: string) => {
    canvas.clearRect(0, 0, SIZE, SIZE);
    canvas.fillStyle = color;
    canvas.fillText(emoji, 0, 0);
    return canvas.getImageData(0, 0, SIZE, SIZE).data;
  };
  return (emoji) => {
    if (canvas.measureText(emoji).width >= SIZE) return false;
    const blue = pixels(emoji, '#00f');
    const red = pixels(emoji, '#f00');
    let painted = false;
    for (let i = 0; i < blue.length; i += 4) {
      if (blue[i] !== red[i] || blue[i + 1] !== red[i + 1] || blue[i + 2] !== red[i + 2])
        return false;
      if (blue[i + 3]) painted = true;
    }
    return painted;
  };
}
