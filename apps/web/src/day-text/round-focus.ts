import { useEffect, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { roundFocus, roundRole, type RoundFocus } from '@between-pages/collab';

/** The displayed round of a read-only text piece, which carries it as `data-round`. */
const roundOf = (target: EventTarget | null, root: HTMLElement | null): number | null => {
  const piece = target instanceof Element ? target.closest<HTMLElement>('[data-round]') : null;
  return piece && root?.contains(piece) ? Number(piece.dataset.round) : null;
};

/**
 * Which writing rounds of a read-only text are looked at (text-round-numbers D5), for the
 * feed and a history version: those of a selection reaching into `root`, else the round of
 * the piece under the mouse, else of the one tapped. Pieces carry their displayed round as
 * `data-round`. A tap lasts until a press outside `root`, a double click or Escape; a
 * finger has no hover. Spread `handlers` on `root`'s element.
 */
export function useRoundFocus(root: RefObject<HTMLElement | null>): {
  focus: RoundFocus | null;
  handlers: {
    onPointerMove: (event: PointerEvent) => void;
    onPointerLeave: () => void;
    onClick: (event: MouseEvent) => void;
  };
} {
  const [hovered, setHovered] = useState<number | null>(null);
  const [tapped, setTapped] = useState<number | null>(null);
  /** Undefined while nothing is selected in `root`; null for a selection with no round. */
  const [selected, setSelected] = useState<RoundFocus | null | undefined>(undefined);

  useEffect(() => {
    const selectionChanged = () => {
      const selection = document.getSelection();
      const element = root.current;
      const range = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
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
      if (!root.current?.contains(event.target as Node | null)) setTapped(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setTapped(null);
      setHovered(null);
    };
    document.addEventListener('selectionchange', selectionChanged);
    document.addEventListener('pointerdown', pressOutside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('selectionchange', selectionChanged);
      document.removeEventListener('pointerdown', pressOutside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [root]);

  return {
    focus: selected !== undefined ? selected : roundFocus([hovered ?? tapped]),
    handlers: {
      onPointerMove: (event) => {
        if (event.pointerType !== 'touch') setHovered(roundOf(event.target, root.current));
      },
      onPointerLeave: () => setHovered(null),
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
  const role = roundRole(round, focus);
  return role ? `round-${role}` : '';
}
