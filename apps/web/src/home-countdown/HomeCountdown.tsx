import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { callApi } from '../api/client.ts';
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

// The home's anniversary countdown under the greeting (home-anniversary-countdown D1–D5):
// the nearest day large, however far, then the others within 60 days as rows, folded after
// three. The home mounts it only while the two are bound; a failed read shows nothing.

/**
 * The same query the anniversaries page reads (its key and its answer), so a write there
 * refreshes the home too. Read every 5 minutes, as the home line was (D1).
 */
const useAnniversaries = () =>
  useQuery({
    queryKey: ['anniversaries'],
    queryFn: () =>
      callApi('anniversaries', {
        query: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      }),
    refetchInterval: 300_000,
  });

/** The time, moved on every minute, so the countdown changes without a new read (D1). */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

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
      <p className="font-serif text-5xl leading-none text-warm tabular-nums sm:text-6xl">
        {distanceText(big)}
      </p>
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
