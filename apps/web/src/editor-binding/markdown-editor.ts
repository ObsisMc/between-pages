import { markup, portable, type Markup } from '@between-pages/markup';
import { keymap } from 'prosemirror-keymap';
import { EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { continueList, unmarkLine } from './commands.ts';
import { formatsPlugin, measureLead } from './formats.ts';
import { plainText } from './input.ts';
import {
  commandOf,
  commandTransaction,
  formatKeys,
  type Command,
  type FormatAction,
} from './keys.ts';
import { caretRect, typingPlugins, type TypingOptions } from './typing.ts';
import { docOf, indexOf, lengthOf, posOf, replaceText, textOfDoc } from './schema.ts';

export type MarkdownEditorOptions = {
  value: string;
  onChange(value: string): void;
  /** The field's accessible name. */
  label: string;
  /** Most `String.length` the value may reach, as an input's `maxLength`. */
  maxLength: number;
  placeholder?: string | undefined;
} & TypingOptions;

export type MarkdownEditor = {
  view: EditorView;
  /** Runs a format command on the selection, as the diary editor's `format` (D6). */
  format(action: FormatAction): boolean;
  /** Puts `text` at the selection; with `from`, replacing from index `from` (as the diary's). */
  insert(text: string, from?: number): void;
  /** The caret's box on screen. */
  caretRect(): DOMRect;
  /** Replaces the whole value from outside (a form reset); the undo history starts again. */
  setText(text: string): void;
  destroy(): void;
};

type Snapshot = { text: string; from: number; to: number };

/** Edits typed within this long of each other undo together. */
const UNDO_GROUP_MS = 500;
const UNDO_DEPTH = 100;

/**
 * A short Markdown field's editor (markdown-formatting D11): the diary editor's look,
 * formats, commands and shortcuts on a plain string, without Yjs or authors. Every format
 * marker is the user's own, so no command is refused.
 */
export function createMarkdownEditor(
  place: HTMLElement,
  { value, onChange, label, maxLength, placeholder, ...typing }: MarkdownEditorOptions,
): MarkdownEditor {
  let formats: { text: string; result: Markup } | undefined;
  const formatsOf = (text: string): Markup => {
    if (formats?.text !== text) formats = { text, result: markup(text, formats?.result) };
    return formats.result;
  };
  let undone: Snapshot[] = [];
  let redone: Snapshot[] = [];
  let lastEdit = 0;
  let compositionTimer: ReturnType<typeof setTimeout> | undefined;

  const snapshot = (state: EditorState): Snapshot => ({
    text: textOfDoc(state.doc),
    from: indexOf(state.doc, state.selection.from),
    to: indexOf(state.doc, state.selection.to),
  });

  /** Replaces `from..to` with `text` and puts the caret after it. */
  function replace(from: number, to: number, text: string): Transaction {
    const tr = view.state.tr;
    replaceText(tr, from, to, text);
    const caret = posOf(tr.doc, from + text.length);
    return tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView();
  }

  function insert(text: string): boolean {
    if (view.composing) return false;
    const { doc, selection } = view.state;
    const from = indexOf(doc, selection.from);
    const to = indexOf(doc, selection.to);
    // What fits under the cap, like a pasted input: the rest is dropped, not refused.
    let fits = text.slice(0, Math.max(0, maxLength - (lengthOf(doc) - (to - from))));
    if (/[\uD800-\uDBFF]$/.test(fits)) fits = fits.slice(0, -1);
    if (fits || from !== to) view.dispatch(replace(from, to, fits));
    return true;
  }

  function run(command: Command): boolean {
    if (view.composing) return false;
    const done = commandTransaction(view.state, formatsOf, () => true, command);
    if (!done || 'refusal' in done) return false;
    if (done.steps.length) view.dispatch(done);
    return true;
  }

  /** Deletion that crosses a line break, which the browser would do on the DOM lines. */
  function erase(direction: -1 | 1): boolean {
    if (view.composing) return false;
    const { doc, selection } = view.state;
    const from = indexOf(doc, selection.from);
    const to = indexOf(doc, selection.to);
    const text = textOfDoc(doc);
    if (from !== to) view.dispatch(replace(from, to, ''));
    else if (direction < 0 && text[from - 1] === '\n') view.dispatch(replace(from - 1, from, ''));
    else if (direction > 0 && text[from] === '\n') view.dispatch(replace(from, from + 1, ''));
    else return false;
    return true;
  }

  function history(direction: 'undo' | 'redo'): boolean {
    const [from, to] = direction === 'undo' ? [undone, redone] : [redone, undone];
    const target = from.pop();
    if (!target || view.composing) return true;
    to.push(snapshot(view.state));
    const now = textOfDoc(view.state.doc);
    // Only the changed middle is replaced, so the lines around it stay as they are.
    let start = 0;
    while (start < now.length && now[start] === target.text[start]) start++;
    let end = 0;
    while (
      end < now.length - start &&
      end < target.text.length - start &&
      now[now.length - 1 - end] === target.text[target.text.length - 1 - end]
    )
      end++;
    const tr = view.state.tr;
    replaceText(tr, start, now.length - end, target.text.slice(start, target.text.length - end));
    tr.setSelection(
      TextSelection.create(tr.doc, posOf(tr.doc, target.from), posOf(tr.doc, target.to)),
    );
    view.dispatch(tr.setMeta(HISTORY, true).scrollIntoView());
    lastEdit = 0;
    return true;
  }

  measureLead(place);
  const view: EditorView = new EditorView(place, {
    state: stateOf(value),
    attributes: (state) => ({
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': label,
      class: 'markdown-editor',
      style: 'white-space: pre-wrap',
      ...(placeholder && { 'data-placeholder': placeholder }),
      ...(state.doc.content.size === 2 && { 'data-empty': '' }),
    }),
    clipboardTextSerializer: (_slice, view) => {
      const { from, to } = view.state.selection;
      return portable(
        textOfDoc(view.state.doc),
        indexOf(view.state.doc, from),
        indexOf(view.state.doc, to),
      );
    },
    dispatchTransaction(tr) {
      const before = view.state;
      view.updateState(view.state.apply(tr));
      if (!tr.docChanged) return;
      if (!tr.getMeta(HISTORY)) {
        const now = Date.now();
        if (now - lastEdit > UNDO_GROUP_MS)
          undone = [...undone, snapshot(before)].slice(-UNDO_DEPTH);
        redone = [];
        lastEdit = now;
      }
      onChange(textOfDoc(view.state.doc));
    },
    handleDOMEvents: {
      beforeinput: (_view, event) => {
        const { inputType } = event as InputEvent;
        if (inputType === 'historyUndo' || inputType === 'historyRedo') {
          event.preventDefault();
          return history(inputType === 'historyUndo' ? 'undo' : 'redo');
        }
        if (
          (inputType === 'insertParagraph' || inputType === 'insertLineBreak') &&
          !view.composing
        ) {
          event.preventDefault();
          if (inputType === 'insertParagraph') newLine();
          else insert('\n');
          return true;
        }
        return false;
      },
      paste: (_view, event) => {
        event.preventDefault();
        insert(plainText(event.clipboardData?.getData('text/plain') ?? ''));
        return true;
      },
      // A drop would bring the other place's structure; the text can be pasted.
      drop: (_view, event) => {
        event.preventDefault();
        return true;
      },
      // The formats drawn during a composition only moved; the transaction after it draws
      // them again (D5, invariant 8). ProseMirror reads the composed text in a microtask.
      compositionend: () => {
        clearTimeout(compositionTimer);
        compositionTimer = setTimeout(() => {
          if (!view.composing) view.dispatch(view.state.tr);
        });
        return false;
      },
    },
  });

  function newLine(): boolean {
    return run(continueList) || insert('\n');
  }

  function stateOf(text: string): EditorState {
    return EditorState.create({
      doc: docOf(text),
      plugins: [
        formatsPlugin({ formatsOf, frozen: () => view?.composing ?? false }),
        ...typingPlugins(typing),
        new Plugin({
          // Past the cap only a composition can go: refusing it would break the IME.
          filterTransaction: (tr, state) =>
            !tr.docChanged ||
            view.composing ||
            lengthOf(tr.doc) <= maxLength ||
            lengthOf(tr.doc) <= lengthOf(state.doc),
        }),
        keymap({
          Enter: newLine,
          'Shift-Enter': () => insert('\n'),
          ...formatKeys(run),
          Backspace: () => run(unmarkLine) || erase(-1),
          Delete: () => erase(1),
          'Mod-z': () => history('undo'),
          'Mod-Shift-z': () => history('redo'),
          'Mod-y': () => history('redo'),
        }),
      ],
    });
  }

  return {
    view,
    format: (action) => run(commandOf(action)),
    insert(text, from) {
      if (from !== undefined) {
        const { doc, selection } = view.state;
        const start = posOf(doc, from);
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(doc, start, Math.max(selection.to, start)),
          ),
        );
      }
      insert(text);
    },
    caretRect: () => caretRect(view),
    setText(text) {
      if (text === textOfDoc(view.state.doc)) return;
      view.updateState(stateOf(text));
      undone = [];
      redone = [];
    },
    destroy() {
      clearTimeout(compositionTimer);
      view.destroy();
    },
  };
}

const HISTORY = 'markdown-editor-history';
