import type { Markup } from '@between-pages/markup';
import { TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import {
  indentItems,
  setBlock,
  toggleInline,
  toggleLink,
  toggleTask,
  type BlockFormat,
  type CommandContext,
  type CommandResult,
  type FormatRefusal,
  type InlineFormat,
} from './commands.ts';
import { indexOf, posOf, replaceText, textOfDoc } from './schema.ts';

// What the diary's editor and `createMarkdownEditor` share of the format commands
// (markdown-formatting D6): running one on an editor state, and the shortcut table.

/** A toolbar button's or shortcut's format command. */
export type FormatAction =
  { inline: InlineFormat } | { block: BlockFormat } | { link: true } | { task: true };

export type Command = (context: CommandContext) => CommandResult;

/**
 * A command run on `state`'s text and selection: its edits as one transaction with the
 * selection after them, a refusal, or null when it has nothing to do there.
 */
export function commandTransaction(
  state: EditorState,
  formats: (text: string) => Markup,
  owns: CommandContext['owns'],
  command: Command,
): Transaction | { refusal: FormatRefusal } | null {
  const text = textOfDoc(state.doc);
  const done = command({
    text,
    formats: formats(text),
    from: indexOf(state.doc, state.selection.from),
    to: indexOf(state.doc, state.selection.to),
    owns,
  });
  if (!done || 'refusal' in done) return done;
  const tr = state.tr;
  for (const { from, to, insert } of [...done.edits].reverse()) replaceText(tr, from, to, insert);
  const { from, to } = done.selection;
  tr.setSelection(TextSelection.create(tr.doc, posOf(tr.doc, from), posOf(tr.doc, to)));
  return tr.scrollIntoView();
}

/** The command a format action runs. */
export function commandOf(action: FormatAction): Command {
  if ('inline' in action) return (context) => toggleInline(context, action.inline);
  if ('block' in action) return (context) => setBlock(context, action.block);
  if ('link' in action) return toggleLink;
  return (context) => toggleTask(context);
}

/** The shortcuts of D6 (Mod is ⌘ on Apple devices, Ctrl elsewhere), each running `run`. */
export function formatKeys(run: (command: Command) => boolean): Record<string, () => boolean> {
  const action = (format: FormatAction) => () => run(commandOf(format));
  return {
    'Mod-b': action({ inline: 'strong' }),
    'Mod-i': action({ inline: 'emphasis' }),
    'Mod-Shift-x': action({ inline: 'strikethrough' }),
    'Mod-e': action({ inline: 'code' }),
    'Mod-k': action({ link: true }),
    'Mod-Alt-1': action({ block: { kind: 'heading', level: 1 } }),
    'Mod-Alt-2': action({ block: { kind: 'heading', level: 2 } }),
    'Mod-Alt-3': action({ block: { kind: 'heading', level: 3 } }),
    'Mod-Alt-0': action({ block: { kind: 'paragraph' } }),
    'Mod-Shift-7': action({ block: { kind: 'ordered' } }),
    'Mod-Shift-8': action({ block: { kind: 'bullet' } }),
    'Mod-Shift-9': action({ block: { kind: 'task' } }),
    'Mod-Shift-.': action({ block: { kind: 'quote' } }),
    'Mod-Enter': action({ task: true }),
    Tab: () => run((context) => indentItems(context, 1)),
    'Shift-Tab': () => run((context) => indentItems(context, -1)),
  };
}
