// The emojis this device picked last, newest first (markdown-formatting D11: "最近" stays on
// this device only).
const KEY = 'between-pages/emoji-recent';
const KEPT = 24;

export function recentEmojis(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((e): e is string => typeof e === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(emoji: string) {
  try {
    const kept = [emoji, ...recentEmojis().filter((e) => e !== emoji)].slice(0, KEPT);
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Without storage (private mode) nothing is remembered.
  }
}
