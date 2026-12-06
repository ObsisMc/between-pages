import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEmojiCandidates, type CaretText } from './EmojiCandidates.tsx';

afterEach(cleanup);

function setup() {
  const insert = vi.fn();
  let hooks: ReturnType<typeof useEmojiCandidates> | undefined;
  function Harness() {
    hooks = useEmojiCandidates(insert);
    return hooks.list;
  }
  render(<Harness />);
  const at = (before: string): CaretText => ({
    before,
    index: 10 + before.length,
    left: 0,
    bottom: 0,
  });
  const key = (name: string) =>
    act(() => void hooks!.key(new KeyboardEvent('keydown', { key: name })));
  return {
    insert,
    caret: (before: string | null) => act(() => hooks!.caret(before ? at(before) : null)),
    key,
  };
}

describe('useEmojiCandidates', () => {
  it('[adr:markdown-formatting#11] lists the bundled emojis for a Chinese colon query and puts the chosen one in its place', async () => {
    const { insert, caret, key } = setup();
    caret('今天看了：日落');
    const options = await screen.findAllByRole('option');
    expect(options[0]!.textContent).toContain('🌇');
    expect(options.some((option) => option.textContent?.includes('🌆'))).toBe(true);
    key('ArrowDown');
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true');
    key('ArrowUp');
    key('Enter');
    expect(insert).toHaveBeenCalledWith('🌇', 14);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes on a space, on Escape until the next colon, and when nothing matches', async () => {
    const { caret, key } = setup();
    caret(':sunrise');
    await screen.findByRole('listbox');
    caret(':sunrise ');
    expect(screen.queryByRole('listbox')).toBeNull();
    caret('：日出');
    await screen.findByRole('listbox');
    key('Escape');
    expect(screen.queryByRole('listbox')).toBeNull();
    caret('：日出了');
    expect(screen.queryByRole('listbox')).toBeNull();
    caret('：日出了 ：日');
    await screen.findByRole('listbox');
    caret('：没有这种表情');
    await vi.waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('inserts on a tap', async () => {
    const { insert, caret } = setup();
    caret('：日出');
    fireEvent.click((await screen.findAllByRole('option'))[0]!);
    expect(insert).toHaveBeenCalledWith('🌅', 10);
  });
});
