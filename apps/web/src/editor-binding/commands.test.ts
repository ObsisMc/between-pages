import { markup } from '@between-pages/markup';
import { describe, expect, it } from 'vitest';
import {
  continueBlock,
  convertLead,
  indentItems,
  setBlock,
  toggleInline,
  toggleLink,
  toggleTask,
  unmarkLine,
  type CommandContext,
  type CommandResult,
} from './commands.ts';

/**
 * A context over `marked`, where `|` marks the caret or `[`…`]`-free `‹ ›` the selection;
 * characters at indexes in `foreign` are the other person's.
 */
function at(marked: string, foreign: number[] = []): CommandContext {
  const from = marked.indexOf('‹') >= 0 ? marked.indexOf('‹') : marked.indexOf('|');
  const text = marked.replace(/[‹›|]/g, '');
  const to = marked.indexOf('›') >= 0 ? marked.indexOf('›') - 1 : from;
  return {
    text,
    formats: markup(text),
    from,
    to,
    owns: (a, b) => !foreign.some((i) => i >= a && i < b),
  };
}

/** The text after the command, with the selection marked the same way. */
function after(context: CommandContext, done: CommandResult): string | CommandResult {
  if (!done || 'refusal' in done) return done;
  let text = context.text;
  for (const edit of [...done.edits].reverse())
    text = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  const { from, to } = done.selection;
  return from === to
    ? text.slice(0, from) + '|' + text.slice(from)
    : text.slice(0, from) + '‹' + text.slice(from, to) + '›' + text.slice(to);
}

const run = (marked: string, command: (c: CommandContext) => CommandResult, foreign?: number[]) => {
  const context = at(marked, foreign);
  return after(context, command(context));
};

