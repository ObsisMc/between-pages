import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { appendMarkdown, emptyParts, type Rgb } from './markdown-doc.ts';
import { renderDay } from './render.ts';
import { renderAnniversaries } from './render-together.ts';

// Markdown in the readable copy (markdown-formatting D10): every row of its table, markers
// that do not take effect as written, and the authors' colors kept.

const A: Rgb = [0.5, 0.25, 0];
const B: Rgb = [0, 0.25, 0.5];
const colorOf = (author: string) => (author === 'a' ? A : author === 'b' ? B : null);

function doc(...runs: [string, string][]) {
  const parts = emptyParts();
  appendMarkdown(
    parts,
    runs.map(([author, text]) => ({ author, text })),
    colorOf,
  );
  const at = (r: { start: number; end: number }) => parts.text.slice(r.start, r.end);
  return { ...parts, at };
}

describe('appendMarkdown', () => {
  it('[adr:markdown-formatting#3] FMT-13 turns inline formats into Docs text styles, without their markers', () => {
    const d = doc(['a', '**粗** *斜* ~~删~~ `码` [链接](https://example.com) https://x.org']);
    expect(d.text).toBe('粗 斜 删 码 链接 https://x.org');
    expect(d.styles.map((s) => [d.at(s), { ...s, start: 0, end: 0 }])).toEqual([
      ['粗', { start: 0, end: 0, bold: true }],
      ['斜', { start: 0, end: 0, italic: true }],
      ['删', { start: 0, end: 0, strikethrough: true }],
      ['码', { start: 0, end: 0, code: true }],
      ['链接', { start: 0, end: 0, link: 'https://example.com' }],
      ['https://x.org', { start: 0, end: 0, link: 'https://x.org' }],
    ]);
  });

  it('[adr:markdown-formatting#3] FMT-13 maps headings below the copy’s own, lists, tasks, quotes and rules', () => {
    const d = doc([
      'a',
      '# 一\n### 三\n- 甲\n  - 乙\n1. 丙\n- [ ] 买花\n- [x] 订票\n> 引\n---\n**没关上',
    ]);
    expect(d.text).toBe('一\n三\n甲\n\t乙\n丙\n☐ 买花\n☑ 订票\n引\n———\n**没关上');
    expect(d.headings.map((h) => [d.at(h), h.level])).toEqual([
      ['一', 4],
      ['三', 6],
    ]);
    expect(d.lists.map((l) => [d.at(l), l.ordered])).toEqual([
      ['甲\n\t乙', false],
      ['丙', true],
    ]);
    expect(d.indents.map((i) => [d.at(i), i.points])).toEqual([['引', 18]]);
  });

  it('[adr:markdown-formatting#4] FMT-13 keeps each author’s color, quoted text lighter, one range per run as before formats', () => {
    const d = doc(['a', '今天**很'], ['b', '开心**\n> 抱抱']);
    expect(d.text).toBe('今天很开心\n抱抱');
    expect(d.styles.map(d.at)).toEqual(['很开心']);
    expect(d.colors.map((c) => [d.at(c), c.rgb])).toEqual([
      ['今天很', A],
      ['开心\n', B],
      ['抱抱', [0.45, 0.5875, 0.725]],
    ]);
  });
});

describe('the Docs with Markdown', () => {
  const LOW = { id: '00000000-0000-4000-8000-000000000001', name: 'Ray' };
  const HIGH = { id: 'ffffffff-0000-4000-8000-000000000002', name: 'Mo' };

  it('[adr:markdown-formatting#3] FMT-13 hashes a Doc without formats as before, and a change of format alone anew', () => {
    const day = (text: string) =>
      renderDay({
        date: '2026-10-28',
        viewer: LOW,
        partner: HIGH,
        mine: [{ author: LOW.id, text }],
        partnerDiary: null,
      });
    const plain = day('今天加班');
    const before = createHash('sha256')
      .update(
        JSON.stringify({
          title: plain.title,
          folders: plain.folders,
          text: plain.text,
          headings: plain.headings,
          colors: plain.colors,
        }),
      )
      .digest();
    expect(Buffer.from(plain.sha256)).toEqual(before);
    const bold = day('今天**加班**');
    const italic = day('今天*加班*');
    expect(bold.text).toBe(italic.text);
    expect(Buffer.from(bold.sha256)).not.toEqual(Buffer.from(italic.sha256));
  });

  it('[adr:markdown-formatting#3] FMT-13 writes a note in its formats after its label', () => {
    const doc = renderAnniversaries({
      viewer: LOW,
      partner: HIGH,
      unbound: false,
      anniversaries: [
        {
          authorId: LOW.id,
          kind: 'other',
          birthdayOf: null,
          name: '第一次见面',
          note: '在**车站**\n- 下雪',
          year: 2024,
          month: 1,
          day: 1,
        },
      ],
    });
    expect(doc.text.split('\n').slice(-2)).toEqual(['备注：在车站', '下雪（Ray 记的）']);
    expect(doc.styles.map((s) => doc.text.slice(s.start, s.end))).toEqual(['车站']);
    expect(doc.lists).toHaveLength(1);
  });

  it('[adr:markdown-formatting#3] FMT-13 judges a note as the app does, never with its label', () => {
    const doc = renderAnniversaries({
      viewer: LOW,
      partner: HIGH,
      unbound: false,
      anniversaries: [
        {
          authorId: LOW.id,
          kind: 'other',
          birthdayOf: null,
          name: '第一次见面',
          note: '- 下雪\n- 吃面 **',
          year: 2024,
          month: 1,
          day: 1,
        },
      ],
    });
    expect(doc.text.split('\n').slice(-3)).toEqual(['备注：', '下雪', '吃面 **（Ray 记的）']);
    const list = doc.lists.at(-1)!;
    expect(doc.text.slice(list.start, list.end)).toBe('下雪\n吃面 **（Ray 记的）');
    expect(doc.styles).toEqual([]);
  });
});
