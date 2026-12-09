import { useEffect, useRef } from 'react';
import { celebrate, reducedMotion } from '../celebrate/index.ts';
import { isToday, type CountdownAnniversary } from './countdown.ts';

// The day's own confetti (home-anniversary-countdown D7): once per time of an anniversary on
// each device, the first time the home shows it as today. Played here only and never sent
// anywhere (D10).

/** The record of one time having been celebrated on this device: its id and that day's date. */
export const celebratedKey = (a: CountdownAnniversary) =>
  `bp-celebrated:${a.id}:${a.eitherSide.date}`;

// Without storage (private modes, a blocked or full one) nothing is remembered past this
// visit, so the day celebrates again on every opening (D7 accepts that).
function remembered(key: string) {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}
function remember(key: string) {
  try {
    localStorage.setItem(key, '1');
  } catch {
    // As above: the visit's own record still keeps it to once while the home stays open.
  }
}

/**
 * Throws one burst across the page when an anniversary is today (D3) and that time has not
 * been celebrated on this device, then records every such time: several on one day share a
 * burst. Checked at each read and each minute's redraw, so a day that begins while the home
 * stays open is celebrated then; and again when the page becomes visible, while it is
 * hidden (a background tab, an app sent away) nothing is thrown unseen. Under reduced motion
 * nothing is thrown or recorded (invariant 10).
 */
export function useDayConfetti(all: CountdownAnniversary[] | undefined, now: number) {
  // This visit's own record, for when storage cannot keep one.
  const thrown = useRef(new Set<string>());
  useEffect(() => {
    if (!all) return;
    const check = () => {
      if (document.visibilityState !== 'visible' || reducedMotion()) return;
      const at = Date.now();
      const fresh = all
        .filter((a) => isToday(a, at))
        .map(celebratedKey)
        .filter((key) => !thrown.current.has(key) && !remembered(key));
      if (fresh.length === 0) return;
      for (const key of fresh) {
        thrown.current.add(key);
        remember(key);
      }
      celebrate();
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [all, now]);

  // Development builds only (D11): `?celebrate` throws the burst on every opening, whatever
  // the day, for manual acceptance. `import.meta.env.DEV` is false in production builds,
  // which drop this entirely.
  const previewed = useRef(false);
  useEffect(() => {
    if (!import.meta.env.DEV || previewed.current) return;
    if (!new URLSearchParams(window.location.search).has('celebrate')) return;
    previewed.current = true;
    celebrate();
  }, []);
}
