import type { ResponseOf } from '@between-pages/contracts';

// The rules of the home's anniversary countdown (home-anniversary-countdown D1–D5): which
// days show, in what order, and how each is said at a given instant. Pure, so every rule is
// tested at chosen instants; the component only asks the time.

export type CountdownAnniversary = ResponseOf<'anniversaries'>['anniversaries'][number];

/** Rows beyond the nearest one reach this many days ahead (D1). */
export const HORIZON_DAYS = 60;
/** Rows shown before "再看 N 件" (D1). */
export const FOLDED_ROWS = 3;

const HOUR = 3_600_000;
const KIND_ORDER = { birthday: 0, together: 1, other: 2 } as const;

type Bounds = { startsAt: string; endsAt: string };
const within = (b: Bounds | null, now: number) =>
  !!b && Date.parse(b.startsAt) <= now && now < Date.parse(b.endsAt);

/** On which side the day is today (D3): only the server's bounds decide, never a local guess. */
export function todayOn(a: CountdownAnniversary, now: number) {
  return { own: within(a.eitherSide.own, now), partner: within(a.eitherSide.partner, now) };
}

export const isToday = (a: CountdownAnniversary, now: number) => {
  const on = todayOn(a, now);
  return on.own || on.partner;
};

export type Distance =
  | { unit: 'today' }
  | { unit: 'hours'; n: number }
  | { unit: 'under-an-hour' }
  | { unit: 'days'; n: number }
  /** `next` has ended since the last read; the next read brings the one after. */
  | { unit: 'past' };

/**
 * How far the day is at `now`: today on either side (D3); else counted in its basis zone
 * (partner-local-dates D1), in hours over its last 24 (D5), else in whole days.
 */
export function distance(a: CountdownAnniversary, now: number): Distance {
  if (isToday(a, now)) return { unit: 'today' };
  if (now >= Date.parse(a.next.endsAt)) return { unit: 'past' };
  const left = Date.parse(a.next.startsAt) - now;
  if (left < HOUR) return { unit: 'under-an-hour' };
  if (left < 24 * HOUR) return { unit: 'hours', n: Math.ceil(left / HOUR) };
  return { unit: 'days', n: a.next.daysLeft };
}

export function distanceText(d: Distance): string {
  if (d.unit === 'today') return '今天';
  if (d.unit === 'under-an-hour') return '不到 1 小时';
  if (d.unit === 'hours') return `${d.n} 小时后`;
  return d.unit === 'days' ? `${d.n} 天后` : '';
}

/**
 * The anniversaries the block shows at `now`, nearest first (D1): those that are today on
 * either side, then the rest by when `next` starts; on one day birthdays, the together day,
 * then the rest. The first is always kept however far; the others only within
 * `HORIZON_DAYS`. One whose `next` has ended waits for the next read.
 */
export function ordered(all: CountdownAnniversary[], now: number): CountdownAnniversary[] {
  const kind = (a: CountdownAnniversary, b: CountdownAnniversary) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  const today = all.filter((a) => isToday(a, now)).sort(kind);
  const rest = all
    .filter((a) => !isToday(a, now) && distance(a, now).unit !== 'past')
    .sort((a, b) => Date.parse(a.next.startsAt) - Date.parse(b.next.startsAt) || kind(a, b));
  const [first, ...others] = [...today, ...rest];
  if (!first) return [];
  return [first, ...others.filter((a) => isToday(a, now) || a.next.daysLeft <= HORIZON_DAYS)];
}

type Occasion = Pick<CountdownAnniversary['next'], 'type' | 'years' | 'count'>;

/**
 * Which time of it comes: on the day the server's `eitherSide`, whose years and count are
 * right even after the basis side has moved on (D3); otherwise `next`.
 */
const occasionOf = (a: CountdownAnniversary, now: number): Occasion =>
  isToday(a, now) ? a.eitherSide : a.next;

/** "TA 的生日", "你的 28 岁生日", "在一起 2 周年", "在一起第 1000 天", or an `other` day's name. */
export function eventText(a: CountdownAnniversary, me: string, now: number): string {
  const { type, years, count } = occasionOf(a, now);
  if (a.kind === 'birthday') {
    const whose = a.birthdayOf === me ? '你的' : 'TA 的';
    return type === 'yearly' && years ? `${whose} ${years} 岁生日` : `${whose}生日`;
  }
  const what = a.kind === 'together' ? '在一起' : a.name!;
  if (type === 'count') return `${what}第 ${count} 天`;
  if (years) return `${what} ${years} 周年`;
  return a.kind === 'together' ? '在一起的日子' : what;
}

/** The big line's name: "今天是 TA 的生日" on the day, else the name alone (D1). */
export function titleText(a: CountdownAnniversary, me: string, now: number): string {
  const event = eventText(a, me, now);
  if (!isToday(a, now)) return event;
  // A space between Chinese and a following Latin letter or digit, as elsewhere.
  return `今天是${/^[A-Za-z0-9]/.test(event) ? ' ' : ''}${event}`;
}

const BASIS_NOTE: Record<CountdownAnniversary['basis'], string> = {
  own: '按你这边的日期',
  partner: '按 TA 那边的日期',
  unknown: 'TA 那边的时区未知，按你这边的日期',
};

/** Whose date the big line goes by (D1, D3): on the day, the side where it is today. */
export function basisText(a: CountdownAnniversary, now: number): string {
  const on = todayOn(a, now);
  if (on.partner && !on.own) return BASIS_NOTE.partner;
  if (on.own && !on.partner && a.basis !== 'unknown') return BASIS_NOTE.own;
  return BASIS_NOTE[a.basis];
}

/** The date the big line is about: the day itself on the day, else `next`'s. */
export const dateOf = (a: CountdownAnniversary, now: number) =>
  isToday(a, now) ? a.eitherSide.date : a.next.date;

/** Only one's own birthday comes without the link to the partner's wishes (D1). */
export const offersWishes = (a: CountdownAnniversary, me: string) =>
  !(a.kind === 'birthday' && a.birthdayOf === me);

/**
 * "在一起第 N 天" every day (D4), unless the big line is already a round day of the
 * together day: on one's own side alone `dayCount` is still the day before.
 */
export function dayCountLine(
  all: CountdownAnniversary[],
  nearest: CountdownAnniversary | undefined,
  now: number,
): string | null {
  const together = all.find((a) => a.kind === 'together' && a.dayCount !== null);
  if (!together) return null;
  if (nearest?.id === together.id && isToday(together, now) && together.eitherSide.type === 'count')
    return null;
  return `在一起第 ${together.dayCount} 天`;
}
