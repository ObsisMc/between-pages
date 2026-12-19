import { afterEach, describe, expect, it, vi } from 'vitest';
import { burstFrom, celebrate } from './index.ts';

// jsdom has no canvas to draw on, so the library's cannon is replaced by a spy: what matters
// here is whether and from where confetti is asked for, not how it falls.
const confetti = vi.hoisted(() => vi.fn<(options?: { origin?: object }) => null>(() => null));
vi.mock('canvas-confetti', () => ({ default: { create: () => confetti } }));

const reduceMotion = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query === '(prefers-reduced-motion: reduce)',
  }));

function boxAt(left: number, top: number, width: number, height: number) {
  const el = document.createElement('button');
  el.getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect;
  return el;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(confetti).mockClear();
});

describe('celebrate', () => {
  it('throws a small burst from the middle of an element', () => {
    reduceMotion(false);
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 800);
    burstFrom(boxAt(100, 200, 40, 40), 30);
    expect(confetti).toHaveBeenCalledTimes(1);
    expect(vi.mocked(confetti).mock.calls[0]![0]).toMatchObject({
      particleCount: 30,
      origin: { x: 0.12, y: 0.275 },
    });
  });

  it('bursts across the page from both top corners', () => {
    reduceMotion(false);
    celebrate();
    expect(vi.mocked(confetti).mock.calls.map(([o]) => o?.origin)).toEqual([
      { x: 0.1, y: 0.15 },
      { x: 0.9, y: 0.15 },
    ]);
  });

  it('[adr:home-anniversary-countdown#10] throws nothing when the system asks for less motion', () => {
    reduceMotion(true);
    burstFrom(boxAt(0, 0, 10, 10));
    celebrate();
    expect(confetti).not.toHaveBeenCalled();
  });
});
