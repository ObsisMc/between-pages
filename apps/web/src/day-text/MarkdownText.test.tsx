import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MarkdownText } from './MarkdownText.tsx';

afterEach(cleanup);

describe('MarkdownText', () => {
  it('[adr:markdown-formatting#6] shows every line break as a line and each format without its markers', () => {
    const { container } = render(
      <MarkdownText text={'**冬天**快乐\n\n- [x] 围巾\n看 [这里](https://example.com)'} />,
    );
    const lines = [...container.querySelectorAll('.md-line')];
    expect(lines.map((line) => line.textContent)).toEqual([
      '冬天快乐\n',
      '\n',
      '围巾\n',
      '看 这里',
    ]);
    expect(container.querySelector('.md-strong')?.textContent).toBe('冬天');
    expect(lines[2]!.className).toContain('md-task');
    expect(container.querySelector<HTMLInputElement>('.md-box')?.checked).toBe(true);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('[adr:markdown-formatting#5] shows markers that do not take effect as written', () => {
    const { container } = render(<MarkdownText text="**没关上 <b>粗</b>" />);
    expect(container.textContent).toBe('**没关上 <b>粗</b>');
    expect(container.querySelector('b')).toBeNull();
  });
});
