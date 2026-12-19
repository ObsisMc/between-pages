import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { renderAt, stubApi } from '../../test/render.tsx';
import { celebrate } from '../celebrate/index.ts';
import { HomeCountdown } from './index.ts';
import type { CountdownAnniversary } from './countdown.ts';

// The home's anniversary countdown (home-anniversary-countdown D1–D5, D7) on fixed answers
// and a fixed clock: what shows, in what order, how "今天" follows the server's bounds, and
// when the day throws confetti.

// jsdom has no canvas, so the confetti library is a spy: whether confetti is thrown matters
// here, not how it falls.
const confetti = vi.hoisted(() => vi.fn<(options?: { origin?: object }) => null>(() => null));
vi.mock('canvas-confetti', () => ({ default: { create: () => confetti } }));

const ME = '6f1c1d0e-0000-4000-8000-000000000001';
const PARTNER = '6f1c1d0e-0000-4000-8000-000000000002';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-09T12:00:00Z');
const iso = (at: number) => new Date(at).toISOString();
const dateIn = (at: number) => iso(at).slice(0, 10);
const bounds = (start: number) => ({ startsAt: iso(start), endsAt: iso(start + DAY) });

type Occasion = { type: 'yearly' | 'count'; years: number | null; count: number | null };
let ids = 0;
/**
 * One anniversary whose `next` starts `startsIn` from NOW in its basis zone. By default
 * `eitherSide` is the same day, starting 8 hours later on the caller's side; `either`
 * replaces it where the two sides differ.
 */
function anniversary(
  over: Partial<CountdownAnniversary> & { startsIn: number; daysLeft: number },
  occasion: Occasion = { type: 'yearly', years: null, count: null },
  either?: Partial<CountdownAnniversary['eitherSide']>,
): CountdownAnniversary {
  const { startsIn, daysLeft, ...rest } = over;
  const start = NOW + startsIn;
  ids += 1;
  return {
    id: `0d0d0d0d-0000-4000-8000-${String(ids).padStart(12, '0')}`,
    authorId: ME,
    kind: 'other',
    birthdayOf: null,
    name: '认识',
    note: null,
    year: 2020,
    month: 1,
    day: 1,
    dateSet: null,
    showCount: false,
    countSet: null,
    reminder: 7,
    basis: 'partner',
    dayCount: null,
    next: { date: dateIn(start), ...bounds(start), ...occasion, daysLeft },
    eitherSide: {
      date: dateIn(start),
      ...occasion,
      own: bounds(start + 8 * HOUR),
      partner: bounds(start),
      ...either,
    },
    due: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    unread: null,
    mark: 0,
    ...rest,
  };
}
const named = (name: string, startsIn: number, daysLeft: number) =>
  anniversary({ name, startsIn, daysLeft });

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
function show(anniversaries: CountdownAnniversary[] | 'fail', at = NOW) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(at);
  const fetchMock = stubApi({
    [`GET /api/anniversaries?timezone=${encodeURIComponent(zone())}`]: () =>
      anniversaries === 'fail'
        ? Response.json({ error: { code: 'INTERNAL', message: 'x' } }, { status: 500 })
        : Response.json({
            me: { id: ME, displayName: 'alice' },
            partner: { id: PARTNER, displayName: 'bo' },
            readOnly: false,
            anniversaries,
            home: null,
            notes: [],
          }),
  });
  renderAt('/', [{ path: '/', element: <HomeCountdown me={ME} /> }]);
  return fetchMock;
}
const region = () => screen.findByRole('region', { name: '纪念日倒数' });
const rowsOf = (block: HTMLElement) =>
  within(block)
    .queryAllByRole('listitem')
    .map((li) => li.textContent)
    .filter((text) => !text?.startsWith('再看') && !text?.startsWith('收起'));
const minutes = (n: number) =>
  act(() => {
    vi.advanceTimersByTime(n * 60_000);
  });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(confetti).mockClear();
  localStorage.clear();
});

