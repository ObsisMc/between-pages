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
  createRoundSteps,
  inRoundFocus,
  nearestRound,
  passageToReveal,
  roundFocus,
  type RoundFocus,
} from '@between-pages/collab';

/** The round looked at by a drag or the wheel, and whether its label shows (D5 位置提示). */
export type RoundStepLabel = { round: number; count: number; shown: boolean };

/** How long the label stays after the wheel's last step; a drag shows it until it ends. */
export const LABEL_MS = 1_200;

/** The piece of a read-only text an event target is in: a child of `root`, not a number. */
function pieceOf(target: EventTarget | null, root: HTMLElement): Element | null {
  let element = target instanceof Element ? target : null;
  while (element && element.parentElement !== root) element = element.parentElement;
  return element && element.tagName !== 'SUP' ? element : null;
}

/** The displayed round of a read-only text piece, which carries it as `data-round`. */
const roundOf = (target: EventTarget | null, root: HTMLElement | null): number | null => {
  const piece = root && pieceOf(target, root);
  const round = piece instanceof HTMLElement ? piece.dataset.round : undefined;
  return round === undefined ? null : Number(round);
};

/** The pieces of a read-only text, in order, with their displayed rounds. */
const piecesOf = (root: HTMLElement) =>
  [...root.children].filter((child) => child.tagName !== 'SUP') as HTMLElement[];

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
 * stepped to while the mouse stays where it clicked, those of a selection reaching into
 * `root`, the round of the piece under the mouse, the click's (the tapped piece's, or where
 * the wheel moved it). Pieces are `root`'s children other than `<sup>`, carrying their
 * displayed round as `data-round`. A click lasts until a press outside `root`, a double
 * click or Escape; a finger has no hover. The wheel steps after a plain click on a round
 * until the mouse moves away; a finger dragging sideways from a piece steps until it lifts
 * (`createRoundSteps`). Either brings an off-screen round into view and gives a `label`;
 * `onStep` hears each use. `root` holds its element from the first render on; spread
 * `handlers` on it.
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
  /** The wheel moved the click and the mouse has not left: it goes before a selection. */
  const [held, setHeld] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  /** Undefined while nothing is selected in `root`; null for a selection with no round. */
  const [selected, setSelected] = useState<RoundFocus | null | undefined>(undefined);
  const [label, setLabel] = useState<RoundStepLabel | null>(null);
  const [steps] = useState(createRoundSteps);
  /** The click's round at once, for wheel events that come before the next render. */
  const tappedNow = useRef(tapped);
  const tap = useCallback((round: number | null) => {
    tappedNow.current = round;
    setTapped(round);
  }, []);
  const onStepNow = useRef(onStep);
  useEffect(() => {
    onStepNow.current = onStep;
  });
  /** A step changed the round: bring it into view once drawn. */
  const stepped = useRef(false);
  const labelTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const hideLabel = () => setLabel((was) => was && { ...was, shown: false });
  const release = useCallback(() => {
    steps.clicked(null, null, 0);
    setHeld(false);
  }, [steps]);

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
          .filter((piece) => range.intersectsNode(piece))
          .map((piece) => Number(piece.dataset.round)),
      );
      setSelected((was) =>
        was !== undefined && was?.first === focus?.first && was?.last === focus?.last ? was : focus,
      );
    };
    const pressOutside = (event: Event) => {
      if (root.current?.contains(event.target as Node | null)) return;
      tap(null);
      release();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      tap(null);
      setHovered(null);
      release();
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

    const show = (round: number, count: number) => {
      clearTimeout(labelTimer.current);
      setLabel({ round, count, shown: true });
      stepped.current = true;
      onStepNow.current?.();
    };
    const wheel = (event: WheelEvent) => {
      const count = countOf(element);
      const round = steps.wheel(
        {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          ctrlKey: event.ctrlKey,
          time: event.timeStamp,
        },
        tappedNow.current,
        count,
      );
      if (round === null) return;
      event.preventDefault();
      tap(round);
      setHeld(true);
      show(round, count);
      labelTimer.current = setTimeout(hideLabel, LABEL_MS);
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
      show(round, countOf(element));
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
      clearTimeout(labelTimer.current);
    };
  }, [root, steps, release, tap]);

  useLayoutEffect(() => {
    if (!stepped.current || !root.current) return;
    stepped.current = false;
    reveal(root.current);
  });

  const focus =
    dragged !== null
      ? roundFocus([dragged])
      : held && tapped !== null
        ? roundFocus([tapped])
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
        if (steps.moved({ x: event.clientX, y: event.clientY })) {
          setHeld(false);
          hideLabel();
        }
      },
      onPointerLeave: () => {
        setHovered(null);
        release();
      },
      onClick: (event) => {
        release();
        // Only a plain click: not a drag that selected text, nor a double click's second press.
        if (event.detail > 1) return tap(null);
        if (!(document.getSelection()?.isCollapsed ?? true)) return;
        const round = roundOf(event.target, root.current);
        tap(round);
        steps.clicked({ x: event.clientX, y: event.clientY }, round, countOf(root.current));
      },
    },
  };
}

/** The class that tints a piece of a round under a focus, or none (D5). */
export function roundClass(round: number | null, focus: RoundFocus | null): string {
  return inRoundFocus(round, focus) ? 'round-current' : '';
}
