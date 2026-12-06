import { describe, expect, it } from 'vitest';
import {
  blankMarkers,
  markup,
  portable,
  stripMarkers,
  withoutHardBreaks,
  type Markup,
  type Range,
} from './index.ts';

const slice = (text: string, ranges: readonly Range[]) =>
  ranges.map(({ from, to }) => text.slice(from, to));

/** The text with every effective marker taken out, as the reading view shows it. */
function shown(text: string, result: Markup = markup(text)): string {
  let out = '';
  let at = 0;
  for (const { from, to } of result.markers) {
    out += text.slice(at, from);
    at = to;
  }
  return out + text.slice(at);
}

const inline = (text: string) =>
  markup(text).inlines.map((i) => ({ kind: i.kind, text: text.slice(i.from, i.to), href: i.href }));

const blocks = (text: string) =>
  markup(text).lines.map(
    (line) => line.block && { kind: line.block.kind, level: line.block.level },
  );

describe('markup: D2 syntax', () => {
  it('reads every inline format of the table, and only an escaped character stays plain', () => {
    const text =
      '**粗** *斜* _也斜_ ~~删~~ `码` [链](https://a.example/x) https://b.example \\*不斜\\*';
    expect(inline(text)).toEqual([
      { kind: 'strong', text: '**粗**', href: undefined },
      { kind: 'emphasis', text: '*斜*', href: undefined },
      { kind: 'emphasis', text: '_也斜_', href: undefined },
      { kind: 'strikethrough', text: '~~删~~', href: undefined },
      { kind: 'code', text: '`码`', href: undefined },
      { kind: 'link', text: '[链](https://a.example/x)', href: 'https://a.example/x' },
      { kind: 'autolink', text: 'https://b.example', href: 'https://b.example' },
      { kind: 'escape', text: '\\*', href: undefined },
      { kind: 'escape', text: '\\*', href: undefined },
    ]);
    expect(shown(text)).toBe('粗 斜 也斜 删 码 链 https://b.example *不斜*');
  });

  it('reads every block format of the table, levels four to six as three', () => {
    const text = [
      '# 一',
      '## 二',
      '### 三',
      '#### 四',
      '- 点',
      '* 点',
      '+ 点',
      '1. 第一',
      '- [ ] 要做',
      '- [x] 做了',
      '> 引用',
      '',
      '---',
      '***',
      '___',
    ].join('\n');
    expect(blocks(text)).toEqual([
      { kind: 'heading', level: 1 },
      { kind: 'heading', level: 2 },
      { kind: 'heading', level: 3 },
      { kind: 'heading', level: 3 },
      { kind: 'bullet', level: 1 },
      { kind: 'bullet', level: 1 },
      { kind: 'bullet', level: 1 },
      { kind: 'ordered', level: 1 },
      { kind: 'task', level: 1 },
      { kind: 'task', level: 1 },
      { kind: 'quote', level: 0 },
      null,
      { kind: 'rule', level: 0 },
      { kind: 'rule', level: 0 },
      { kind: 'rule', level: 0 },
    ]);
    const lines = markup(text).lines;
    expect(lines[7]!.block?.label).toBe('1.');
    expect([lines[8]!.block?.checked, lines[9]!.block?.checked]).toEqual([false, true]);
    expect(slice(text, [lines[8]!.block!.box!])).toEqual(['[ ]']);
    expect(shown(text).split('\n')).toEqual([
      '一',
      '二',
      '三',
      '四',
      '点',
      '点',
      '点',
      '第一',
      '要做',
      '做了',
      '引用',
      '',
      '',
      '',
      '',
    ]);
  });

  it('nests list items by CommonMark indentation and hides the indentation with the marker', () => {
    // The unmarked last line is a lazy continuation of the innermost item's paragraph.
    const text = '- 外\n  - 里\n    - 更里\n  续上';
    const lines = markup(text).lines;
    expect(lines.map((l) => [l.block?.kind, l.block?.level, l.block?.continued])).toEqual([
      ['bullet', 1, false],
      ['bullet', 2, false],
      ['bullet', 3, false],
      ['bullet', 3, true],
    ]);
    expect(slice(text, lines[2]!.block!.markers)).toEqual(['    - ']);
    expect(slice(text, lines[3]!.block!.markers)).toEqual(['  ']);
  });

  it('hides a heading’s closing hashes and a whole rule', () => {
    const text = '# 标题 ##\n- - -';
    const lines = markup(text).lines;
    expect(slice(text, lines[0]!.block!.markers)).toEqual(['# ', ' ##']);
    expect(slice(text, lines[1]!.block!.markers)).toEqual(['- - -']);
  });

  it('leaves the switched-off syntax as plain characters', () => {
    const off = [
      '```\ncode\n```',
      '    四个空格',
      '| a | b |\n| - | - |\n| 1 | 2 |',
      '![图](https://a.example/p.png)',
      '[引用式][a]',
      '<b>粗</b>',
      '&hearts;',
      '标题\n===',
      '==高亮==',
      '[^1]',
    ];
    for (const text of off) {
      const result = markup(text);
      expect(result.inlines, text).toEqual([]);
      expect(result.markers, text).toEqual([]);
      expect(
        result.lines.every((l) => l.block === null),
        text,
      ).toBe(true);
    }
    // A link definition is a line of text; its address is a bare autolink like any other.
    const definition = markup('[a]: https://a.example');
    expect(definition.inlines.map((i) => i.kind)).toEqual(['autolink']);
    expect(definition.markers).toEqual([]);
  });
});

