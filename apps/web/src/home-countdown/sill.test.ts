import { describe, expect, it } from 'vitest';
import type { CountdownAnniversary } from './countdown.ts';
import { previewSills, sillsAt, type Sills } from './sill.ts';

// The sills' D8 table (home-anniversary-countdown), cell by cell, at a fixed instant: each
// kind of day 5 days out, in its last 24 hours and on the day, and the edges around them.

const ME = '6f1c1d0e-0000-4000-8000-000000000001';
const PARTNER = '6f1c1d0e-0000-4000-8000-000000000002';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-09T12:00:00Z');
const iso = (at: number) => new Date(at).toISOString();
const bounds = (start: number) => ({ startsAt: iso(start), endsAt: iso(start + DAY) });

type Occasion = { type: 'yearly' | 'count'; years: number | null; count: number | null };
const YEARLY: Occasion = { type: 'yearly', years: 3, count: null };
const ROUND: Occasion = { type: 'count', years: null, count: 1000 };

let ids = 0;
/**
 * A day whose `next` starts `startsIn` from NOW on the partner's side and 8 hours later on
 * the viewer's, so it is "today" from NOW + startsIn until a day after NOW + startsIn + 8 h.
 */
function day(
  kind: CountdownAnniversary['kind'],
  startsIn: number,
  daysLeft: number,
  occasion: Occasion = YEARLY,
  over: Partial<CountdownAnniversary> = {},
): CountdownAnniversary {
  const start = NOW + startsIn;
  ids += 1;
  return {
    id: `0d0d0d0d-0000-4000-8000-${String(ids).padStart(12, '0')}`,
    authorId: ME,
    kind,
    birthdayOf: kind === 'birthday' ? PARTNER : null,
    name: kind === 'other' ? '认识' : null,
    note: null,
    year: 2020,
    month: 1,
    day: 1,
    dateSet: null,
    showCount: occasion.type === 'count',
    countSet: null,
    reminder: 7,
    basis: 'partner',
    dayCount: null,
    next: { date: iso(start).slice(0, 10), ...bounds(start), ...occasion, daysLeft },
    eitherSide: {
      date: iso(start).slice(0, 10),
      ...occasion,
      own: bounds(start + 8 * HOUR),
      partner: bounds(start),
    },
    due: true,
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    unread: null,
    mark: 0,
    ...over,
  };
}

const at = (a: CountdownAnniversary[], now = NOW) => sillsAt(a, ME, now);
const items = (s: Sills) => ({ mine: s.mine.items, theirs: s.theirs.items });
const same = (list: string[], number: number | null = null) => ({
  mine: { items: list, number },
  theirs: { items: list, number },
});

// Five days out, an hour into its last 24, and its first hour on the partner's side.
const SOON = { startsIn: 5 * DAY - 2 * HOUR, daysLeft: 5 };
const LAST_DAY = { startsIn: 23 * HOUR, daysLeft: 1 };
const ON_THE_DAY = { startsIn: -HOUR, daysLeft: 0 };