describe('HomeCountdown', () => {
  it('[adr:home-anniversary-countdown#1] shows the nearest day large however far, and only it when the rest are beyond 60 days', async () => {
    show([named('远方', 90 * DAY, 90), named('更远', 200 * DAY, 200)]);
    const block = await region();
    expect(within(block).getByText('90 天后')).toBeDefined();
    expect(within(block).getByRole('link', { name: '远方' })).toBeDefined();
    expect(rowsOf(block)).toEqual([]);
    expect(within(block).queryByText('更远')).toBeNull();
  });

  it('[adr:home-anniversary-countdown#1] lists the others within 60 days in order, a muted reminder too, folded after three', async () => {
    show([
      named('第六', 59 * DAY, 59),
      named('第二', 5 * DAY, 5),
      anniversary({
        name: '不提醒的',
        startsIn: 10 * DAY,
        daysLeft: 10,
        reminder: null,
        due: false,
      }),
      named('第一', 2 * DAY, 2),
      named('太远', 61 * DAY, 61),
      named('第四', 20 * DAY, 20),
      named('第五', 30 * DAY, 30),
    ]);
    const block = await region();
    expect(within(block).getByText('2 天后')).toBeDefined();
    expect(within(block).getByRole('link', { name: '第一' })).toBeDefined();
    const rows = () => rowsOf(block).map((text) => text!.replace(/^\d+\/\d+/, ''));
    expect(rows()).toEqual(['第二5 天后', '不提醒的10 天后', '第四20 天后']);
    fireEvent.click(within(block).getByRole('button', { name: '再看 2 件' }));
    expect(rows()).toEqual([
      '第二5 天后',
      '不提醒的10 天后',
      '第四20 天后',
      '第五30 天后',
      '第六59 天后',
    ]);
    fireEvent.click(within(block).getByRole('button', { name: '收起' }));
    expect(rows()).toHaveLength(3);
  });

  it('[adr:home-anniversary-countdown#3] counts hours in the last 24, whatever the reminder, then under an hour', async () => {
    const birthday = anniversary({
      kind: 'birthday',
      birthdayOf: PARTNER,
      name: null,
      reminder: null,
      due: false,
      startsIn: 3 * HOUR - 1,
      daysLeft: 1,
    });
    show([birthday, named('之后', 3 * DAY, 3)]);
    const block = await region();
    expect(within(block).getByText('3 小时后')).toBeDefined();
    expect(within(block).getByRole('link', { name: 'TA 的生日' })).toBeDefined();
    expect(within(block).getByText(/按 TA 那边的日期/)).toBeDefined();
    expect(within(block).getByRole('link', { name: '看看 TA 的心愿' }).getAttribute('href')).toBe(
      '/wishes',
    );
    minutes(121);
    expect(within(block).getByText('不到 1 小时')).toBeDefined();
  });

  it('[adr:home-anniversary-countdown#3] counts one’s own birthday in one’s own date, without the wishes link', async () => {
    show([
      anniversary({
        kind: 'birthday',
        birthdayOf: ME,
        name: null,
        basis: 'own',
        startsIn: 30 * HOUR,
        daysLeft: 2,
      }),
    ]);
    const block = await region();
    expect(within(block).getByText('2 天后')).toBeDefined();
    expect(within(block).getByRole('link', { name: '你的生日' })).toBeDefined();
    expect(within(block).getByText(/按你这边的日期/)).toBeDefined();
    expect(within(block).queryByRole('link', { name: '看看 TA 的心愿' })).toBeNull();
  });

  it('[adr:home-anniversary-countdown#2] is today while only the partner’s side is on the day, then counts down from the end', async () => {
    // Bo's birthday began 20 hours ago on Bo's side; on the caller's it is tomorrow.
    show([
      anniversary(
        { kind: 'birthday', birthdayOf: PARTNER, name: null, startsIn: -20 * HOUR, daysLeft: 0 },
        { type: 'yearly', years: null, count: null },
        { own: bounds(NOW + 6 * HOUR) },
      ),
    ]);
    const block = await region();
    expect(within(block).getByText('今天')).toBeDefined();
    expect(within(block).getByRole('link', { name: '今天是 TA 的生日' })).toBeDefined();
    expect(within(block).getByText(/按 TA 那边的日期/)).toBeDefined();
  });

  it('[adr:home-anniversary-countdown#2] is today on one’s own side after the partner’s moved on, with the server’s years, until that day ends', async () => {
    // On the partner's side the day ended an hour ago and `next` is a year on; the caller's
    // side is still on it for five more hours.
    const met = anniversary(
      { name: '认识', startsIn: 364 * DAY, daysLeft: 364 },
      { type: 'yearly', years: 7, count: null },
      {
        date: '2026-12-09',
        years: 6,
        own: bounds(NOW - 19 * HOUR),
        partner: bounds(NOW - 25 * HOUR),
      },
    );
    show([met]);
    const block = await region();
    expect(within(block).getByText('今天')).toBeDefined();
    expect(within(block).getByRole('link', { name: '今天是认识 6 周年' })).toBeDefined();
    expect(within(block).getByText(/12 月 9 日 · 按你这边的日期/)).toBeDefined();
    minutes(4 * 60 + 59);
    expect(within(block).getByText('今天')).toBeDefined();
    minutes(1);
    expect(within(block).getByText('364 天后')).toBeDefined();
    expect(within(block).getByRole('link', { name: '认识 7 周年' })).toBeDefined();
  });

  it('[adr:home-anniversary-countdown#2] [adr:home-anniversary-countdown#5] is a round day on one’s own side first, without the day line that would contradict it', async () => {
    // Day 1000 has begun on the caller's side; on the partner's, the basis, it is still day
    // 999 for four more hours.
    const count = { type: 'count' as const, years: null, count: 1000 };
    show([
      anniversary(
        {
          kind: 'together',
          name: null,
          showCount: true,
          dayCount: 999,
          startsIn: 4 * HOUR,
          daysLeft: 1,
        },
        count,
        { own: bounds(NOW - 20 * HOUR) },
      ),
    ]);
    const block = await region();
    expect(within(block).getByText('今天')).toBeDefined();
    expect(within(block).getByRole('link', { name: '今天是在一起第 1000 天' })).toBeDefined();
    expect(within(block).getByText(/按你这边的日期/)).toBeDefined();
    expect(within(block).queryByText(/^在一起第 \d+ 天$/)).toBeNull();
  });

  it('[adr:home-anniversary-countdown#5] says "在一起第 N 天" every day', async () => {
    show([
      named('认识', 3 * DAY, 3),
      anniversary(
        {
          kind: 'together',
          name: null,
          showCount: true,
          dayCount: 785,
          startsIn: 15 * DAY,
          daysLeft: 15,
        },
        { type: 'count', years: null, count: 800 },
      ),
    ]);
    const block = await region();
    expect(within(block).getByText('在一起第 785 天')).toBeDefined();
    expect(rowsOf(block)[0]).toMatch(/在一起第 800 天15 天后$/);
  });

  it('[adr:home-anniversary-countdown#1] offers the first day when there is none, and shows nothing when the read fails', async () => {
    show([]);
    const first = await screen.findByRole('link', { name: '记下第一天' });
    expect(first.getAttribute('href')).toBe('/anniversaries');
    cleanup();
    vi.useRealTimers();
    const fetchMock = show('fail');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('region', { name: '纪念日倒数' })).toBeNull();
    expect(screen.queryByText(/还没有纪念日/)).toBeNull();
  });
});

