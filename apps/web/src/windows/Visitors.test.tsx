import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PairedWindows, type Visitor, type WindowSide } from './index.ts';

// The visiting animals in the windows (home-anniversary-countdown D9, D10): a named button
// over hidden art, waking with its sound, never reaching the network, and still under
// reduced motion.

const CAT: Visitor = { kind: 'cat', coat: 'grey', pose: 'lying' };
const DOG: Visitor = { kind: 'dog', coat: 'brown', ears: 'floppy' };
const BIRDS: Visitor = { kind: 'bird', coat: 'robin', pair: true };
const ALL = [CAT, { kind: 'cat', coat: 'black', pose: 'sitting' }, DOG, BIRDS] as Visitor[];
const NAME = { cat: '摸摸猫咪', dog: '摸摸小狗', bird: '逗逗小鸟' } as const;
/** The classes that move an animal; reduced motion adds none of them (invariant 10). */
const MOTION = /\bvisitor-(tail|tail-up|ear-l|ear-r|flop-l|flop-r|wing|hop)\b/;

const reduceMotion = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query === '(prefers-reduced-motion: reduce)',
  }));

function show(visitor: Visitor, right?: Partial<WindowSide>) {
  render(
    <PairedWindows
      left={{ tone: 1, sky: 'day', visitor }}
      right={{ tone: 2, sky: 'night', ...right }}
    />,
  );
}
const moving = () =>
  [...document.querySelectorAll('svg [class]')].filter((el) =>
    MOTION.test(el.getAttribute('class')!),
  );

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('visitors', () => {
  it('makes each animal a named button over art hidden from assistive technology', () => {
    reduceMotion(false);
    for (const visitor of ALL) {
      show(visitor);
      expect(screen.getByRole('button', { name: NAME[visitor.kind] }).tagName).toBe('BUTTON');
      expect(document.querySelector(`[data-visitor="${visitor.kind}"]`)).not.toBeNull();
      for (const svg of document.querySelectorAll('svg'))
        expect(svg.getAttribute('aria-hidden')).toBe('true');
      cleanup();
    }
  });

  it('wakes each animal with its sound and its motions, then lets it doze off', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    for (const [visitor, sound] of [
      [CAT, '喵～'],
      [DOG, '汪！'],
      [BIRDS, '啾啾'],
    ] as const) {
      show(visitor);
      expect(moving()).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: NAME[visitor.kind] }));
      expect(screen.getByText(sound)).toBeDefined();
      expect(moving().length).toBeGreaterThan(0);
      act(() => vi.advanceTimersByTime(2600));
      expect(screen.queryByText(sound)).toBeNull();
      expect(moving()).toEqual([]);
      cleanup();
    }
  });

  it('puts the dog’s tongue out only while it is awake', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    show(DOG);
    expect(document.querySelector('[data-tongue]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '摸摸小狗' }));
    expect(document.querySelector('[data-tongue]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(2600));
    expect(document.querySelector('[data-tongue]')).toBeNull();
  });

  it('[adr:home-anniversary-countdown#6] sends no request when an animal is tapped', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const visitor of ALL) {
      show(visitor);
      const button = screen.getByRole('button', { name: NAME[visitor.kind] });
      fireEvent.click(button);
      fireEvent.click(button);
      act(() => vi.runAllTimers());
      cleanup();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('[adr:home-anniversary-countdown#10] keeps the animals still under reduced motion, their sounds still said', () => {
    reduceMotion(true);
    for (const visitor of ALL) {
      show(visitor);
      fireEvent.click(screen.getByRole('button', { name: NAME[visitor.kind] }));
      expect(moving()).toEqual([]);
      expect(screen.getByText(/喵～|汪！|啾啾/)).toBeDefined();
      cleanup();
    }
    // Waking is not motion: the dog still puts its tongue out.
    show(DOG);
    fireEvent.click(screen.getByRole('button', { name: '摸摸小狗' }));
    expect(document.querySelector('[data-tongue]')).not.toBeNull();
  });

  it('brings nobody to an empty window', () => {
    reduceMotion(false);
    render(
      <PairedWindows
        left={{ tone: 1, sky: 'day' }}
        right={{ tone: 2, sky: null, empty: true, visitor: CAT }}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('[data-visitor]')).toBeNull();
  });
});