describe('format commands (markdown-formatting D6, D7)', () => {
  it('[adr:markdown-formatting#4] wraps a selection in own markers and takes them away again', () => {
    expect(run('今天‹很想你›。', (c) => toggleInline(c, 'strong'))).toBe('今天**‹很想你›**。');
    expect(run('今天**‹很想你›**。', (c) => toggleInline(c, 'strong'))).toBe('今天‹很想你›。');
    expect(run('今天**很|想你**。', (c) => toggleInline(c, 'strong'))).toBe('今天很|想你。');
    expect(run('一|', (c) => toggleInline(c, 'emphasis'))).toBe('一*|*');
    expect(run('‹删› 掉', (c) => toggleInline(c, 'strikethrough'))).toBe('~~‹删›~~ 掉');
    expect(run('‹code›', (c) => toggleInline(c, 'code'))).toBe('`‹code›`');
    // Over several lines, each line's own words, after its list marker, without end spaces.
    expect(run('- ‹一 \n- 二›', (c) => toggleInline(c, 'strong'))).toBe('- **‹一** \n- **二›**');
  });

  it("[adr:markdown-formatting#4] adds a format over the other person's text but never takes their marker away", () => {
    // Bob wrote the `**`; Alice cannot delete them.
    expect(run('**很|想你**', (c) => toggleInline(c, 'strong'), [0, 1, 6, 7])).toEqual({
      refusal: 'FOREIGN_FORMAT',
    });
    // Bob wrote the words; Alice's markers around them are her own characters.
    expect(run('‹很想你›', (c) => toggleInline(c, 'strong'), [0, 1, 2])).toBe('**‹很想你›**');
  });

  it('makes a link to fill in and takes one away', () => {
    expect(run('看‹海›', toggleLink)).toBe('看[海](|)');
    expect(run('|', toggleLink)).toBe('[|]()');
    expect(run('[看|海](https://example.com)', toggleLink)).toBe('看|海');
  });

  it('sets, changes and takes away block formats on every line touched', () => {
    expect(run('一|', (c) => setBlock(c, { kind: 'heading', level: 2 }))).toBe('## 一|');
    expect(run('## 一|', (c) => setBlock(c, { kind: 'heading', level: 2 }))).toBe('一|');
    expect(run('## 一|', (c) => setBlock(c, { kind: 'heading', level: 1 }))).toBe('# 一|');
    expect(run('## 一|', (c) => setBlock(c, { kind: 'paragraph' }))).toBe('一|');
    expect(run('- 一|', (c) => setBlock(c, { kind: 'paragraph' }))).toBeNull();
    expect(run('‹一\n二›', (c) => setBlock(c, { kind: 'ordered' }))).toBe('1. ‹一\n2. 二›');
    expect(run('‹一\n\n二›', (c) => setBlock(c, { kind: 'bullet' }))).toBe('- ‹一\n\n- 二›');
    expect(run('- ‹一\n- 二›', (c) => setBlock(c, { kind: 'bullet' }))).toBe('‹一\n二›');
    expect(run('  - 一|', (c) => setBlock(c, { kind: 'task' }))).toBe('  - [ ] 一|');
    expect(run('‹一\n二›', (c) => setBlock(c, { kind: 'quote' }))).toBe('> ‹一\n> 二›');
    expect(run('> ‹一\n> 二›', (c) => setBlock(c, { kind: 'quote' }))).toBe('‹一\n二›');
    // A lazy line has no `>` of its own: the lines are quoted, not unquoted.
    expect(run('> ‹一\n二›', (c) => setBlock(c, { kind: 'quote' }))).toBe('> > ‹一\n> 二›');
  });

  it("refuses to change the other person's block marker", () => {
    expect(run('- 一|', (c) => setBlock(c, { kind: 'ordered' }), [0])).toEqual({
      refusal: 'FOREIGN_FORMAT',
    });
  });

  it('[adr:markdown-formatting#10] checks and unchecks only an own task', () => {
    expect(run('- [ ] 买花|', (c) => toggleTask(c))).toBe('- [x] 买花|');
    expect(run('- [x] 买花|', (c) => toggleTask(c))).toBe('- [ ] 买花|');
    expect(run('一|\n- [ ] 买花', (c) => toggleTask(c, 1))).toBe('一|\n- [x] 买花');
    expect(run('- [ ] 买花|', (c) => toggleTask(c), [3])).toEqual({ refusal: 'FOREIGN_TASK' });
    expect(run('买花|', (c) => toggleTask(c))).toBeNull();
  });

  it('indents an item under the text of the one above and back out', () => {
    expect(run('- 一\n- 二|', (c) => indentItems(c, 1))).toBe('- 一\n  - 二|');
    expect(run('1. 一\n1. 二|', (c) => indentItems(c, 1))).toBe('1. 一\n   1. 二|');
    expect(run('- 一\n  - 二|', (c) => indentItems(c, -1))).toBe('- 一\n- 二|');
    // The first item has nothing to go under; Tab is still taken, changing nothing.
    expect(run('- 一|', (c) => indentItems(c, 1))).toBe('- 一|');
    expect(run('一|', (c) => indentItems(c, 1))).toBeNull();
  });

  it('continues a list on Enter and ends it on an empty item', () => {
    expect(run('- 一|', continueBlock)).toBe('- 一\n- |');
    expect(run('> 9. 一|', continueBlock)).toBe('> 9. 一\n> 10. |');
    expect(run('  - [x] 一|', continueBlock)).toBe('  - [x] 一\n  - [ ] |');
    expect(run('- 一\n- |', continueBlock)).toBe('- 一\n|');
    expect(run('一|', continueBlock)).toBeNull();
  });

  it('[adr:block-markers-always-hidden#5] continues a quote on Enter and ends one level on an empty line', () => {
    expect(run('> 一|', continueBlock)).toBe('> 一\n> |');
    expect(run('> 一|二', continueBlock)).toBe('> 一\n> |二');
    expect(run('> > 一|', continueBlock)).toBe('> > 一\n> > |');
    expect(run('> 一\n> |', continueBlock)).toBe('> 一\n|');
    expect(run('> > |', continueBlock)).toBe('> |');
    // An empty item in a quote leaves a quote line; Enter there ends the quote.
    expect(run('> - 一\n> - |', continueBlock)).toBe('> - 一\n> |');
    // The other person's `>` stays: a plain split instead.
    expect(run('> |', continueBlock, [0])).toBeNull();
    // A lazy line has no `>` of its own to continue.
    expect(run('> 一\n二|', continueBlock)).toBeNull();
    expect(run('# 标题|', continueBlock)).toBeNull();
  });

  it('[adr:block-markers-always-hidden#5] turns a Chinese keyboard’s 【】 and 》 before a space into a task box and a quote', () => {
    expect(run('- 【】|', convertLead)).toBe('- [ ] |');
    expect(run('- 【 】|', convertLead)).toBe('- [ ] |');
    expect(run('  1. 【】|', convertLead)).toBe('  1. [ ] |');
    expect(run('> - 【】|', convertLead)).toBe('> - [ ] |');
    expect(run('》|', convertLead)).toBe('> |');
    expect(run('> 》|', convertLead)).toBe('> > |');
    // Not at an item's text start, not an item, already a task, or not at the line's start.
    expect(run('- 买【】|', convertLead)).toBeNull();
    expect(run('【】|', convertLead)).toBeNull();
    expect(run('- [ ] 【】|', convertLead)).toBeNull();
    expect(run('一》|', convertLead)).toBeNull();
    expect(run('- 》|', convertLead)).toBeNull();
    expect(run('# 》|', convertLead)).toBeNull();
    // The other person's characters stay as they are: the space is just a space.
    expect(run('- 【】|', convertLead, [2])).toBeNull();
    expect(run('》|', convertLead, [0])).toBeNull();
  });

  it('[adr:block-markers-always-hidden#5] takes a list, heading or quote marker away on Backspace right after it', () => {
    expect(run('  - |一', unmarkLine)).toBe('|一');
    expect(run('> - |一', unmarkLine)).toBe('> |一');
    expect(run('## |标题', unmarkLine)).toBe('|标题');
    expect(run('## 标|题', unmarkLine)).toBeNull();
    expect(run('- [ ] |一', unmarkLine)).toBe('|一');
    expect(run('> > |一', unmarkLine)).toBe('> |一');
    expect(run('- 一|', unmarkLine)).toBeNull();
    expect(run('- |一', unmarkLine, [0])).toEqual({ refusal: 'FOREIGN_FORMAT' });
  });
});
