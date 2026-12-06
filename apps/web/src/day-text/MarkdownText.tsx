import { useMemo } from 'react';
import { markup } from '@between-pages/markup';
import { copyAsMarkdown, formatCuts, LineMarker, lineLook, shownLines } from './lines.tsx';

/**
 * A short Markdown text read as written (markdown-formatting D8, D11): a gift card, a
 * wish's or an anniversary's note, with the reading views' formats and no authors.
 */
export function MarkdownText({ text, className }: { text: string; className?: string }) {
  const formats = useMemo(() => markup(text), [text]);
  const lines = useMemo(() => {
    const pieces: { from: number; to: number }[] = [];
    let from = 0;
    for (const cut of [...formatCuts(formats), text.length]) {
      if (cut <= from || cut > text.length) continue;
      pieces.push({ from, to: cut });
      from = cut;
    }
    return shownLines(formats, pieces);
  }, [formats, text]);
  return (
    <div
      className={['markdown-text', className].filter(Boolean).join(' ')}
      onCopy={copyAsMarkdown(text, formats.markers)}
    >
      {lines.map((line, i) => {
        const look = lineLook(line.block);
        return (
          <div key={i} className={look.className} style={look.style}>
            <LineMarker block={line.block} />
            {line.pieces.map(({ piece: { from, to }, hidden, classes, href }) => {
              if (hidden) return null;
              const shown = (
                <span key={from} className={classes || undefined} data-from={from}>
                  {text.slice(from, to)}
                </span>
              );
              return href ? (
                <a key={from} href={href} target="_blank" rel="noopener noreferrer">
                  {shown}
                </a>
              ) : (
                shown
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
