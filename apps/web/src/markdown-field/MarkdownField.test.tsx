import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MarkdownField } from './MarkdownField.tsx';

// The picker's data loads lazily; this test is about where it opens, not what it shows.
vi.mock('../emoji/index.ts', async (load) => ({
  ...(await load<typeof import('../emoji/index.ts')>()),
  EmojiPicker: () => <div data-testid="picker" />,
}));

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    addEventListener() {},
    removeEventListener() {},
  }));
  // The keyboard is up whenever this runs: the field must still show no format bar.
  vi.stubGlobal(
    'visualViewport',
    Object.assign(new EventTarget(), { height: window.innerHeight - 300, offsetTop: 0 }),
  );
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MarkdownField on a phone (phone-toolbar-on-demand D4)', () => {
  it('[adr:phone-toolbar-on-demand#4] has no format bar and opens the emoji picker under the field, the keyboard put away', () => {
    render(<MarkdownField label="备注" value="" maxLength={200} onChange={() => {}} />);
    const field = screen.getByRole('textbox', { name: '备注' });
    act(() => field.focus());
    expect(screen.queryByRole('toolbar', { name: '格式' })).toBeNull();
    expect(screen.queryByRole('button', { name: '格式' })).toBeNull();

    const button = screen.getByRole('button', { name: '插入表情' });
    fireEvent.click(button);
    const picker = screen.getByRole('dialog', { name: '表情' });
    expect(picker.contains(screen.getByTestId('picker'))).toBe(true);
    expect(document.activeElement).not.toBe(field);
    // Under the field, in the page's flow: never over it.
    expect(field.closest('.markdown-field')!.compareDocumentPosition(picker)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(picker.className).not.toMatch(/\bfixed\b/);

    // Again, or back in the field: the picker goes and the keyboard comes back.
    fireEvent.click(button);
    expect(screen.queryByRole('dialog', { name: '表情' })).toBeNull();
    expect(document.activeElement).toBe(field);
    fireEvent.click(button);
    act(() => field.focus());
    expect(screen.queryByRole('dialog', { name: '表情' })).toBeNull();
  });
});
