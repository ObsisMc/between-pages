import { describe, expect, it } from 'vitest';
import { dateIn, isoDate, startOf } from '@between-pages/time';
import { dayCount, eitherSide, inYear, nextOccurrence, years } from './dates.ts';

// Calendar math of anniversaries (anniversaries D1–D3, partner-local-dates D1, D3).

const d = (iso: string) => {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  return { year, month, day };
};
const counting = (start: string) => ({ ...d(start), showCount: true });
const next = (a: Parameters<typeof nextOccurrence>[0], today: string) => {
  const o = nextOccurrence(a, d(today));
  return { ...o, date: isoDate(o.date) };
};

describe('anniversary dates', () => {
  it('[adr:anniversaries#1] 2 月 29 日 falls on 2 月 28 日 in a common year', () => {
    expect(isoDate(inYear({ month: 2, day: 29 }, 2027))).toBe('2027-02-28');
    expect(isoDate(inYear({ month: 2, day: 29 }, 2028))).toBe('2028-02-29');
    expect(isoDate(inYear({ month: 2, day: 29 }, 2100))).toBe('2100-02-28');
    expect(next({ year: 2000, month: 2, day: 29, showCount: false }, '2027-02-28')).toMatchObject({
      date: '2027-02-28',
      years: 27,
    });
  });

  it('comes on this year’s day until it has passed, then next year’s; a future year comes on itself', () => {
    const birthday = { year: null, month: 10, day: 31, showCount: false };
    expect(next(birthday, '2026-10-31')).toMatchObject({ date: '2026-10-31', years: null });
    expect(next(birthday, '2026-11-01').date).toBe('2027-10-31');
    expect(next({ ...birthday, year: 2030 }, '2026-11-01')).toMatchObject({
      date: '2030-10-31',
      years: 0,
    });
  });

  it('[adr:anniversaries#3] counts the day itself as day 1, and round days are every 100th plus 520 and 1314', () => {
    const together = counting('2024-01-01');
    expect(dayCount(together, d('2023-12-31'))).toBeNull();
    expect(dayCount(together, d('2024-01-01'))).toBe(1);
    expect(dayCount(together, d('2025-01-01'))).toBe(367);
    expect(dayCount({ ...together, showCount: false }, d('2025-01-01'))).toBeNull();
    // Day 96: day 100 comes before the yearly day.
    expect(next(together, '2024-04-05')).toMatchObject({
      date: '2024-04-09',
      type: 'count',
      count: 100,
    });
    // Day 501: 520 before 600.
    expect(next(together, '2025-05-15')).toMatchObject({ type: 'count', count: 520 });
    // Day 1301: 1314 before 1400.
    expect(next(together, '2027-07-24')).toMatchObject({ type: 'count', count: 1314 });
    // The yearly day wins when it comes first.
    expect(next(together, '2024-12-30')).toMatchObject({
      date: '2025-01-01',
      type: 'yearly',
      years: 1,
    });
  });

  it('[adr:partner-local-dates#1] the same instant is a different date in each zone, and a day starts at local midnight', () => {
    const instant = Date.parse('2026-10-31T03:00:00Z');
    expect(isoDate(dateIn(instant, 'Asia/Shanghai'))).toBe('2026-10-31');
    expect(isoDate(dateIn(instant, 'America/Los_Angeles'))).toBe('2026-10-30');
    expect(new Date(startOf(d('2026-10-31'), 'Asia/Shanghai')).toISOString()).toBe(
      '2026-10-30T16:00:00.000Z',
    );
    // The day daylight saving ends in Los Angeles still starts at midnight PDT.
    expect(new Date(startOf(d('2026-11-01'), 'America/Los_Angeles')).toISOString()).toBe(
      '2026-11-01T07:00:00.000Z',
    );
    // Where midnight is skipped, the day starts at the first instant that belongs to it.
    const gap = startOf(d('2026-09-06'), 'America/Santiago');
    expect(isoDate(dateIn(gap, 'America/Santiago'))).toBe('2026-09-06');
    expect(isoDate(dateIn(gap - 1, 'America/Santiago'))).toBe('2026-09-05');
  });

  it('lists every year from the first to this one, newest first', () => {
    expect(years({ month: 2, day: 29 }, 2023, 2025).map(isoDate)).toEqual([
      '2025-02-28',
      '2024-02-29',
      '2023-02-28',
    ]);
  });
});

