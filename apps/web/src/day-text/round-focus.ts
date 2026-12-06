import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  ROUND_REST_MS,
  createRoundSteps,
  inRoundFocus,
  nearestRound,
  passageToReveal,
  roundFocus,
  type RoundFocus,
} from '@between-pages/collab';

/** The round looked at by a drag or the wheel, and whether its label shows (D5 位置提示). */
export type RoundStepLabel = { round: number; count: number; shown: boolean };

/**
 * The piece of a read-only text an event target is in: an element of `root` carrying
 * `data-from`, its first text index; a number, a line's box or a list marker is none.
 */
function pieceOf(target: EventTarget | null, root: HTMLElement): Element | null {
  const piece = target instanceof Element ? target.closest('[data-from]') : null;
  return piece && root.contains(piece) ? piece : null;
}

/** The displayed round of a read-only text piece, which carries it as `data-round`. */
const roundOf = (target: EventTarget | null, root: HTMLElement | null): number | null => {
  const piece = root && pieceOf(target, root);
  const round = piece instanceof HTMLElement ? piece.dataset.round : undefined;
  return round === undefined ? null : Number(round);
};

/**
 * The text of `piece` that `range` selects, numbers left out. A range that only touches it,
 * starting at its end or ending at its start, selects none of it.
 */
function selectedText(range: Range, piece: HTMLElement): string {
  if (!range.intersectsNode(piece)) return '';
  const part = document.createRange();
  part.selectNodeContents(piece);
  if (part.comparePoint(range.startContainer, range.startOffset) === 0)
    part.setStart(range.startContainer, range.startOffset);
  if (part.comparePoint(range.endContainer, range.endOffset) === 0)
    part.setEnd(range.endContainer, range.endOffset);
  const copy = part.cloneContents();
  copy.querySelectorAll('sup').forEach((number) => number.remove());
  return copy.textContent ?? '';
}

/** The pieces of a read-only text, in order, with their displayed rounds. */
const piecesOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-from]')];

const countOf = (root: HTMLElement | null) =>
  root ? Math.max(0, ...piecesOf(root).map((piece) => Number(piece.dataset.round ?? 0))) : 0;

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

/**
 * Which writing rounds of a read-only text are looked at (text-round-numbers D5), for the
 * feed and a history version, first of: the round a finger drags to, the round the wheel
 * holds, those of a selection reaching into `root`, the round of the piece under the mouse,
 * the click's (the tapped piece's). Pieces are `root`'s elements with `data-from`, in text
 * order, carrying their displayed round as `data-round`. A click lasts until a press outside
 * `root`, a double click or Escape; a finger has no hover. Once the mouse has rested
 * `ROUND_REST_MS` on a numbered piece the wheel steps rounds, with the `label` shown, until
 * the mouse moves on, leaves or Escape (rest-then-wheel-rounds D1); a finger dragging
 * sideways from a piece steps until it lifts (`createRoundSteps`). A step brings an
 * off-screen round into view; `onStep` hears each one. `root` holds its element from the
 * first render on; spread `handlers` on it.
 */
