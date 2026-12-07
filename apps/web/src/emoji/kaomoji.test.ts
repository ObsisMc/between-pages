import { describe, expect, it } from 'vitest';
import { markup } from '@between-pages/markup';
import { KAOMOJI } from './kaomoji.ts';

const all = KAOMOJI.flatMap((group) => group.items);

describe('KAOMOJI', () => {
  it('holds no character Markdown or the colon candidates read', () => {
    expect(all.filter((text) => /[*_~`\\[\]<>#|&:：]/.test(text))).toEqual([]);
  });

  it('never makes a format, alone on a line, side by side or among words', () => {
    const text = [...all, all.join(''), all.join(' 和 '), `今天${all.join('，')}好`].join('\n');
    const found = markup(text);
    expect(found.lines.filter((line) => line.block)).toEqual([]);
    expect(found.inlines).toEqual([]);
  });

  it('lists each kaomoji once', () => {
    expect(new Set(all).size).toBe(all.length);
  });
});
