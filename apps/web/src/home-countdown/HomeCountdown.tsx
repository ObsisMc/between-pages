import { useState } from 'react';
import { Link } from 'react-router';
import { ChevronDown, PartyPopper } from 'lucide-react';
import { celebrate, reducedMotion } from '../celebrate/index.ts';
import { Button } from '../ui/index.ts';
import {
  basisText,
  dateOf,
  dayCountLine,
  distance,
  distanceText,
  FOLDED_ROWS,
  offersWishes,
  ordered,
  titleText,
  eventText,
} from './countdown.ts';
import { useAnniversaries, useMinute } from './query.ts';
import { useDayConfetti } from './useDayConfetti.ts';

// The home's anniversary countdown under the greeting (home-anniversary-countdown D1–D5):
// the nearest day large, however far, then the others within 60 days as rows, folded after
// three. On the day it throws confetti once per device and keeps "撒花" for more (D7). The
// home mounts it only while the two are bound; a failed read shows nothing.

const monthDay = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number);
  return { long: `${m} 月 ${d} 日`, short: `${m}/${d}` };
};

// Underlined always: a phone has no hover to show these are links.
const quietLink = 'underline underline-offset-4 hover:text-ink';

export function HomeCountdown({ me }: { me: string }) {
  const view = useAnniversaries();
  const now = useMinute();
  const [open, setOpen] = useState(false);
  useDayConfetti(view.data?.anniversaries, now);
  if (!view.data) return null;
  const all = view.data.anniversaries;
  if (all.length === 0)
    return (
      <p className="text-base text-ink-soft">
        还没有纪念日 ·{' '}
        <Link to="/anniversaries" className={quietLink}>
          记下第一天
        </Link>
      </p>
    );
  const [first, ...rest] = ordered(all, now);
  // Every one has ended since the last read; the next one brings what comes after.
  if (!first) return null;
  const big = distance(first, now);
  const count = dayCountLine(all, first, now);
  const rows = open ? rest : rest.slice(0, FOLDED_ROWS);

  return (
    <section aria-label="纪念日倒数">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <p className="font-serif text-5xl leading-none text-warm tabular-nums sm:text-6xl">
          {distanceText(big)}
        </p>
        {/* All day, in the page and over nothing; only confetti, so not under reduced motion. */}
        {big.unit === 'today' && !reducedMotion() && (
          <Button
            type="button"
            variant="outline"
            onClick={() => celebrate()}
            className="h-10 rounded-full px-4"
          >
            <PartyPopper aria-hidden="true" />
            撒花
          </Button>
        )}
      </div>
      <p className="mt-3 text-lg sm:text-xl">
        <Link to={`/anniversaries/${first.id}`} className="underline-offset-4 hover:underline">
          {titleText(first, me, now)}
        </Link>
      </p>
      <p className="mt-1 text-sm text-ink-soft">
        {monthDay(dateOf(first, now)).long} · {basisText(first, now)}
        {offersWishes(first, me) && (
          <>
            {' · '}
            <Link to="/wishes" className={`whitespace-nowrap ${quietLink}`}>
              看看 TA 的心愿
            </Link>
          </>
        )}
      </p>
      {count && <p className="mt-1 text-sm text-ink-soft">{count}</p>}
      {rest.length > 0 && (
        <ul className="mt-5 border-t border-line">
          {rows.map((a) => (
            <li key={a.id} className="border-b border-line">
              <Link
                to={`/anniversaries/${a.id}`}
                className="grid min-h-11 grid-cols-[3rem_1fr_auto] items-center gap-3 py-2 text-base hover:bg-line/30"
              >
                <span className="text-sm text-ink-soft tabular-nums">
                  {monthDay(dateOf(a, now)).short}
                </span>
                <span className="truncate">{eventText(a, me, now)}</span>
                <span className="text-ink-soft tabular-nums">{distanceText(distance(a, now))}</span>
              </Link>
            </li>
          ))}
          {rest.length > FOLDED_ROWS && (
            <li>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="flex min-h-11 w-full cursor-pointer items-center gap-1 text-sm text-ink-soft hover:text-ink"
              >
                {open ? '收起' : `再看 ${rest.length - FOLDED_ROWS} 件`}
                <ChevronDown aria-hidden="true" className={open ? 'size-4 rotate-180' : 'size-4'} />
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