describe('either side', () => {
  // UTC−11 and UTC+14 without daylight saving: always on different dates.
  const BEHIND = 'Pacific/Pago_Pago';
  const AHEAD = 'Pacific/Kiritimati';
  const at = (iso: string) => Date.parse(iso);
  const either = (...args: Parameters<typeof eitherSide>) => {
    const e = eitherSide(...args);
    const instant = (n: number) => new Date(n).toISOString();
    const bounds = (b: { startsAt: number; endsAt: number }) => [
      instant(b.startsAt),
      instant(b.endsAt),
    ];
    return {
      ...e,
      date: isoDate(e.date),
      own: bounds(e.own),
      partner: e.partner && bounds(e.partner),
    };
  };

  it('[adr:home-anniversary-countdown#2] keeps the day on one’s own side after it ended on the partner’s, with its years', () => {
    // 23:00 UTC: 31 October at UTC−11, already 1 November at UTC+14.
    const now = at('2026-10-31T23:00:00Z');
    const met = { year: 2000, month: 10, day: 31, showCount: false };
    // The partner's date, which `next` counts in, has moved on a year.
    expect(next(met, '2026-11-01')).toMatchObject({ date: '2027-10-31', years: 27 });
    expect(either(met, now, BEHIND, AHEAD)).toEqual({
      date: '2026-10-31',
      type: 'yearly',
      years: 26,
      count: null,
      own: ['2026-10-31T11:00:00.000Z', '2026-11-01T11:00:00.000Z'],
      partner: ['2026-10-30T10:00:00.000Z', '2026-10-31T10:00:00.000Z'],
    });
  });

  it('[adr:home-anniversary-countdown#2] shows the partner’s round day while one’s own side is past it', () => {
    // Day 1000 from 2024-01-01 is 2026-09-26. At 23:00 UTC on 26 September it is still
    // that day at UTC−11 (the partner) and already the 27th, day 1001, at UTC+14.
    const together = counting('2024-01-01');
    const now = at('2026-09-26T23:00:00Z');
    // One's own side has gone on to the next yearly day.
    expect(next(together, '2026-09-27')).toMatchObject({ date: '2027-01-01', type: 'yearly' });
    expect(either(together, now, AHEAD, BEHIND)).toMatchObject({
      date: '2026-09-26',
      type: 'count',
      count: 1000,
      years: null,
      own: ['2026-09-25T10:00:00.000Z', '2026-09-26T10:00:00.000Z'],
      partner: ['2026-09-26T11:00:00.000Z', '2026-09-27T11:00:00.000Z'],
    });
  });

  it('[adr:home-anniversary-countdown#2] bounds a daylight-saving day by its own length on each side', () => {
    // Daylight saving ends in Los Angeles on 1 November 2026: that day lasts 25 hours.
    const birthday = { year: null, month: 11, day: 1, showCount: false };
    expect(
      either(birthday, at('2026-10-20T00:00:00Z'), 'America/Los_Angeles', 'Asia/Shanghai'),
    ).toMatchObject({
      date: '2026-11-01',
      own: ['2026-11-01T07:00:00.000Z', '2026-11-02T08:00:00.000Z'],
      partner: ['2026-10-31T16:00:00.000Z', '2026-11-01T16:00:00.000Z'],
    });
  });

  it('[adr:home-anniversary-countdown#2] without the partner’s zone is one’s own next day, and partner is null', () => {
    const met = { year: 2020, month: 10, day: 31, showCount: true };
    const now = at('2026-10-31T23:00:00Z');
    const e = either(met, now, BEHIND, null);
    expect(e.partner).toBeNull();
    expect(e).toMatchObject(next(met, '2026-10-31'));
    expect(e.own).toEqual(['2026-10-31T11:00:00.000Z', '2026-11-01T11:00:00.000Z']);
  });
});
