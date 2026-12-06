import { describe, expect, it } from 'vitest';
import { emojiQuery, searchEmojis } from './candidates.ts';
import type { EmojiEntry } from './data.ts';

const entry = (emoji: string, label: string, tags: string[], shortcodes: string[]): EmojiEntry => ({
  emoji,
  label,
  tags,
  shortcodes,
});
const ENTRIES = [
  entry('🌇', '城市日落', ['日落', '黄昏'], ['city_sunset']),
  entry('🌅', '日出', ['日出', '早晨'], ['sunrise']),
  entry('🌄', '山间日出', ['日出', '山'], ['sunrise_over_mountains']),
  entry('😀', '嘿嘿', ['笑脸', '高兴'], ['grinning']),
];

describe('emoji candidates', () => {
  it('[adr:markdown-formatting#11] starts a query at a Chinese or ASCII colon, not inside a time or an address', () => {
    expect(emojiQuery('今天看了：日')).toEqual({ from: 4, query: '日' });
    expect(emojiQuery('wow :sun')).toEqual({ from: 4, query: 'sun' });
    expect(emojiQuery(':')).toBeNull();
    expect(emojiQuery('：日 落')).toBeNull();
    expect(emojiQuery('10:30')).toBeNull();
    expect(emojiQuery('https://x')).toBeNull();
  });

  it('[adr:markdown-formatting#11] finds emojis by Chinese name, tag or English shortcode, best first', () => {
    expect(searchEmojis(ENTRIES, '日出').map((e) => e.emoji)).toEqual(['🌅', '🌄']);
    expect(searchEmojis(ENTRIES, '日落').map((e) => e.emoji)).toEqual(['🌇']);
    expect(searchEmojis(ENTRIES, 'SUNR').map((e) => e.emoji)).toEqual(['🌅', '🌄']);
    expect(searchEmojis(ENTRIES, '高兴').map((e) => e.emoji)).toEqual(['😀']);
    expect(searchEmojis(ENTRIES, '日', 2)).toHaveLength(2);
    expect(searchEmojis(ENTRIES, '下雨')).toEqual([]);
  });
});
