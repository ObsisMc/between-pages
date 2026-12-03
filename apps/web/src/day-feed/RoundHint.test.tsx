import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RoundHint, roundStepsUsed } from './RoundHint.tsx';

const WHEEL = '鼠标在字上停一下再滚动滚轮，看前后写的';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const hints = () =>
  [...document.querySelectorAll('.round-hint')].map((el) => el.closest('div')?.id);

describe('RoundHint', () => {
  it('shows once, under the first diary of more than one round', () => {
    render(
      <>
        <div id="one">
          <RoundHint rounds={1} />
        </div>
        <div id="first">
          <RoundHint rounds={3} />
        </div>
        <div id="second">
          <RoundHint rounds={2} />
        </div>
      </>,
    );
    expect(hints()).toEqual(['first']);
    expect(screen.getByText(WHEEL)).toBeDefined();
  });

  it('is gone for good on this device once closed', () => {
    const { unmount } = render(<RoundHint rounds={2} />);
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(hints()).toEqual([]);
    unmount();
    render(<RoundHint rounds={2} />);
    expect(hints()).toEqual([]);
  });

  it('goes once the rounds were stepped through, and asks a finger to drag', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
    render(<RoundHint rounds={2} />);
    expect(screen.getByText('按住一段字左右拖，看写的先后')).toBeDefined();
    act(() => roundStepsUsed());
    expect(hints()).toEqual([]);
  });

  it('still goes when the browser keeps no storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    // A module of its own: what it remembers in memory stays out of the other tests.
    vi.resetModules();
    const fresh = await import('./RoundHint.tsx');
    render(<fresh.RoundHint rounds={2} />);
    expect(screen.getByText(WHEEL)).toBeDefined();
    act(() => fresh.roundStepsUsed());
    expect(hints()).toEqual([]);
  });
});
