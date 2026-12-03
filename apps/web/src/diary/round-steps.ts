import { useEffect, useRef, useState, type RefObject } from 'react';
import { createRoundSteps, passageToReveal } from '@between-pages/collab';
import { roundStepsUsed } from '../day-feed/index.ts';
import type { DiarySession } from './session.ts';

/** The round a drag or the wheel looks at, and whether its label shows (D5 位置提示). */
export type StepLabel = { round: number; count: number; shown: boolean };

/** How long the label stays after the wheel's last step; a drag shows it until it ends. */
const LABEL_MS = 1_200;

/**
 * The editor's gestures that step through the writing rounds (text-round-numbers D5), by
 * `createRoundSteps` on the events over `place`: after a plain click on a round
 * (`clicked`), the wheel moves the click a round at a time while the mouse stays where it
 * clicked (`moved`, `left`); a finger dragging sideways from the text looks at the rounds
 * until it lifts. Each step brings a round that is wholly off screen into view and gives a
 * `label`; `stepped` is the round the wheel moved the click to, null while it is the
 * clicked character's. Any use ends the one-time hint (`roundStepsUsed`).
 */
export function useRoundSteps(
  place: RefObject<HTMLElement | null>,
  session: RefObject<DiarySession | null>,
) {
  const [steps] = useState(createRoundSteps);
  const [label, setLabel] = useState<StepLabel | null>(null);
  const [stepped, setStepped] = useState<number | null>(null);
  /** The wheel moved the click since it was made, so it holds a round of its own. */
  const wheeled = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideLabel = () => setLabel((was) => was && { ...was, shown: false });

  useEffect(() => {
    const element = place.current;
    if (!element) return;
    const hide = () => setLabel((was) => was && { ...was, shown: false });
    const show = (round: number, count: number) => {
      clearTimeout(timer.current);
      setLabel({ round, count, shown: true });
      roundStepsUsed();
    };
    const wheel = (event: WheelEvent) => {
      const opened = session.current;
      if (!opened) return;
      const count = opened.roundCount();
      const was = opened.clickedRound();
      const round = steps.wheel(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          time: event.timeStamp,
        },
        was,
        count,
      );
      if (round === null) return;
      event.preventDefault();
      wheeled.current = true;
      opened.stepRound(round, true);
      setStepped(round);
      show(round, count);
      timer.current = setTimeout(hide, LABEL_MS);
      if (round !== was) reveal(element);
    };
    const endDrag = () => {
      if (!steps.touchEnd()) return;
      session.current?.dragRound(null);
      hide();
    };
    const touchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      const opened = session.current;
      if (event.touches.length !== 1 || !touch || !opened) return endDrag();
      const count = opened.roundCount();
      const round =
        count > 1 ? opened.roundUnder({ left: touch.clientX, top: touch.clientY }) : null;
      const point = { x: touch.clientX, y: touch.clientY, time: event.timeStamp };
      steps.touchStart(point, round, count, element.clientWidth);
    };
    const touchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      const round = steps.touchMove({ x: touch.clientX, y: touch.clientY, time: event.timeStamp });
      if (round === null) return;
      // The browser already scrolls with this finger: the drag gives way.
      if (!event.cancelable) return endDrag();
      event.preventDefault();
      const opened = session.current;
      if (!opened) return;
      opened.dragRound(round);
      show(round, opened.roundCount());
      reveal(element);
    };
    // A long press that selects, here or anywhere, is the system's, not a drag.
    const selectionChanged = () => {
      if (!(document.getSelection()?.isCollapsed ?? true)) endDrag();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('touchstart', touchStart, { passive: true });
    element.addEventListener('touchmove', touchMove, { passive: false });
    element.addEventListener('touchend', endDrag);
    element.addEventListener('touchcancel', endDrag);
    document.addEventListener('selectionchange', selectionChanged);
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('touchmove', touchMove);
      element.removeEventListener('touchend', endDrag);
      element.removeEventListener('touchcancel', endDrag);
      document.removeEventListener('selectionchange', selectionChanged);
      clearTimeout(timer.current);
    };
  }, [place, session, steps]);

  /** The mouse stopped holding the wheel: the stepped round stays as the click's. */
  const release = () => {
    const round = session.current?.clickedRound() ?? null;
    if (wheeled.current && round !== null) session.current?.stepRound(round, false);
    hideLabel();
  };

  return {
    label,
    stepped,
    /** A plain click looked at `round` at a window point; a null point holds nothing. */
    clicked(point: { x: number; y: number } | null, round: number | null) {
      steps.clicked(point, round, session.current?.roundCount() ?? 0);
      wheeled.current = false;
      setStepped(null);
    },
    /** The mouse moved over the editor: far enough from the click, the wheel scrolls again. */
    moved(point: { x: number; y: number }) {
      if (steps.moved(point)) release();
    },
    /** The mouse left the editor. */
    left() {
      if (!steps.holding()) return;
      steps.clicked(null, null, 0);
      release();
    },
  };
}

/**
 * Brings the rounds looked at into view when every passage of them is off it (D5 位置提示):
 * the closest one, smoothly unless reduced motion is asked for.
 */
function reveal(root: HTMLElement) {
  const passages = [...root.querySelectorAll('.round-current')];
  const at = passageToReveal(
    passages.map((passage) => passage.getBoundingClientRect()),
    visibleExtent(root),
  );
  if (at === null) return;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  passages[at]!.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
}

/** The part of the window's height an element can show in, inside the boxes that clip it. */
function visibleExtent(element: HTMLElement) {
  let top = 0;
  let bottom = window.innerHeight;
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(box).overflowY)) continue;
    const rect = box.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
}
