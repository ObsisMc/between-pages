import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PairedWindows, type SillItem, type WindowSide } from './index.ts';

// The sill items in the windows (home-anniversary-countdown D8, D10): each a named button
// over hidden art, what a tap does, that no tap reaches the network, and reduced motion.
// jsdom has no canvas, so the confetti library is a spy: whether a tap throws confetti is
// what matters here, not how it falls.
const confetti = vi.hoisted(() => vi.fn<(options?: { origin?: object }) => null>(() => null));
vi.mock('canvas-confetti', () => ({ default: { create: () => confetti } }));

const ALL: SillItem[] = [
  'gift',
  'letter',
  'calendar',
  'balloon',
  'cake',
  'flowers',
  'flag',
  'hat',
  'bunting',
];
/** The classes that move a piece; reduced motion adds none of them (invariant 10). */
const MOTION = /\bsill-(balloon|flame|hop|float|away|sway|petal|swing|wave|tear|smoke)\b/;

const reduceMotion = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query === '(prefers-reduced-motion: reduce)',
  }));

function show(items: SillItem[], number: number | null = null, right?: Partial<WindowSide>) {
  const left: WindowSide = { tone: 1, sky: 'day', sill: { items, number } };
  render(<PairedWindows left={left} right={{ tone: 2, sky: 'night', ...right }} />);
}
const button = (name: string) => screen.getByRole('button', { name });
const moving = () =>
  [...document.querySelectorAll('svg [class]')].filter((el) =>
    MOTION.test(el.getAttribute('class')!),
  );

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(confetti).mockClear();
});

describe('sill items', () => {
  it('makes each item a named button over art hidden from assistive technology', () => {
    reduceMotion(false);
    show(ALL, 1000);
    for (const name of [
      '看看礼物',
      '打开信封',
      '翻一页台历',
      '放走气球',
      '吹蜡烛',
      '闻闻花',
      '挥挥小旗',
      '碰碰派对帽',
      '拨一下彩旗',
    ])
      expect(button(name).tagName).toBe('BUTTON');
    for (const svg of document.querySelectorAll('svg'))
      expect(svg.getAttribute('aria-hidden')).toBe('true');
  });

  it('[adr:home-anniversary-countdown#6] sends no request for any tap', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    show(ALL, 3);
    for (const b of screen.getAllByRole('button')) {
      fireEvent.click(b);
      fireEvent.click(b);
    }
    act(() => vi.runAllTimers());
    expect(fetchMock).not.toHaveBeenCalled();
    // The taps did play: they are only kept on this device.
    expect(confetti).toHaveBeenCalled();
  });

  it('opens the letter, flips the calendar and waves the flag with their bubbles', () => {
    reduceMotion(false);
    show(['letter']);
    fireEvent.click(button('打开信封'));
    expect(screen.getByText('给 TA 的话写好了吗？')).toBeDefined();
    expect(document.querySelector('.sill-hop .sill-flap')).not.toBeNull();
    cleanup();

    show(['calendar'], 4);
    fireEvent.click(button('翻一页台历'));
    expect(screen.getByText('还有 4 天')).toBeDefined();
    expect(document.querySelector('.sill-tear')?.textContent).toBe('5');
    cleanup();

    show(['flag'], 1000);
    fireEvent.click(button('挥挥小旗'));
    expect(screen.getByText('第 1000 天啦')).toBeDefined();
    expect(confetti).toHaveBeenCalledTimes(1);
  });

  it('pops the gift lid and makes the flowers drop petals with a word', () => {
    reduceMotion(false);
    show(['gift', 'flowers']);
    fireEvent.click(button('看看礼物'));
    expect(screen.getByText('还没到日子，先藏好～')).toBeDefined();
    expect(document.querySelector('.sill-hop .sill-lid')).not.toBeNull();
    fireEvent.click(button('闻闻花'));
    expect(screen.getByText('香香的')).toBeDefined();
    expect(document.querySelectorAll('.sill-petal').length).toBeGreaterThan(0);
  });

  it('blows the candle out with confetti and a wish, and lights it again', () => {
    reduceMotion(false);
    show(['cake']);
    fireEvent.click(button('吹蜡烛'));
    expect(screen.getByText('许好愿啦')).toBeDefined();
    expect(document.querySelector('[data-flame]')).toBeNull();
    expect(confetti).toHaveBeenCalledTimes(1);
    fireEvent.click(button('重新点上蜡烛'));
    expect(document.querySelector('[data-flame]')).not.toBeNull();
    expect(button('吹蜡烛')).toBeDefined();
  });

  it('lets a balloon float away and come back', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    show(['balloon']);
    expect(document.querySelector('.sill-balloon')).not.toBeNull();
    fireEvent.click(button('放走气球'));
    expect(document.querySelector('.sill-away')).not.toBeNull();
    act(() => vi.advanceTimersByTime(4200));
    expect(document.querySelector('.sill-away')).toBeNull();
    expect(document.querySelector('.sill-balloon')).not.toBeNull();
  });

  it('lets the bubble of a tap fade', () => {
    reduceMotion(false);
    vi.useFakeTimers();
    show(['gift']);
    fireEvent.click(button('看看礼物'));
    act(() => vi.advanceTimersByTime(1800));
    expect(screen.queryByText('还没到日子，先藏好～')).toBeNull();
  });

  it('[adr:home-anniversary-countdown#10] keeps the items still and throws no confetti under reduced motion, bubbles still said', () => {
    reduceMotion(true);
    show(ALL, 3);
    expect(screen.getAllByRole('button')).toHaveLength(ALL.length);
    for (const b of screen.getAllByRole('button')) fireEvent.click(b);
    expect(moving()).toEqual([]);
    expect(confetti).not.toHaveBeenCalled();
    expect(screen.getByText(/第 3 天啦|许好愿啦|香香的/)).toBeDefined();
    // The candle's state is not motion: it is blown out all the same.
    expect(document.querySelector('[data-flame]')).toBeNull();
  });

  it('puts nothing on an empty window', () => {
    reduceMotion(false);
    render(
      <PairedWindows
        left={{ tone: 1, sky: 'day' }}
        right={{ tone: 2, sky: null, empty: true, sill: { items: ['gift'], number: null } }}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});