describe('the day’s confetti', () => {
  // How many calls to the library one full-page burst makes, so a test can count bursts.
  const perBurst = () => {
    celebrate();
    const n = vi.mocked(confetti).mock.calls.length;
    vi.mocked(confetti).mockClear();
    return n;
  };
  const thrown = () => vi.mocked(confetti).mock.calls.length;
  /** The together day, on both sides from `startsIn` (by default begun 2 hours ago). */
  const togetherDay = (startsIn = -2 * HOUR, years = 3) =>
    anniversary(
      { kind: 'together', name: null, startsIn, daysLeft: 0 },
      { type: 'yearly', years, count: null },
      { own: bounds(NOW + startsIn) },
    );
  const reopen = async (all: CountdownAnniversary[], at = NOW) => {
    cleanup();
    show(all, at);
    await region();
  };

  it('[adr:home-anniversary-countdown#7] throws one burst the first time this device shows the day, none on reopening, and again the next year', async () => {
    const one = perBurst();
    const day = togetherDay();
    show([day]);
    expect(within(await region()).getByText('今天是在一起 3 周年')).toBeDefined();
    expect(thrown()).toBe(one);
    expect(localStorage.getItem(`bp-celebrated:${day.id}:${day.eitherSide.date}`)).not.toBeNull();
    minutes(10);
    await reopen([day], NOW + HOUR);
    expect(thrown()).toBe(one);

    // A year on, the same anniversary's next time is a new date.
    const later = NOW + 365 * DAY;
    const nextYear = {
      ...day,
      eitherSide: {
        ...day.eitherSide,
        date: dateIn(later),
        years: 4,
        own: bounds(later - 2 * HOUR),
        partner: bounds(later - 2 * HOUR),
      },
    };
    await reopen([nextYear], later);
    expect(thrown()).toBe(2 * one);
  });

  it('[adr:home-anniversary-countdown#7] throws one burst for several days at once and records each', async () => {
    const one = perBurst();
    const both = [
      togetherDay(),
      anniversary(
        { kind: 'birthday', birthdayOf: PARTNER, name: null, startsIn: -HOUR, daysLeft: 0 },
        { type: 'yearly', years: null, count: null },
        { own: bounds(NOW - HOUR) },
      ),
    ];
    show(both);
    await region();
    expect(thrown()).toBe(one);
    for (const a of both)
      expect(localStorage.getItem(`bp-celebrated:${a.id}:${a.eitherSide.date}`)).toBe('1');
  });

  it('[adr:home-anniversary-countdown#7] still celebrates without storage, once while open and again on reopening', async () => {
    const one = perBurst();
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
      clear: () => {},
    });
    const day = togetherDay();
    show([day]);
    await region();
    expect(thrown()).toBe(one);
    minutes(3);
    expect(thrown()).toBe(one);
    await reopen([day]);
    expect(thrown()).toBe(2 * one);
  });

  it('[adr:home-anniversary-countdown#7] celebrates a day that begins while the home stays open, once', async () => {
    const one = perBurst();
    show([togetherDay(30 * 60_000)]);
    const block = await region();
    expect(within(block).getByText('不到 1 小时')).toBeDefined();
    expect(thrown()).toBe(0);
    minutes(30);
    expect(within(block).getByText('今天')).toBeDefined();
    expect(thrown()).toBe(one);
    minutes(5);
    expect(thrown()).toBe(one);
  });

  it('waits for a hidden page to be seen before celebrating', async () => {
    const one = perBurst();
    let state: DocumentVisibilityState = 'hidden';
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    try {
      show([togetherDay()]);
      await region();
      minutes(2);
      expect(thrown()).toBe(0);
      state = 'visible';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(thrown()).toBe(one);
    } finally {
      visibility.mockRestore();
    }
  });

  it('[adr:home-anniversary-countdown#6] throws more with "撒花" all day, sending no request', async () => {
    const one = perBurst();
    const fetchMock = show([togetherDay()]);
    const block = await region();
    const sent = fetchMock.mock.calls.length;
    vi.mocked(confetti).mockClear();
    fireEvent.click(within(block).getByRole('button', { name: '撒花' }));
    fireEvent.click(within(block).getByRole('button', { name: '撒花' }));
    expect(thrown()).toBe(2 * one);
    expect(fetchMock.mock.calls.length).toBe(sent);
  });

  it('offers no "撒花" before the day', async () => {
    show([named('认识', 3 * DAY, 3)]);
    expect(within(await region()).queryByRole('button', { name: '撒花' })).toBeNull();
    expect(thrown()).toBe(0);
  });

  it('[adr:home-anniversary-countdown#10] throws nothing and offers no "撒花" under reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
    }));
    show([togetherDay()]);
    const block = await region();
    expect(within(block).getByText('今天')).toBeDefined();
    minutes(2);
    expect(within(block).queryByRole('button', { name: '撒花' })).toBeNull();
    expect(confetti).not.toHaveBeenCalled();
  });
});
