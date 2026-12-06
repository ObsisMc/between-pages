import { describe, expect, it } from 'vitest';
import type { FreshDiary } from '../reader/reader.ts';
import type { ClockRange } from '../store/reading.ts';
import { stillStands, type NewContent } from './compose.ts';
import { passagesOf } from './passages.ts';

// What a "有新内容" mail shows of the diaries (email-preview-passages D1–D5).

const ME = 'b-viewer';
const PARTNER = 'a-partner';
const MY_CLIENT = 1;
const THEIR_CLIENT = 2;

/** `who` wrote `text`; `state` is new (unread, unreported), pending (not yet history) or old. */
type Seg = { text: string; who: 'me' | 'them'; state?: 'new' | 'pending' };

/** A diary of `segs` in document order, each seg a run of its writer's next clocks. */
function diary(
  date: string,
  segs: Seg[],
  { ownDiary = false }: { ownDiary?: boolean } = {},
): FreshDiary {
  const id = `${date}-${ownDiary ? 'mine' : 'theirs'}`;
  const clocks = { me: 0, them: 0 };
  let at = 0;
  const out: FreshDiary = {
    diaryId: id,
    diaryDate: date,
    ownDiary,
    fresh: [],
    visible: [],
    unsettled: [],
  };
  for (const { text, who, state } of segs) {
    const clientId = who === 'me' ? MY_CLIENT : THEIR_CLIENT;
    const from = clocks[who];
    const run = { clientId, from, to: from + text.length, text, at };
    out.visible.push({ ...run, mine: who === 'me' });
    if (state === 'new') out.fresh.push(run);
    if (state === 'pending') out.unsettled.push({ clientId, from, to: run.to });
    clocks[who] += text.length;
    at += text.length;
  }
  return out;
}

const show = (...diaries: FreshDiary[]) => passagesOf(diaries, ME, PARTNER);
/** A passage as its plain text reads: context in 〔〕. */
const plain = (passage: { text: string; fresh: boolean }[]) =>
  passage.map((p) => (p.fresh ? p.text : `〔${p.text}〕`)).join('');
const texts = (shown: ReturnType<typeof show>) =>
  shown.diaries.map((d) => [d.date, d.whose, ...d.passages.map(plain)]);

