import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FormatToolbar } from './FormatToolbar.tsx';

// A visual viewport the keyboard shortens, as on an iPhone.
let viewport: EventTarget & { height: number; offsetTop: number };

beforeEach(() => {
  viewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** A keyboard `height` high, the visible part panned `panned` down the window. */
const keyboard = (height: number, panned = 0) =>
  act(() => {
    viewport.height = window.innerHeight - height;
    viewport.offsetTop = panned;
    viewport.dispatchEvent(new Event('resize'));
  });

const bar = () => screen.queryByRole('toolbar', { name: '格式' });
const fold = () => screen.queryByRole('button', { name: '格式' });

describe('FormatToolbar (phone-toolbar-on-demand)', () => {
  it('[adr:phone-toolbar-on-demand#1] shows nothing without the keyboard, and 「Aa」 with it', () => {
    render(<FormatToolbar onFormat={() => {}} />);
    expect(bar()).toBeNull();
    expect(fold()).toBeNull();
    keyboard(300);
    expect(fold()).not.toBeNull();
    expect(bar()).toBeNull();
    // Scrolled with the keyboard up, iOS pans the visible part to the window's bottom.
    keyboard(300, 300);
    expect(fold()?.parentElement?.style.bottom).toBe('8px');
    keyboard(0);
    expect(fold()).toBeNull();
  });

  it('[adr:phone-toolbar-on-demand#2] opens and folds without taking the focus, and remembers it', () => {
    const onFormat = vi.fn();
    const { unmount } = render(<FormatToolbar onFormat={onFormat} />);
    keyboard(300);
    // A press that is not cancelled would move the focus out of the editor.
    expect(fireEvent.pointerDown(fold()!)).toBe(false);
    fireEvent.click(fold()!);
    expect(bar()).not.toBeNull();
    const bold = screen.getByRole('button', { name: '粗体' });
    expect(fireEvent.pointerDown(bold)).toBe(false);
    fireEvent.click(bold);
    expect(onFormat).toHaveBeenCalledWith({ inline: 'strong' });

    unmount();
    render(<FormatToolbar onFormat={onFormat} />);
    expect(bar()).not.toBeNull();
    const close = screen.getByRole('button', { name: '收起' });
    expect(fireEvent.pointerDown(close)).toBe(false);
    fireEvent.click(close);
    expect(bar()).toBeNull();
    expect(fold()).not.toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('[adr:phone-toolbar-on-demand#1] sits open on the emoji panel, with no 收起', () => {
    render(<FormatToolbar onFormat={() => {}} above={300} emoji={{ open: true, toggle() {} }} />);
    expect(bar()).not.toBeNull();
    expect(screen.queryByRole('button', { name: '收起' })).toBeNull();
    expect(screen.getByRole('button', { name: '键盘' })).not.toBeNull();
  });

  // Last: a tap keeps the clicks that follow it within a second from acting.
  it('[adr:phone-toolbar-on-demand#2] acts once on a tap, without the browser moving the focus', () => {
    localStorage.setItem('between-pages:format-toolbar-open', '1');
    const onFormat = vi.fn();
    render(<FormatToolbar onFormat={onFormat} emoji={{ open: false, toggle() {} }} />);
    keyboard(300);
    const buttons = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    // 收起 sits where 「Aa」 was, at the right end.
    expect(buttons).toEqual(['粗体', '斜体', '列表', '任务', '引用', '表情', '收起']);
    const bold = screen.getByRole('button', { name: '粗体' });
    const point = { clientX: 20, clientY: 400 };
    fireEvent.touchStart(bold, { touches: [point] });
    expect(fireEvent.touchEnd(bold, { changedTouches: [point] })).toBe(false);
    // When the touchend could not be cancelled, the tap's own click follows it.
    fireEvent.click(bold);
    expect(onFormat).toHaveBeenCalledTimes(1);
    // A finger that moved was a scroll, not a tap.
    fireEvent.touchStart(bold, { touches: [point] });
    fireEvent.touchEnd(bold, { changedTouches: [{ clientX: 20, clientY: 440 }] });
    expect(onFormat).toHaveBeenCalledTimes(1);
  });
});
