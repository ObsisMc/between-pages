import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { callApi } from '../api/client.ts';

/**
 * The same query the anniversaries page reads (its key and its answer), so a write there
 * refreshes the home too. Read every 5 minutes, as the home line was (D1); the countdown and
 * the sills share one read.
 */
export const useAnniversaries = (enabled = true) =>
  useQuery({
    queryKey: ['anniversaries'],
    queryFn: () =>
      callApi('anniversaries', {
        query: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      }),
    refetchInterval: 300_000,
    enabled,
  });

/** The time, moved on every minute, so the countdown changes without a new read (D1). */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