export function useRoundFocus(
  root: RefObject<HTMLElement | null>,
  onStep?: () => void,
): {
  focus: RoundFocus | null;
  label: RoundStepLabel | null;
  handlers: {
    onPointerMove: (event: PointerEvent) => void;
    onPointerLeave: () => void;
    onClick: (event: MouseEvent) => void;
  };
} {
  const [hovered, setHovered] = useState<number | null>(null);
  const [tapped, setTapped] = useState<number | null>(null);
  const [held, setHeld] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  /** Undefined while nothing is selected in `root`; null for a selection with no round. */
  const [selected, setSelected] = useState<RoundFocus | null | undefined>(undefined);
  const [label, setLabel] = useState<RoundStepLabel | null>(null);
  const [steps] = useState(createRoundSteps);
  const onStepNow = useRef(onStep);
  useEffect(() => {
    onStepNow.current = onStep;
  });
  /** A step changed the round: bring it into view once drawn. */
  const stepped = useRef(false);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Where the mouse is and what it was over, for the round under it once it has rested. */
  const mouse = useRef<{ x: number; y: number; target: EventTarget | null } | null>(null);

  const hideLabel = () => setLabel((was) => was && { ...was, shown: false });
  const release = useCallback(() => {
    setHeld(null);
    setLabel((was) => was && { ...was, shown: false });
  }, []);
  /** Looks for the mouse resting on `element`, the text's root. */
  const awaitRest = useCallback(
    (element: HTMLElement | null) => {
      clearTimeout(restTimer.current);
      restTimer.current = setTimeout(() => {
        const at = mouse.current;
        if (!element || !at) return;
        // The page may have scrolled another piece under the mouse since it last moved.
        const target = document.elementFromPoint?.(at.x, at.y) ?? at.target;
        const count = countOf(element);
        const round = steps.rest(performance.now(), roundOf(target, element), count);
        if (round === null) return;
        setHeld(round);
        setLabel({ round, count, shown: true });
      }, ROUND_REST_MS);
    },
    [steps],
  );

  useEffect(() => {
    const endDrag = () => {
      if (!steps.touchEnd()) return;
      setDragged(null);
      hideLabel();
    };
    const selectionChanged = () => {
      const selection = document.getSelection();
      const element = root.current;
      const range = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
      if (range) endDrag();
      if (!element || !range || !range.intersectsNode(element)) return setSelected(undefined);
      const focus = roundFocus(
        [...element.querySelectorAll<HTMLElement>('[data-round]')]
          .filter((piece) => /[^\n]/.test(selectedText(range, piece)))
          .map((piece) => Number(piece.dataset.round)),
      );
      setSelected((was) =>
        was !== undefined && was?.first === focus?.first && was?.last === focus?.last ? was : focus,
      );
    };
    const pressOutside = (event: Event) => {
      if (root.current?.contains(event.target as Node | null)) return;
      setTapped(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setTapped(null);
      setHovered(null);
      if (steps.left()) release();
    };
    document.addEventListener('selectionchange', selectionChanged);
    document.addEventListener('pointerdown', pressOutside, true);
    document.addEventListener('keydown', escape);
    const element = root.current;
    if (!element)
      return () => {
        document.removeEventListener('selectionchange', selectionChanged);
        document.removeEventListener('pointerdown', pressOutside, true);
        document.removeEventListener('keydown', escape);
      };

    const wheel = (event: WheelEvent) => {
      const count = countOf(element);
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
        if (was === null) awaitRest(element);
        return;
      }
      event.preventDefault();
      setHeld(round);
      setLabel({ round, count, shown: true });
      stepped.current = round !== was;
      onStepNow.current?.();
    };
    const touchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch) return endDrag();
      const pieces = piecesOf(element);
      const piece = pieceOf(touch.target, element);
      const count = countOf(element);
      const round =
        piece && count > 1
          ? nearestRound(
              pieces.map((p) => (p.dataset.round === undefined ? null : Number(p.dataset.round))),
              pieces.indexOf(piece as HTMLElement),
            )
          : null;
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
      setDragged(round);
      setLabel({ round, count: countOf(element), shown: true });
      stepped.current = true;
      onStepNow.current?.();
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('touchstart', touchStart, { passive: true });
    element.addEventListener('touchmove', touchMove, { passive: false });
    element.addEventListener('touchend', endDrag);
    element.addEventListener('touchcancel', endDrag);
    return () => {
      document.removeEventListener('selectionchange', selectionChanged);
      document.removeEventListener('pointerdown', pressOutside, true);
      document.removeEventListener('keydown', escape);
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', touchStart);
      element.removeEventListener('touchmove', touchMove);
      element.removeEventListener('touchend', endDrag);
      element.removeEventListener('touchcancel', endDrag);
      clearTimeout(restTimer.current);
    };
  }, [root, steps, release, awaitRest]);

  useLayoutEffect(() => {
    if (!stepped.current || !root.current) return;
    stepped.current = false;
    reveal(root.current);
  });

  const focus =
    dragged !== null
      ? roundFocus([dragged])
      : held !== null
        ? roundFocus([held])
        : selected !== undefined
          ? selected
          : roundFocus([hovered ?? tapped]);
  return {
    focus,
    label,
    handlers: {
      onPointerMove: (event) => {
        if (event.pointerType === 'touch') return;
        setHovered(roundOf(event.target, root.current));
        mouse.current = { x: event.clientX, y: event.clientY, target: event.target };
        if (steps.pointed({ x: event.clientX, y: event.clientY, time: performance.now() }))
          release();
        if (steps.held() === null) awaitRest(root.current);
      },
      onPointerLeave: () => {
        setHovered(null);
        mouse.current = null;
        clearTimeout(restTimer.current);
        if (steps.left()) release();
      },
      onClick: (event) => {
        // Only a plain click: not a drag that selected text, nor a double click's second press.
        if (event.detail > 1) return setTapped(null);
        if (!(document.getSelection()?.isCollapsed ?? true)) return;
        setTapped(roundOf(event.target, root.current));
      },
    },
  };
}

/** The class that tints a piece of a round under a focus, or none (D5). */
export function roundClass(round: number | null, focus: RoundFocus | null): string {
  return inRoundFocus(round, focus) ? 'round-current' : '';
}
