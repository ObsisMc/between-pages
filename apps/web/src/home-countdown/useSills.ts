import { useAnniversaries, useMinute } from './query.ts';
import { previewSills, sillsAt, type Sills } from './sill.ts';

const EMPTY: Sills = { mine: { items: [], number: null }, theirs: { items: [], number: null } };

/**
 * The two windows' sill items (D8) for the viewer `me`, from the countdown's read. Unbound
 * there is no countdown and so nothing on the sills, and nothing is read.
 */
export function useSills(me: string | undefined, bound: boolean): Sills {
  const view = useAnniversaries(bound && !!me);
  const now = useMinute();
  // `import.meta.env.DEV` is false in production builds, which drop the preview entirely.
  if (import.meta.env.DEV) {
    const preview = previewSills(window.location.search);
    if (preview) return preview;
  }
  if (!bound || !me || !view.data) return EMPTY;
  return sillsAt(view.data.anniversaries, me, now);
}
