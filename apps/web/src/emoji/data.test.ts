import { describe, expect, it } from 'vitest';
import { emojisOf } from './data.ts';

describe('emojisOf', () => {
  it('shapes emojibase-data for the picker and the candidates, without the component group', () => {
    const { picker, entries } = emojisOf(
      [
        { emoji: '😀', label: '嘿嘿', hexcode: '1F600', group: 0, version: 1, tags: ['笑脸'] },
        { emoji: '🏻', label: '较浅肤色', hexcode: '1F3FB', group: 2, version: 2 },
        { emoji: '🇦', label: '区域指标 A', hexcode: '1F1E6', version: 0 },
        {
          emoji: '👍',
          label: '拇指向上',
          hexcode: '1F44D',
          group: 1,
          version: 0.6,
          skins: [
            { emoji: '👍🏻', tone: 1 },
            { emoji: '👍🏿', tone: 5 },
            { emoji: '🧑🏻‍🤝‍🧑🏿', tone: [1, 5] },
          ],
        },
      ],
      {
        groups: [
          { key: 'smileys-emotion', message: '笑脸与情感', order: 0 },
          { key: 'people-body', message: '人与身体', order: 1 },
          { key: 'component', message: '组件', order: 2 },
        ],
        skinTones: [{ key: 'light', message: '较浅肤色' }],
      },
      { '1F600': 'grinning', '1F44D': ['+1', 'thumbsup'] },
    );
    expect(picker.categories).toEqual([
      { index: 0, label: '笑脸与情感' },
      { index: 1, label: '人与身体' },
    ]);
    expect(picker.emojis.map((e) => e.emoji)).toEqual(['😀', '👍']);
    expect(picker.emojis[1]!.skins).toEqual({ light: '👍🏻', dark: '👍🏿' });
    expect(entries).toEqual([
      { emoji: '😀', label: '嘿嘿', tags: ['笑脸'], shortcodes: ['grinning'] },
      { emoji: '👍', label: '拇指向上', tags: [], shortcodes: ['+1', 'thumbsup'] },
    ]);
  });
});
