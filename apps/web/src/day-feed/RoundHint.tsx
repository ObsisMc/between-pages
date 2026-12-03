import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * Set once this device has stepped through rounds or closed the hint (text-round-numbers D5
 * 第一次的提示). Only in this browser: losing it shows the hint again, nothing more.
 */
const DONE_KEY = 'between-pages:round-steps-hint-done';
/** Done while the browser's storage cannot be written, until the page is left. */
let doneInMemory = false;
/** The hints that could show, first mounted first: only the first one does. */
const claims: symbol[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function done(): boolean {
  if (doneInMemory) return true;
  try {
    return localStorage.getItem(DONE_KEY) !== null;
  } catch {
    return false;
  }
}

/** The rounds were stepped through, or the hint closed: no hint on this device any more. */
export function roundStepsUsed() {
  if (done()) return;
  try {
    localStorage.setItem(DONE_KEY, '1');
  } catch {
    doneInMemory = true;
  }
  notify();
}

/**
 * The one-time hint under a diary that shows more than one round (text-round-numbers D5):
 * how to step through them by touch, else by the wheel. Of the diaries on the page only the
 * first mounted with more than one round shows it, until `roundStepsUsed` or its close
 * button.
 */
export function RoundHint({ rounds }: { rounds: number }) {
  const [id] = useState(() => Symbol('round-hint'));
  const multi = rounds > 1;
  useEffect(() => {
    if (!multi) return;
    claims.push(id);
    notify();
    return () => {
      claims.splice(claims.indexOf(id), 1);
      notify();
    };
  }, [multi, id]);
  const shown = useSyncExternalStore(subscribe, () => claims[0] === id && !done());
  if (!shown) return null;
  const touch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  return (
    <p className="round-hint mt-2 flex items-center gap-1 text-sm text-ink-soft">
      {touch ? '按住一段字左右拖，看写的先后' : '鼠标在字上停一下再滚动滚轮，看前后写的'}
      <button
        type="button"
        className="round-hint-close rounded px-1.5 leading-none"
        aria-label="关闭提示"
        onClick={roundStepsUsed}
      >
        ×
      </button>
    </p>
  );
}
