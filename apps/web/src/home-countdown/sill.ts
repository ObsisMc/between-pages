import type { Sill, SillItem } from '../windows/index.ts';
import { distance, ordered, type CountdownAnniversary } from './countdown.ts';

// Which items the two sills carry (home-anniversary-countdown D8): only the nearest day, in
// the countdown's own order and from the instants its big line uses, so the sills never
// disagree with what it says. Pure, so the table is tested cell by cell at chosen instants.

/** Items appear this many days before the day, the "还剩 7 天以内" column of D8. */
export const SILL_DAYS = 7;

/** The viewer's sill and the partner's. */
export type Sills = { mine: Sill; theirs: Sill };

const none: Sill = { items: [], number: null };
const both = (items: SillItem[], number: number | null = null): Sills => ({
  mine: { items, number },
  theirs: { items, number },
});
const PARTY: SillItem[] = ['hat', 'bunting'];

export function sillsAt(all: CountdownAnniversary[], me: string, now: number): Sills {
  const [nearest] = ordered(all, now);
  if (!nearest) return { mine: none, theirs: none };
  const d = distance(nearest, now);
  // On the day (D3) the time that is today on either side; else the one counted down to.
  const occasion = d.unit === 'today' ? nearest.eitherSide : nearest.next;
  const round = occasion.type === 'count';
  const birthday = nearest.kind === 'birthday' && !round;
  // The birthday person's sill, and the other one: the giver's.
  const toBirthday = (theirs: SillItem[], others: SillItem[]): Sills =>
    nearest.birthdayOf === me
      ? { mine: { items: theirs, number: null }, theirs: { items: others, number: null } }
      : { mine: { items: others, number: null }, theirs: { items: theirs, number: null } };

  if (d.unit === 'today') {
    if (round) return both([...PARTY, 'flag'], occasion.count);
    if (birthday) return toBirthday([...PARTY, 'cake'], PARTY);
    return both([...PARTY, 'flowers']);
  }
  if (d.unit === 'hours' || d.unit === 'under-an-hour') return both(['balloon']);
  if (d.unit !== 'days' || d.n > SILL_DAYS) return { mine: none, theirs: none };
  if (round) return both(['calendar'], d.n);
  if (birthday) return toBirthday([], ['gift']);
  return both(['letter']);
}

// Every item, for the development preview below to accept only real names.
const ITEMS: Record<SillItem, true> = {
  gift: true,
  letter: true,
  calendar: true,
  balloon: true,
  cake: true,
  flowers: true,
  flag: true,
  hat: true,
  bunting: true,
};

/**
 * Development builds only (D11): `?decor=cake,hat,bunting` puts the named items on both sills,
 * a calendar showing 5 and a flag 1000, for close-ups in manual acceptance. Null without it.
 */
export function previewSills(search: string): Sills | null {
  const names = new URLSearchParams(search).get('decor')?.split(',') ?? [];
  const items = names.filter((n): n is SillItem => n in ITEMS);
  if (items.length === 0) return null;
  return both(items, items.includes('flag') ? 1000 : 5);
}