describe('passages', () => {
  it('[adr:markdown-formatting#7] FMT-13 shows the words without their effective Markdown markers, new text and context alike', () => {
    const shown = show(
      diary('2026-11-24', [
        { text: '# 周末*要*', who: 'me' },
        { text: '**买花**\n- [ ] 订票\n', who: 'them', state: 'new' },
        { text: '2**3 不是粗体', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(shown)).toEqual([['2026-11-24', null, '〔周末要〕买花\n订票\n2**3 不是粗体']]);
    // Only shown characters are recorded for the check before a retry.
    const kept = shown.ranges[0]!.ranges.reduce((n, r) => n + r.to - r.from, 0);
    expect(kept).toBe('周末要买花\n订票\n2**3 不是粗体'.length);
  });

  it('[adr:email-preview-passages#2] lists every passage, newest diary first and in document order', () => {
    const shown = show(
      diary('2026-11-23', [{ text: '看海', who: 'them', state: 'new' }]),
      diary('2026-11-24', [
        { text: '晚饭', who: 'them', state: 'new' },
        { text: '\n中间一段\n', who: 'me' },
        { text: '雨停了', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(shown)).toEqual([
      ['2026-11-24', null, '晚饭', '雨停了'],
      ['2026-11-23', null, '看海'],
    ]);
    expect(shown.more).toBe(false);
  });

  it('[adr:email-preview-passages#3] takes up to 30 graphemes of context a side, stopping at a paragraph', () => {
    const before = `${'前'.repeat(40)}`;
    const shown = show(
      diary('2026-11-24', [
        { text: `上一段\n${before}`, who: 'me' },
        { text: '新的', who: 'them', state: 'new' },
        { text: '短句\n下一段', who: 'them' },
      ]),
    );
    expect(texts(shown)[0]![2]).toBe(`〔……${'前'.repeat(30)}〕新的〔短句〕`);
  });

  it('[adr:email-preview-passages#1] never takes the partner’s unsettled text as context, but the viewer’s own', () => {
    const shown = show(
      diary('2026-11-24', [
        { text: '还在写的', who: 'them', state: 'pending' },
        { text: '旧的', who: 'them' },
        { text: '新的', who: 'them', state: 'new' },
        { text: '我刚写', who: 'me', state: 'pending' },
      ]),
    );
    expect(texts(shown)[0]![2]).toBe('〔……旧的〕新的〔我刚写〕');
    expect(JSON.stringify(shown)).not.toContain('还在写');
  });

  it('[adr:email-preview-passages#3] shows passages closer than 60 graphemes in one paragraph as one', () => {
    const near = show(
      diary('2026-11-24', [
        { text: '一', who: 'them', state: 'new' },
        { text: '中'.repeat(59), who: 'me' },
        { text: '二', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(near)[0]!.slice(2)).toEqual([`一〔${'中'.repeat(59)}〕二`]);
    const far = show(
      diary('2026-11-24', [
        { text: '一', who: 'them', state: 'new' },
        { text: '中'.repeat(60), who: 'me' },
        { text: '二', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(far)[0]!.slice(2)).toEqual([
      `一〔${'中'.repeat(30)}……〕`,
      `〔……${'中'.repeat(30)}〕二`,
    ]);
    const split = show(
      diary('2026-11-24', [
        { text: '一', who: 'them', state: 'new' },
        { text: '中\n中', who: 'me' },
        { text: '二', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(split)[0]!.slice(2)).toEqual(['一〔中〕', '〔中〕二']);
  });

  it('[adr:email-preview-passages#2] stops at 500 new graphemes or 30 passages and says there is more', () => {
    const long = show(
      diary('2026-11-24', [{ text: '新'.repeat(600), who: 'them', state: 'new' }]),
      diary('2026-11-23', [{ text: '旧日', who: 'them', state: 'new' }]),
    );
    expect(texts(long)).toEqual([['2026-11-24', null, `${'新'.repeat(500)}〔……〕`]]);
    expect(long.more).toBe(true);
    expect(long.ranges).toEqual([
      { diaryId: '2026-11-24-theirs', ranges: [{ clientId: THEIR_CLIENT, from: 0, to: 500 }] },
    ]);

    const many = show(
      diary(
        '2026-11-24',
        Array.from({ length: 31 }, (_, i): Seg[] => [
          { text: `新${i}`, who: 'them', state: 'new' },
          { text: '\n', who: 'me' },
        ]).flat(),
      ),
    );
    expect(texts(many)[0]!.slice(2)).toHaveLength(30);
    expect(many.more).toBe(true);
    const exact = show(
      diary('2026-11-24', [{ text: '新'.repeat(500), who: 'them', state: 'new' }]),
    );
    expect(exact.more).toBe(false);
  });

  it('names whose diary only beside another of its date, in slot order', () => {
    const shown = show(
      diary('2026-11-24', [{ text: '我的里', who: 'them', state: 'new' }], { ownDiary: true }),
      diary('2026-11-24', [{ text: '她的里', who: 'them', state: 'new' }]),
    );
    // The partner's ID sorts first: their diary is the first slot's.
    expect(texts(shown)).toEqual([
      ['2026-11-24', 'partner', '她的里'],
      ['2026-11-24', 'mine', '我的里'],
    ]);
  });

  it('shows no passage for new whitespace, and no context across a leading line break', () => {
    const shown = show(
      diary('2026-11-24', [
        { text: '上一段', who: 'me' },
        { text: '\n新一段', who: 'them', state: 'new' },
        { text: '   ', who: 'them', state: 'new' },
      ]),
    );
    expect(texts(shown)[0]!.slice(2)).toEqual(['新一段']);
    expect(show(diary('2026-11-24', [{ text: ' \n', who: 'them', state: 'new' }])).diaries).toEqual(
      [],
    );
  });
});

describe('the check before a retry', () => {
  const now = (d: FreshDiary): NewContent => ({ content: null, sources: [], diaries: [d] });
  const marks = (shown: { diaryId: string; ranges: ClockRange[] }[]) => ({
    diaries: [],
    records: [],
    key: null,
    shown,
  });

  it('[adr:email-preview-passages#5] fails when any shown character is gone, context of either author included', () => {
    const segs: Seg[] = [
      { text: '我的上文', who: 'me' },
      { text: '新的', who: 'them', state: 'new' },
    ];
    const before = diary('2026-11-24', segs);
    const sent = marks(show(before).ranges);
    expect(stillStands(sent, now(before)).previewKept).toBe(true);
    // The viewer's own context character goes.
    const after = diary('2026-11-24', [{ text: '的上文', who: 'me' }, segs[1]!]);
    after.visible[0] = { ...after.visible[0]!, from: 1, to: 4 };
    expect(stillStands(sent, now(after)).previewKept).toBe(false);
  });

  it('reads the single preview a worker before this change stored', () => {
    const d = diary('2026-11-24', [{ text: '新的', who: 'them', state: 'new' }]);
    const legacy = {
      diaries: [],
      records: [],
      key: null,
      preview: { diaryId: d.diaryId, ranges: [{ clientId: THEIR_CLIENT, from: 0, to: 2 }] },
    };
    expect(stillStands(legacy, now(d)).previewKept).toBe(true);
    expect(stillStands(legacy, now({ ...d, visible: [] })).previewKept).toBe(false);
  });
});
