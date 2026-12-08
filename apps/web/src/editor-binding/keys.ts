import type { Markup } from '@between-pages/markup';
import { Plugin, TextSelection, type EditorState, type Transaction } from 'prosemirror-state';
import {
  convertLead,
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

/**
 * Enter (`paragraph`) and Shift-Enter (`lineBreak`), from the keys or as the browser's
 * `beforeinput`, each break the line once; it goes after the plugins that see keys first.
 * On iOS ProseMirror lets the Enter key through and, unless the DOM changes within 200 ms,
 * replays it to `handleKeyDown` with no keydown event of its own; the `beforeinput` here
 * cancels the browser's break, so no change comes and the replay would break it again.
 */
export function lineBreaks(paragraph: () => boolean, lineBreak: () => boolean): Plugin {
  let broken = false;
  return new Plugin({
    props: {
      handleKeyDown: (_view, event) => {
        if (event.key !== 'Enter' || event.ctrlKey || event.metaKey || event.altKey) return false;
        if (broken) {
          broken = false;
          return true;
        }
        return event.shiftKey ? lineBreak() : paragraph();
      },
      handleDOMEvents: {
        keydown: () => {
          broken = false;
          return false;
        },
        beforeinput: (view, event) => {
          const { inputType } = event as InputEvent;
          if (inputType !== 'insertParagraph' && inputType !== 'insertLineBreak') return false;
          if (view.composing) return false;
          event.preventDefault();
          broken = true;
          return inputType === 'insertParagraph' ? paragraph() : lineBreak();
        },
      },
    },
  });
}

/**
 * A space (or a full-width one) typed by itself, outside a composition, first tries the
 * Chinese keyboard's leads (`convertLead`, block-markers-always-hidden D4); anything else
 * is typed as usual.
 */
export function typedLeads(run: (command: Command) => boolean): Plugin {
  return new Plugin({
    props: {
      handleTextInput: (view, _from, _to, text) =>
        (text === ' ' || text === '\u3000') && !view.composing && run(convertLead),
    },
  });
}
