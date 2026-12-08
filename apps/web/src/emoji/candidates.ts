import type { EmojiEntry } from './data.ts';

/** How many candidates show under the caret (D11: 6–8). */
export const CANDIDATES = 8;

/**
 * The emoji query the text before the caret ends with (markdown-formatting D11): `:` or
 * `：` and then up to 20 characters without a space or another colon; `from` is the colon's
 * index in `before`. An ASCII colon right after a letter or digit (`10:30`, `https:`) starts
 * none.
 */
export function emojiQuery(before: string): { from: number; query: string } | null {
  const match = /[:：]([^\s:：]{1,20})$/u.exec(before);
  if (!match) return null;
  if (before[match.index] === ':' && /[A-Za-z0-9]/.test(before[match.index - 1] ?? '')) return null;
  return { from: match.index, query: match[1]! };
}

/**
 * The emojis whose Chinese name, tags or English shortcodes hold `query`, best first: an
 * exact name, then a name or shortcode starting with it, then the rest in the data's order.
 */
export function searchEmojis(
  entries: readonly EmojiEntry[],
  query: string,
  limit = CANDIDATES,
): EmojiEntry[] {
  const q = query.toLowerCase();
  const scored: { entry: EmojiEntry; score: number; order: number }[] = [];
  entries.forEach((entry, order) => {
    let score = 0;
    if (entry.label === q) score = 100;
    else if (entry.label.startsWith(q)) score = 60;
    else if (entry.shortcodes.some((code) => code.startsWith(q))) score = 50;
    else if (entry.label.includes(q)) score = 40;
    else if (entry.tags.includes(q)) score = 30;
    else if (entry.tags.some((tag) => tag.includes(q))) score = 20;
    else if (entry.shortcodes.some((code) => code.includes(q))) score = 10;
    if (score) scored.push({ entry, score, order });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ entry }) => entry);
}