describe('markup: who wrote it does not matter', () => {
  it('[adr:markdown-formatting#3] [adr:markdown-formatting#4] judges the cases of D3 by the text alone, the same for any split by author', () => {
    // Each case as runs of two people; the result depends only on the joined text.
    const cases: { runs: string[]; expect: (m: Markup, text: string) => void }[] = [
      {
        // The other person writes inside my bold sentence: their words are bold too.
        runs: ['**很想', '真的', '你**'],
        expect: (m, t) => expect(slice(t, [m.inlines[0]!])).toEqual(['**很想真的你**']),
      },
      {
        // They put `**` around my words: my words are bold.
        runs: ['**', '很想你', '**'],
        expect: (m) => expect(m.inlines.map((i) => i.kind)).toEqual(['strong']),
      },
      {
        // They put `\` before my `*`: my bold is gone by Markdown (`*<em>很想你</em>*`).
        runs: ['\\', '**很想你**'],
        expect: (m) => expect(m.inlines.map((i) => i.kind)).toEqual(['escape', 'emphasis']),
      },
      {
        // They put `# ` before my line: it is a heading.
        runs: ['# ', '今天'],
        expect: (m) => expect(m.lines[0]!.block?.kind).toBe('heading'),
      },
    ];
    for (const { runs, expect: check } of cases) {
      const text = runs.join('');
      const result = markup(text);
      check(result, text);
      // Another split by author is the same text, so the same judgement.
      expect(markup(runs.slice().join(''))).toEqual(result);
    }
  });

  it('[adr:markdown-formatting#3] gives the same result for the same text every time, also incrementally', () => {
    const before = '# 标题\n- **粗** 一\n> 引用 *斜*\n普通';
    const after = '# 标题\n- **粗** 一二\n> 引用 *斜*\n普通 ~~删~~';
    const fresh = markup(after);
    expect(markup(after)).toEqual(fresh);
    expect(markup(after, markup(before))).toEqual(fresh);
  });

  it('[adr:markdown-formatting#5] never hides formatted content, only markers', () => {
    const text = '**粗** *斜* ~~删~~ `码` [链](https://a.example) # 不是\n# 是\n- 项\n> 引';
    const result = markup(text);
    for (const format of result.inlines) {
      const inner = { from: format.markers[0]?.to ?? format.from, to: format.markers.at(-1)?.from };
      for (const marker of result.markers)
        if (format.kind !== 'autolink' && inner.to !== undefined)
          expect(marker.to <= inner.from || marker.from >= inner.to).toBe(true);
    }
    expect(shown(text)).toBe('粗 斜 删 码 链 # 不是\n是\n项\n引');
  });
});

describe('markup: line breaks', () => {
  it('[adr:markdown-formatting#6] keeps every line, empty ones too, and reads bold across lines and lazy lines by CommonMark', () => {
    const text = '第一行\n第二行\n\n\n**跨\n行**\n> 引用\n没有标记的下一行\n- 项\n接着';
    const result = markup(text);
    expect(result.lines.map((l) => text.slice(l.from, l.to))).toEqual(text.split('\n'));
    expect(slice(text, [result.inlines[0]!])).toEqual(['**跨\n行**']);
    expect(result.lines[7]!.block).toMatchObject({ kind: 'quote', quote: 1, markers: [] });
    expect(result.lines[9]!.block).toMatchObject({ kind: 'bullet', continued: true });
    expect(markup('').lines).toEqual([{ from: 0, to: 0, block: null }]);
  });
});

