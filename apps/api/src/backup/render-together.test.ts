import { describe, expect, it } from 'vitest';
import {
  deletedName,
  renderAnniversaries,
  renderGifts,
  renderPage,
  renderWishes,
  replacedName,
} from './render-together.ts';

// The `Together` Docs' layout (google-copy-beyond-diaries D4), as pure rendering.

const ann = { id: '00000000-0000-4000-8000-00000000000a', name: 'Ann' };
const bo = { id: '00000000-0000-4000-8000-00000000000b', name: 'Bo' };
const pair = { viewer: bo, partner: ann, unbound: false };

describe('render-together', () => {
  it('names an untitled page as the app does, and marks a Doc of an unbound space under its title', () => {
    const doc = renderPage({ ...pair, unbound: true, title: '  ', runs: [] });
    expect(doc.title).toBe('未命名页面');
    expect(doc.folders).toEqual(['Between Pages', 'Together', 'Shared pages']);
    expect(doc.text).toBe('未命名页面\n（已解绑，内容不再更新）\n■ Ann   ■ Bo\n');
    expect(deletedName(doc.title)).toBe('未命名页面（已在应用中删除）');
    expect(replacedName('Wishes')).toBe('Wishes（在 Google 改过，已停止更新）');
  });

  it("[adr:gift-ideas#9] lists the viewer's wishes first, with hearts and the link's site and title, then both lists of gift ideas with who set their hearts", () => {
    const wish = {
      want: null,
      link: null,
      preview: null,
      note: null,
      thread: null,
    };
    const doc = renderWishes({
      ...pair,
      mine: [],
      theirs: [
        {
          ...wish,
          authorId: ann.id,
          name: '围巾',
          want: 2,
          link: 'https://shop.example/1',
          preview: { site: '店', title: '灰围巾' },
          note: '深灰',
        },
      ],
      ideasMine: [
        { ...wish, authorId: bo.id, name: '香薰', want: 3 },
        { ...wish, authorId: bo.id, name: '手套' },
      ],
      ideasTheirs: [],
    });
    expect(doc.title).toBe('Wishes');
    expect(doc.text).toBe(
      [
        '心愿单',
        'Bo 的心愿',
        '（还没有心愿）',
        'Ann 的心愿',
        '围巾  ♥♥',
        'https://shop.example/1（店 · 灰围巾）',
        '备注：深灰',
        'Bo 想送 Ann 的',
        '香薰',
        'Ann 点了 ♥♥♥',
        '手套',
        'Ann 想送 Bo 的',
        '（还没有想送的）',
      ].join('\n'),
    );
    expect(doc.headings.map((h) => h.level)).toEqual([1, 2, 2, 3, 2, 3, 3, 2]);
  });

  it('[adr:gift-ideas#9] puts the wall newest first, with cards, and no preparing section', () => {
    const gift = { link: null, preview: null, card: null, occasion: null, thread: null };
    const doc = renderGifts({
      ...pair,
      wall: [
        { ...gift, giverId: bo.id, receiverId: ann.id, name: '书', date: null, card: '给你' },
        { ...gift, giverId: ann.id, receiverId: bo.id, name: '笔', date: '2025-01-02' },
        {
          ...gift,
          giverId: bo.id,
          receiverId: ann.id,
          name: '花',
          date: '2026-10-28',
          occasion: 'Ann 的生日',
        },
      ],
    });
    expect(doc.text).toBe(
      [
        '礼物墙',
        '2026 年 10 月 28 日 · Ann 的生日',
        '花  Bo 送给 Ann',
        '2025 年 1 月 2 日',
        '笔  Ann 送给 Bo',
        '没有日期',
        '书  Bo 送给 Ann',
        '卡片（Bo 写）：给你',
      ].join('\n'),
    );
  });

  it('orders anniversaries by month and day, a birthday without its year by month and day only', () => {
    const doc = renderAnniversaries({
      ...pair,
      anniversaries: [
        {
          authorId: ann.id,
          kind: 'other',
          birthdayOf: null,
          name: '第一次见面',
          note: null,
          year: 2023,
          month: 9,
          day: 1,
        },
        {
          authorId: bo.id,
          kind: 'birthday',
          birthdayOf: ann.id,
          name: null,
          note: '爱吃蛋糕',
          year: null,
          month: 3,
          day: 14,
        },
      ],
    });
    expect(doc.text).toBe(
      '纪念日\nAnn 的生日  3 月 14 日\n备注：爱吃蛋糕（Bo 记的）\n第一次见面  2023 年 9 月 1 日\n（Ann 记的）',
    );
  });

  it('[adr:wish-threads#9] adds a written thread under its wish and wall gift in its authors’ colors, with the legend', () => {
    const thread = [
      { author: bo.id, text: '哪个灰？' },
      { author: ann.id, text: '\n深灰' },
    ];
    const wishes = renderWishes({
      ...pair,
      mine: [],
      theirs: [
        {
          authorId: ann.id,
          name: '围巾',
          want: null,
          link: null,
          preview: null,
          note: null,
          thread,
        },
        // Emptied again: nothing to show.
        {
          authorId: ann.id,
          name: '帽子',
          want: null,
          link: null,
          preview: null,
          note: null,
          thread: [{ author: ann.id, text: ' ' }],
        },
      ],
      ideasMine: [],
      ideasTheirs: [],
    });
    expect(wishes.text).toBe(
      '心愿单\n■ Ann   ■ Bo\nBo 的心愿\n（还没有心愿）\nAnn 的心愿\n围巾\n留言：\n哪个灰？\n深灰\n帽子\nBo 想送 Ann 的\n（还没有想送的）\nAnn 想送 Bo 的\n（还没有想送的）',
    );
    const asked = wishes.text.indexOf('哪个灰？');
    const answered = wishes.text.indexOf('深灰');
    const colorAt = (at: number) => wishes.colors.find((c) => c.start <= at && at < c.end)?.rgb;
    expect(colorAt(asked)).toBeDefined();
    expect(colorAt(answered)).toBeDefined();
    expect(colorAt(asked)).not.toEqual(colorAt(answered));

    const gift = { link: null, preview: null, card: null, occasion: null, date: '2026-12-18' };
    const gifts = renderGifts({
      ...pair,
      wall: [{ ...gift, giverId: bo.id, receiverId: ann.id, name: '围巾', thread }],
    });
    expect(gifts.text).toBe(
      '礼物墙\n■ Ann   ■ Bo\n2026 年 12 月 18 日\n围巾  Bo 送给 Ann\n当时的留言：\n哪个灰？\n深灰',
    );
    // Without a thread, no legend: the Docs stay as they were.
    const plain = renderGifts({
      ...pair,
      wall: [{ ...gift, giverId: bo.id, receiverId: ann.id, name: '围巾', thread: null }],
    });
    expect(plain.text).not.toContain('■');
  });
});