describe('sillsAt', () => {
  describe('[adr:home-anniversary-countdown#8] a birthday', () => {
    it("within 7 days puts a gift on the giver's sill only", () => {
      const theirs = day('birthday', SOON.startsIn, SOON.daysLeft);
      expect(items(at([theirs]))).toEqual({ mine: ['gift'], theirs: [] });
      const mine = day('birthday', SOON.startsIn, SOON.daysLeft, YEARLY, { birthdayOf: ME });
      expect(items(at([mine]))).toEqual({ mine: [], theirs: ['gift'] });
    });

    it('in its last 24 hours puts balloons on both', () => {
      const a = day('birthday', LAST_DAY.startsIn, LAST_DAY.daysLeft);
      expect(at([a])).toEqual(same(['balloon']));
      // Under an hour left is still the last 24 hours.
      expect(at([a], NOW + 22.5 * HOUR)).toEqual(same(['balloon']));
    });

    it('on the day puts the cake by the birthday person, hats and bunting on both', () => {
      const theirs = day('birthday', ON_THE_DAY.startsIn, ON_THE_DAY.daysLeft);
      expect(items(at([theirs]))).toEqual({
        mine: ['hat', 'bunting'],
        theirs: ['hat', 'bunting', 'cake'],
      });
      const mine = day('birthday', ON_THE_DAY.startsIn, 0, YEARLY, { birthdayOf: ME });
      expect(items(at([mine]))).toEqual({
        mine: ['hat', 'bunting', 'cake'],
        theirs: ['hat', 'bunting'],
      });
    });
  });

  describe('[adr:home-anniversary-countdown#8] the together day and other yearly days', () => {
    it.each(['together', 'other'] as const)('%s: a letter each within 7 days', (kind) => {
      expect(at([day(kind, SOON.startsIn, SOON.daysLeft)])).toEqual(same(['letter']));
    });

    it.each(['together', 'other'] as const)('%s: balloons in the last 24 hours', (kind) => {
      expect(at([day(kind, LAST_DAY.startsIn, LAST_DAY.daysLeft)])).toEqual(same(['balloon']));
    });

    it.each(['together', 'other'] as const)(
      '%s: flowers each, hats and bunting on the day',
      (kind) => {
        expect(at([day(kind, ON_THE_DAY.startsIn, 0)])).toEqual(
          same(['hat', 'bunting', 'flowers']),
        );
      },
    );
  });

  describe('[adr:home-anniversary-countdown#8] a round day', () => {
    it('within 7 days puts a desk calendar on each sill showing the days left', () => {
      expect(at([day('together', SOON.startsIn, SOON.daysLeft, ROUND)])).toEqual(
        same(['calendar'], 5),
      );
    });

    it('in its last 24 hours puts balloons on both', () => {
      expect(at([day('together', LAST_DAY.startsIn, 1, ROUND)])).toEqual(same(['balloon']));
    });

    it("on the day puts a flag with the server's round number on each", () => {
      // Only the viewer's side is still on the day: `next` has moved on to the following
      // round day, and the flag must say the one that is today (D3).
      const a = day('together', -20 * HOUR, 0, ROUND, {
        next: {
          date: '2029-09-05',
          ...bounds(NOW + 1000 * DAY),
          type: 'count',
          years: null,
          count: 2000,
          daysLeft: 1000,
        },
      });
      expect(at([a])).toEqual(same(['hat', 'bunting', 'flag'], 1000));
    });

    it('counts as a round day even on a birthday', () => {
      expect(at([day('birthday', ON_THE_DAY.startsIn, 0, ROUND)])).toEqual(
        same(['hat', 'bunting', 'flag'], 1000),
      );
    });
  });

  describe('[adr:home-anniversary-countdown#8] what decides', () => {
    it('puts nothing beyond 7 days, and the gift from day 7', () => {
      expect(at([day('birthday', 8 * DAY - 2 * HOUR, 8)])).toEqual(same([]));
      expect(items(at([day('birthday', 7 * DAY - 2 * HOUR, 7)]))).toEqual({
        mine: ['gift'],
        theirs: [],
      });
    });

    it('takes only the nearest day, in the countdown order', () => {
      const birthday = day('birthday', 2 * DAY, 2);
      const together = day('together', 4 * DAY, 4);
      expect(items(at([together, birthday]))).toEqual({ mine: ['gift'], theirs: [] });
      // On the day both are today, the birthday comes first.
      const today = [day('together', -HOUR, 0), day('birthday', -HOUR, 0)];
      expect(items(at(today)).theirs).toContain('cake');
    });

    it('is empty without anniversaries, and when the nearest has ended before the next read', () => {
      expect(at([])).toEqual(same([]));
      // Past both sides' bounds and `next`: the next read brings the following year.
      expect(at([day('together', -2 * DAY, 0)])).toEqual(same([]));
    });
  });
});

describe('previewSills', () => {
  it('puts the named items on both sills, and is nothing without real names', () => {
    expect(previewSills('?decor=cake,hat,bunting')).toEqual(same(['cake', 'hat', 'bunting'], 5));
    expect(previewSills('?decor=flag')).toEqual(same(['flag'], 1000));
    expect(previewSills('?decor=cat')).toBeNull();
    expect(previewSills('')).toBeNull();
  });
});