describe('markup: links', () => {
  it('[adr:markdown-formatting#9] gives HTML and non-http links no effect', () => {
    for (const text of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[点](javascript:alert(1))',
      '[点](data:text/html,x)',
      '[点](//a.example)',
      'javascript:alert(1)',
    ]) {
      expect(markup(text).inlines, text).toEqual([]);
      expect(markup(text).markers, text).toEqual([]);
    }
  });

  it('[adr:markdown-formatting#5] counts a link only with a whole ASCII http(s) address, so no Chinese is ever hidden', () => {
    for (const text of [
      '[真的](不骗你)',
      '[看](https://a.example/中文)',
      '[看](https://a.example/有 空格)',
      '[看](https://a.example "标题")',
      '[看](<https://a.example>)',
      '[看]\n\n[看]: https://a.example',
      '一句[看](https://a.example中间的话)结束',
    ]) {
      const result = markup(text);
      expect(
        result.inlines.filter((i) => i.kind === 'link'),
        text,
      ).toEqual([]);
      for (const marker of result.markers)
        expect(text.slice(marker.from, marker.to), text).toMatch(/^[\x20-\x7e]*$/);
    }
  });
});

describe('portable', () => {
  it('[adr:markdown-formatting#2] adds two spaces only before a line break inside a paragraph, a quote or a list item', () => {
    const text = [
      '一段',
      '同一段',
      '',
      '# 标题',
      '标题后',
      '- 项一',
      '- 项二',
      '  续行',
      '> 引用',
      '> 引用二',
      '---',
      '分隔线后',
      '已有硬换行  ',
      '下一行',
    ].join('\n');
    expect(portable(text).split('\n')).toEqual([
      '一段  ',
      '同一段',
      '',
      '# 标题',
      '标题后',
      '- 项一',
      '- 项二  ',
      '  续行',
      '> 引用  ',
      '> 引用二',
      '---',
      '分隔线后  ',
      '已有硬换行  ',
      '下一行',
    ]);
  });

  it('[adr:markdown-formatting#2] gives back the original once its line-end hard breaks are taken away', () => {
    for (const text of [
      '一\n二\n三',
      '> a\n> b\nc',
      '- [ ] 任务\n  续\n\n**粗\n体**',
      '',
      '\n\n',
    ]) {
      expect(withoutHardBreaks(portable(text))).toBe(text);
    }
  });

  it('[adr:markdown-formatting#2] gives a selection its part of the whole text’s export', () => {
    const text = '# 标题\n一段\n同一段\n- 项';
    const from = text.indexOf('段');
    expect(portable(text, from, text.indexOf('同一段') + 1)).toBe('段  \n同');
    expect(portable(text, 0, 5)).toBe('# 标题\n');
  });
});

describe('blankMarkers', () => {
  it('[adr:markdown-formatting#7] turns effective markers into spaces and keeps every index', () => {
    const text = '- **很想你** \\*不算\\*';
    const blanked = blankMarkers(text, markup(text).markers);
    expect(blanked).toBe('    很想你    *不算 *');
    expect(blanked).toHaveLength(text.length);
    // A piece of the text, given where it starts.
    expect(blankMarkers(text.slice(2, 9), markup(text).markers, 2)).toBe('  很想你  ');
  });
});

describe('withoutHardBreaks', () => {
  it('[adr:markdown-formatting#2] drops line-end spaces and a lone backslash before a line break, nothing else', () => {
    expect(withoutHardBreaks('一  \n二\\\n三   \n四 \n五')).toBe('一\n二\n三\n四 \n五');
    // An escaped backslash is a character, not a hard break.
    expect(withoutHardBreaks('路径\\\\\n下')).toBe('路径\\\\\n下');
    expect(withoutHardBreaks('末尾  ')).toBe('末尾  ');
  });
});

describe('stripMarkers', () => {
  it('[adr:markdown-formatting#7] leaves the words of a text without its effective markers', () => {
    expect(stripMarkers('- [ ] **买花**和[看海](https://a.example)\n> 引\n---\n*未闭合')).toBe(
      '买花和看海\n引\n\n*未闭合',
    );
  });
});
