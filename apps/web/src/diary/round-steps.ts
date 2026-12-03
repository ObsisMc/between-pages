import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ROUND_REST_MS, createRoundSteps, passageToReveal } from '@between-pages/collab';
import { roundStepsUsed } from '../day-feed/index.ts';
import type { DiarySession } from './session.ts';

/** The round a drag or the wheel looks at, and whether its label shows (D5 位置提示). */
export type StepLabel = { round: number; count: number; shown: boolean };

/**
 * The editor's gestures that step through the writing rounds, by `createRoundSteps` on the
 * events over `place`: once the mouse has rested `ROUND_REST_MS` on a numbered character,
 * the label shows and the wheel moves a round at a time until the mouse moves on, leaves,
 * Escape or a key is pressed (rest-then-wheel-rounds D1); a finger dragging sideways from
 * the text looks at the rounds until it lifts (text-round-numbers D5). Each step brings a
 * round that is wholly off screen into view; a step, not the rest, ends the one-time hint
 * (`roundStepsUsed`). Give it the mouse's moves (`moved`) and its leaving (`left`).
 */
export function useRoundSteps(
  place: RefObject<HTMLElement | null>,
  session: RefObject<DiarySession | null>,
) {
  const [steps] = useState(createRoundSteps);
  const [label, setLabel] = useState<StepLabel | null>(null);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Where the mouse is, for the round under it once it has rested. */
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const hideLabel = () => setLabel((was) => was && { ...was, shown: false });

  /** The hold ended: the wheel scrolls again and the hover shows. */
  const release = () => {
    session.current?.holdRound(null);
    hideLabel();
  };
  const awaitRest = useCallback(() => {
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(() => {
      const opened = session.current;
      const at = mouse.current;
      if (!opened || !at) return;
      const count = opened.roundCount();
      const round = steps.rest(performance.now(), opened.roundAt({ left: at.x, top: at.y }), count);
      if (round === null) return;
      opened.holdRound(round);
      setLabel({ round, count, shown: true });
    }, ROUND_REST_MS);
  }, [session, steps]);

  useEffect(() => {
    const element = place.current;
    if (!element) return;
    const hide = () => setLabel((was) => was && { ...was, shown: false });
    const end = () => {
      session.current?.holdRound(null);
      hide();
    };
    const wheel = (event: WheelEvent) => {
      const opened = session.current;
      if (!opened) return;
      const count = opened.roundCount();
      const was = steps.held();
      const round = steps.wheel(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          time: performance.now(),
        },
        count,
      );
      if (round === null) {
        // The page scrolled the text under the mouse: it rests anew.
        if (was === null) awaitRest();
        return;
      }
      event.preventDefault();
      opened.holdRound(round);
      setLabel({ round, count, shown: true });
      roundStepsUsed();
      if (round !== was) reveal(element);
    };
    // Typing ends the hold as it hides the hover; Escape too, until the mouse moves.
    const key = () => {
      if (steps.held() === null) return;
      steps.left();
      end();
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
      setLabel({ round, count: opened.roundCount(), shown: true });
      roundStepsUsed();
      reveal(element);
    };
    // A long press that selects, here or anywhere, is the system's, not a drag.
    const selectionChanged = () => {
      if (!(document.getSelection()?.isCollapsed ?? true)) endDrag();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('keydown', key);
    element.addEventListener('touchstart', touchStart, { passive: true });
    element.addEventListener('touchmove', touchMove, { passive: false });
    element.addEventListener('touchend', endDrag);
    element.addEventListener('touchcancel', endDrag);
    document.addEventListener('keydown', escape);
    document.addEventListener('selectionchange', selectionChanged);
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') key();
    }
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('keydown', key);
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('touchmove', touchMove);
      element.removeEventListener('touchend', endDrag);
      element.removeEventListener('touchcancel', endDrag);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('selectionchange', selectionChanged);
      clearTimeout(restTimer.current);
    };
  }, [place, session, steps, awaitRest]);

  return {
    label,
    /** The mouse moved over the editor: far enough, it ends a hold and rests anew. */
    moved(point: { x: number; y: number }) {
      mouse.current = point;
      if (steps.pointed({ ...point, time: performance.now() })) release();
      if (steps.held() === null) awaitRest();
    },
    /** The mouse left the editor. */
    left() {
      mouse.current = null;
      clearTimeout(restTimer.current);
      if (steps.left()) release();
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
