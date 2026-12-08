import {
  BODY,
  acceptBatch,
  authorRuns,
  buildBaseline,
  createDiaryDoc,
} from '@between-pages/collab';
import { MAX_MESSAGE_BYTES } from '@between-pages/contracts';
import { TextSelection } from 'prosemirror-state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { MAX_PASTE_BYTES } from './input.ts';
import { WRITE_SESSION_GAP_MS } from './write-session.ts';
import {
  FLASH_MS,
  createEditorBinding,
  type Caret,
  type EditorOperation,
  type Refusal,
} from './index.ts';

const ALICE = 'alice';
const BOB = 'bob';

/**
 * Alice's editor next to a stand-in for the server: every operation the editor emits is
 * checked with the server's own `acceptBatch`, and Bob's edits reach the editor only as
 * the re-encoded deltas the server would broadcast.
 */
const SLOTS: Record<string, string> = { [ALICE]: 'author-slot-1', [BOB]: 'author-slot-2' };

// Every binding a test made; destroyed after it, so no timer of one outlives its test.
const made: { destroy(): void }[] = [];

function setup(state?: { server: Y.Doc; bindings: Map<number, string> }) {
  const server = state?.server ?? createDiaryDoc();
  const bindings = state?.bindings ?? new Map<number, string>();
  const place = document.createElement('div');
  document.body.append(place);
  const operations: EditorOperation[] = [];
  const refusals: Refusal[] = [];
  const carets: (Caret | null)[] = [];
  const roundCounts: number[] = [];
  const binding = createEditorBinding(place, {
    userId: ALICE,
    authorClass: (author) => SLOTS[author] ?? null,
    onCaret: (caret) => carets.push(caret),
    onOperation: (operation) => operations.push(operation),
    onRefuse: (refusal) => refusals.push(refusal),
    onRoundCount: (count) => roundCounts.push(count),
  });
  made.push(binding);
  if (state) binding.applyUpdate(Y.encodeStateAsUpdate(server), bindings);
  const { view } = binding;
  let committed = 0;

  const editor = {
    binding,
    view,
    operations,
    refusals,
    carets,
    roundCounts,
    server,
    bindings,
    text: () => binding.text(),
    serverText: () => server.getText(BODY).toString(),
    authors: () => authorRuns(server, bindings).map((run) => [run.author, run.text]),
    select(from: number, to = from) {
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, binding.positionOf(from), binding.positionOf(to)),
        ),
      );
    },
    caret: () => [
      binding.indexAt(view.state.selection.from),
      binding.indexAt(view.state.selection.to),
    ],
    /** What ProseMirror dispatches for typed text. */
    type(content: string) {
      for (const char of content) view.dispatch(view.state.tr.insertText(char));
    },
    press(key: string, init: KeyboardEventInit = {}) {
      const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
      view.dom.dispatchEvent(down);
    },
    release(key: string) {
      view.dom.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    },
    paste(content: string) {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', {
        value: { getData: (type: string) => (type === 'text/plain' ? content : '') },
      });
      view.dom.dispatchEvent(event);
    },
    /** Sends the operations emitted since the last call to the server, which must accept. */
    commit() {
      const updates = operations.slice(committed).map((operation) => operation.update);
      committed = operations.length;
      if (!updates.length) return;
      const result = acceptBatch(server, updates, ALICE, bindings);
      expect(result).toMatchObject({ ok: true });
      if (result.ok) for (const client of result.claimedClientIds) bindings.set(client, ALICE);
    },
    /** Bob edits his own copy of the server state; the editor receives the server's delta. */
    bob(edit: (text: Y.Text) => void) {
      const copy = createDiaryDoc();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(server));
      let update: Uint8Array | undefined;
      copy.on('update', (u: Uint8Array) => (update = u));
      edit(copy.getText(BODY));
      const result = acceptBatch(server, [update!], BOB, bindings);
      if (!result.ok) throw new Error(result.reason);
      for (const client of result.claimedClientIds) bindings.set(client, BOB);
      binding.applyUpdate(result.delta, bindings);
    },
  };
  return editor;
}

/** Alice wrote "今天很累，" and Bob then added "抱抱！" after it, as committed state. */
function alongsideBob() {
  const editor = setup();
  editor.type('今天很累，');
  editor.commit();
  editor.bob((text) => text.insert(5, '抱抱！'));
  return editor;
}

const insertedStrings = (update: Uint8Array) =>
  Y.decodeUpdate(update)
    .structs.filter((s): s is Y.Item => s instanceof Y.Item)
    .map((item) => (item.content as Y.ContentString).str);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-26T09:00:00Z'));
});

afterEach(() => {
  for (const binding of made.splice(0)) binding.destroy();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('editor binding', () => {
  it('turns each insert, delete and replace into one operation the server accepts', () => {
    const editor = setup();
    editor.type('Hello');
    editor.press('Backspace');
    editor.select(0, 4);
    editor.type('J');

    expect(editor.operations.map((op) => op.intent)).toEqual([
      [{ kind: 'insert', text: 'H', before: '', after: '' }],
      [{ kind: 'insert', text: 'e', before: 'H', after: '' }],
      [{ kind: 'insert', text: 'l', before: 'He', after: '' }],
      [{ kind: 'insert', text: 'l', before: 'Hel', after: '' }],
      [{ kind: 'insert', text: 'o', before: 'Hell', after: '' }],
      [{ kind: 'delete', text: 'o', before: 'Hell', after: '' }],
      [{ kind: 'replace', deleted: 'Hell', inserted: 'J', before: '', after: '' }],
    ]);
    editor.commit();
    expect(editor.text()).toBe('J');
    expect(editor.serverText()).toBe('J');
  });

  it('keeps about 20 graphemes of context around a change', () => {
    const editor = setup();
    editor.paste('一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯');
    editor.select(22);
    editor.type('😀');

    expect(editor.operations.at(-1)!.intent).toEqual([
      {
        kind: 'insert',
        text: '😀',
        before: '三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑',
        after: '寅卯',
      },
    ]);
  });

  it('translates the steps themselves, so repeated characters keep their identity', () => {
    // A string diff cannot tell Alice's "哈" from Bob's "哈哈" and deletes Bob's.
    const editor = setup();
    editor.type('哈');
    editor.commit();
    editor.bob((text) => text.insert(1, '哈哈'));
    editor.select(1);
    editor.press('Backspace');
    editor.commit();

    expect(editor.authors()).toEqual([[BOB, '哈哈']]);
  });

  it('applies every step of a multi-step transaction in one operation', () => {
    const editor = setup();
    editor.type('ac');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('b', 2).insertText('d', 4));
    editor.commit();

    expect(editor.operations).toHaveLength(3);
    expect(editor.operations[2]!.intent.map((i) => i.kind === 'insert' && i.text)).toEqual([
      'b',
      'd',
    ]);
    expect(editor.serverText()).toBe('abcd');
  });

  it('shows remote deltas and keeps the caret on the same text', () => {
    const editor = alongsideBob();
    editor.select(2);
    editor.bob((text) => text.insert(0, '早，'));

    expect(editor.text()).toBe('早，今天很累，抱抱！');
    expect(editor.caret()).toEqual([4, 4]);
    expect(editor.operations).toHaveLength(5);
  });

  it('refuses text with an author the server has not named', () => {
    const editor = setup();
    const stranger = createDiaryDoc();
    stranger.getText(BODY).insert(0, 'x');

    expect(() => editor.binding.applyUpdate(Y.encodeStateAsUpdate(stranger), new Map())).toThrow(
      'has no bound author',
    );
    expect(editor.text()).toBe('');
  });

  it('refuses control characters the server would reject', () => {
    const editor = setup();
    editor.type('a\u0007');

    expect(editor.refusals).toEqual(['CONTROL_CHARACTER']);
    expect(editor.text()).toBe('a');
  });
});

describe('characters by identity', () => {
  it('[adr:diary-collaboration-kernel#26] names the other person’s characters in an index range by clientID and clock', () => {
    const editor = alongsideBob(); // 今天很累，抱抱！ — Bob's from index 5
    const bob = [...editor.bindings].find(([, user]) => user === BOB)![0];

    expect(editor.binding.othersCharacters(0, 20)).toEqual([
      { client: bob, clock: 0, length: 3, index: 5 },
    ]);
    expect(editor.binding.othersCharacters(6, 7)).toEqual([
      { client: bob, clock: 1, length: 1, index: 6 },
    ]);
    expect(editor.binding.othersCharacters(0, 5)).toEqual([]);
  });
});

describe('a selection that leaves the editor', () => {
  it('[adr:unread-and-day-page#9] edits nothing while the page selection reaches into another editor', () => {
    const editor = setup();
    editor.type('我的字');
    editor.commit();
    const other = document.createElement('div');
    other.contentEditable = 'true';
    other.textContent = '另一篇';
    document.body.append(other);
    const inside = editor.view.dom.querySelector('p, div')!.firstChild ?? editor.view.dom;
    document.getSelection()!.setBaseAndExtent(inside, 1, other.firstChild!, 2);
    const before = editor.operations.length;

    for (const key of ['Backspace', 'Delete', 'Enter', 'x']) editor.press(key);
    const typed = new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: 'y',
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(typed);
    editor.paste('粘贴');
    const cut = new Event('cut', { bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(cut);

    expect(typed.defaultPrevented).toBe(true);
    expect(cut.defaultPrevented).toBe(true);
    expect(editor.operations.length).toBe(before);
    expect(editor.text()).toBe('我的字');
    expect(other.textContent).toBe('另一篇');
    document.getSelection()!.removeAllRanges();
  });
});

describe('reading position', () => {
  it('[adr:unread-and-day-page#8] keeps an anchor on its character while the other person writes before it', () => {
    const editor = alongsideBob(); // 今天很累，抱抱！ — Bob's from index 5
    const anchor = editor.binding.anchorAt(6); // the second 抱

    editor.bob((text) => text.insert(0, '早上好。'));
    expect(editor.binding.indexOfAnchor(anchor)).toBe(10);
    editor.bob((text) => text.delete(9, 2)); // 抱抱 → the anchor's character is gone
    expect(editor.binding.indexOfAnchor(anchor)).toBe(9);
    expect(editor.text()).toBe('早上好。今天很累，！');
  });

  it('finds the next character the user wrote, past the other person’s', () => {
    const editor = alongsideBob();
    editor.bob((text) => text.insert(0, '早'));
    expect(editor.binding.ownCharacterFrom(0)).toBe(1);
    expect(editor.binding.ownCharacterFrom(3)).toBe(3);
    expect(editor.binding.ownCharacterFrom(6)).toBeNull();
  });

  it('highlights a passage briefly without changing the text', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const editor = alongsideBob();
    const operations = editor.operations.length;
    editor.binding.flash(5, 8);
    expect(editor.binding.view.dom.querySelector('.unread-flash')?.textContent).toBe('抱抱！');
    vi.advanceTimersByTime(FLASH_MS);
    expect(editor.binding.view.dom.querySelector('.unread-flash')).toBeNull();
    expect(editor.operations.length).toBe(operations);
  });
});

describe('unread marks', () => {
  const marked = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.querySelectorAll('.day-text-unread')].map((el) => el.textContent);
  const kinds = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.querySelectorAll('.day-text-unread, .day-text-kept')].map((el) => [
      el.classList.contains('day-text-kept') ? 'kept' : 'unread',
      el.textContent,
    ]);
  const bobClient = (editor: ReturnType<typeof setup>) =>
    [...editor.bindings].find(([, user]) => user === BOB)![0];

  it('[adr:read-marks-until-leaving#9] marks the other person’s characters outside the coverage, following them through edits', () => {
    const editor = alongsideBob(); // 今天很累，抱抱！ — Bob's 抱抱！ from clock 0
    const bob = bobClient(editor);
    expect(marked(editor)).toEqual([]);

    editor.binding.showUnread([{ clientId: bob, from: 1, to: 2 }]);
    expect(marked(editor)).toEqual(['抱', '！']);
    // Bob writes before the marks and deletes one: the marks stay on their characters.
    editor.bob((text) => text.insert(0, '早'));
    editor.bob((text) => text.delete(8, 1));
    expect(editor.text()).toBe('早今天很累，抱抱');
    expect(marked(editor)).toEqual(['早', '抱']);
    // Alice's own text is never her unread.
    editor.select(0);
    editor.type('嗨');
    expect(marked(editor)).toEqual(['早', '抱']);

    editor.binding.showUnread(null);
    expect(marked(editor)).toEqual([]);
  });

  it('[adr:read-marks-until-leaving#8] marks nothing while 只看我的文字 hides the other person’s text', () => {
    const editor = alongsideBob();
    editor.binding.showUnread([], [{ clientId: bobClient(editor), from: 0, to: 1 }]);
    expect(kinds(editor)).toEqual([
      ['kept', '抱'],
      ['unread', '抱！'],
    ]);
    editor.binding.setOwnTextOnly(true);
    expect(kinds(editor)).toEqual([]);
    editor.binding.setOwnTextOnly(false);
    expect(kinds(editor)).toEqual([
      ['kept', '抱'],
      ['unread', '抱！'],
    ]);
  });

  it('draws light characters as kept, read or not, and read ones outside it unmarked', () => {
    const editor = alongsideBob(); // Bob's 抱抱！ from clock 0
    const bob = bobClient(editor);
    // 抱抱 read, the first of them kept; ！ unread but arrived in view.
    editor.binding.showUnread(
      [{ clientId: bob, from: 0, to: 2 }],
      [
        { clientId: bob, from: 0, to: 1 },
        { clientId: bob, from: 2, to: 3 },
      ],
    );
    expect(kinds(editor)).toEqual([
      ['kept', '抱'],
      ['kept', '！'],
    ]);
    expect(marked(editor)).toEqual([]);
  });

  it('keeps a jumped-to passage highlighted for the whole flash once it is read', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const editor = alongsideBob();
    editor.binding.showUnread([]);
    editor.binding.flash(5, 8);
    vi.advanceTimersByTime(FLASH_MS / 2);
    editor.binding.showUnread([{ clientId: bobClient(editor), from: 0, to: 3 }]);
    expect(marked(editor)).toEqual([]);
    expect(editor.view.dom.querySelector('.unread-flash')?.textContent).toBe('抱抱！');
    vi.advanceTimersByTime(FLASH_MS / 2);
    expect(editor.view.dom.querySelector('.unread-flash')).toBeNull();
  });
});

describe('margin bars', () => {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const bars = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.parentElement!.querySelectorAll<HTMLElement>('.unread-bar')].map((bar) => [
      bar.style.top,
      bar.style.height,
    ]);

  it('draws a bar beside each line with unread text, none for light text or while hidden', async () => {
    // Each unread piece lies on a line by its first character: 抱 on line 1, ！ on line 2.
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      if (!this.classList.contains('day-text-unread')) return [] as unknown as DOMRectList;
      const line = this.textContent?.startsWith('！') ? 2 : 1;
      return [new DOMRect(0, line * 30, 40, 20)] as unknown as DOMRectList;
    });
    try {
      const editor = alongsideBob(); // Bob's 抱抱！
      const bob = [...editor.bindings].find(([, user]) => user === BOB)![0];
      editor.binding.showUnread([{ clientId: bob, from: 1, to: 2 }]);
      await nextFrame();
      expect(bars(editor)).toEqual([
        ['30px', '20px'],
        ['60px', '20px'],
      ]);
      // 抱 kept light: only the line with ！ keeps its bar.
      editor.binding.showUnread(
        [{ clientId: bob, from: 1, to: 2 }],
        [{ clientId: bob, from: 0, to: 1 }],
      );
      await nextFrame();
      expect(bars(editor)).toEqual([['60px', '20px']]);
      editor.binding.setOwnTextOnly(true);
      await nextFrame();
      expect(bars(editor)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('authors on screen', () => {
  const colored = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.querySelectorAll('[class*="author-slot"]')].map((el) => [
      el.className,
      el.textContent,
    ]);

  it('colors each author’s text by their slot, with no background', () => {
    const editor = alongsideBob();

    expect(colored(editor)).toEqual([
      ['author-slot-1', '今天很累，'],
      ['author-slot-2', '抱抱！'],
    ]);
    editor.type('嗯');
    expect(colored(editor).at(-1)).toEqual(['author-slot-1', '嗯']);
  });

  it('[adr:diary-collaboration-kernel#3] shows only the own text read-only, changing nothing, and restores both', () => {
    const editor = alongsideBob();
    editor.commit();
    const before = Y.encodeStateVector(editor.server);
    const made = editor.operations.length;

    editor.binding.setOwnTextOnly(true);
    expect(editor.view.dom.querySelector('.author-hidden')?.textContent).toBe('抱抱！');
    editor.select(5);
    editor.type('不该写入');
    editor.press('z', { ctrlKey: true });
    expect(editor.operations).toHaveLength(made);

    editor.binding.setOwnTextOnly(false);
    expect(editor.view.dom.querySelector('.author-hidden')).toBeNull();
    editor.type('好');
    expect(editor.operations).toHaveLength(made + 1);
    expect(Y.encodeStateVector(editor.server)).toEqual(before);
  });

  it('names the character at an index by identity and author', () => {
    const editor = alongsideBob();
    const bob = [...editor.bindings].find(([, user]) => user === BOB)![0];

    expect(editor.binding.characterAt(6)).toEqual({ client: bob, clock: 1, author: BOB });
    expect(editor.binding.characterAt(0)).toMatchObject({ clock: 0, author: ALICE });
    expect(editor.binding.characterAt(8)).toBeNull();
  });
});

describe('carets', () => {
  const caretOf = (doc: Y.Doc, index: number) => {
    const bytes = Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(doc.getText(BODY), index),
    );
    return { anchor: bytes, head: bytes };
  };

  it('[adr:diary-collaboration-kernel#25] shows a caret on text not received yet only once that text arrives', () => {
    const editor = setup();
    editor.type('早安');
    editor.commit();
    // Bob types in his copy and puts his caret inside his new text, before it reaches Alice.
    const copy = createDiaryDoc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(editor.server));
    let update: Uint8Array | undefined;
    copy.on('update', (u: Uint8Array) => (update = u));
    copy.getText(BODY).insert(2, '！？');
    const ahead = caretOf(copy, 3);

    editor.binding.showCaret(BOB, ahead, { name: 'bob', className: 'author-slot-2' });
    expect(editor.view.dom.querySelector('.remote-caret')).toBeNull();

    const result = acceptBatch(editor.server, [update!], BOB, editor.bindings);
    if (!result.ok) throw new Error(result.reason);
    for (const client of result.claimedClientIds) editor.bindings.set(client, BOB);
    editor.binding.applyUpdate(result.delta, editor.bindings);

    const shown = editor.view.dom.querySelector('.remote-caret');
    expect(shown?.getAttribute('data-name')).toBe('bob');
    expect(shown?.previousSibling?.textContent).toBe('！');
    editor.binding.showCaret(BOB, null, { name: 'bob', className: null });
    expect(editor.view.dom.querySelector('.remote-caret')).toBeNull();
  });

  it('reports the own caret as a relative position after the user moves it, and its leaving', () => {
    const place = document.createElement('div');
    document.body.append(place);
    const carets: ({ anchor: Uint8Array; head: Uint8Array } | null)[] = [];
    const binding = createEditorBinding(place, {
      userId: ALICE,
      onCaret: (caret) => carets.push(caret),
      onOperation: () => undefined,
      onRefuse: () => undefined,
    });
    binding.view.focus();
    binding.view.dispatch(binding.view.state.tr.insertText('你好'));
    const last = carets.at(-1)!;
    expect(last).not.toBeNull();
    expect(Y.decodeRelativePosition(last.head)).toMatchObject({ assoc: 0 });

    binding.view.dom.dispatchEvent(new FocusEvent('blur'));
    expect(carets.at(-1)).toBeNull();
    binding.destroy();
  });
});

describe('author protection', () => {
  it("[adr:diary-collaboration-kernel#3] Backspace jumps over the other person's text without deleting it", () => {
    const editor = alongsideBob();
    editor.press('Backspace');

    expect(editor.caret()).toEqual([5, 5]);
    editor.press('Backspace');
    editor.commit();
    expect(editor.text()).toBe('今天很累抱抱！');
    expect(editor.authors()).toEqual([
      [ALICE, '今天很累'],
      [BOB, '抱抱！'],
    ]);
  });

  it('[adr:diary-collaboration-kernel#3] Delete jumps forward, and stops at the edge without own text', () => {
    const editor = alongsideBob();
    editor.select(5);
    editor.press('Delete');

    expect(editor.caret()).toEqual([8, 8]);
    expect(editor.operations).toHaveLength(5);
    editor.select(0);
    editor.bob((text) => text.insert(0, '嗨'));
    editor.select(1);
    editor.press('Backspace');
    expect(editor.caret()).toEqual([0, 0]);
    expect(editor.text()).toBe('嗨今天很累，抱抱！');
  });

  it('[adr:diary-collaboration-kernel#3] a held key stops at the jump until it is released', () => {
    const editor = alongsideBob();
    editor.type('好');
    editor.select(6);
    editor.press('Backspace');
    editor.press('Backspace', { repeat: true });
    editor.press('Backspace', { repeat: true });

    expect(editor.text()).toBe('今天很累，抱抱！好');
    expect(editor.caret()).toEqual([5, 5]);
    editor.release('Backspace');
    editor.press('Backspace');
    expect(editor.text()).toBe('今天很累抱抱！好');
  });

  it('[adr:diary-collaboration-kernel#3] refuses deleting, typing, cutting or pasting over a mixed selection', () => {
    const editor = alongsideBob();
    const { view } = editor;
    editor.select(3, 7);
    editor.press('Backspace');
    editor.type('x');
    editor.paste('y');
    view.dispatch(view.state.tr.deleteSelection()); // what ProseMirror's cut dispatches

    expect(editor.refusals).toEqual(Array(4).fill('FOREIGN_TEXT'));
    expect(editor.text()).toBe('今天很累，抱抱！');
    expect(editor.operations).toHaveLength(5);
  });

  it("[adr:diary-collaboration-kernel#3] inserts and line breaks inside the other person's text are the writer's", () => {
    const editor = alongsideBob();
    editor.select(6);
    editor.press('Enter');
    editor.type('嗯');
    editor.commit();

    expect(editor.authors()).toEqual([
      [ALICE, '今天很累，'],
      [BOB, '抱'],
      [ALICE, '\n嗯'],
      [BOB, '抱！'],
    ]);
  });

  it('blocks dropping dragged text', () => {
    const editor = alongsideBob();
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(drop);

    expect(drop.defaultPrevented).toBe(true);
  });
});

describe('personal undo', () => {
  const undo = (editor: ReturnType<typeof setup>) => editor.press('z', { ctrlKey: true });
  const redo = (editor: ReturnType<typeof setup>) =>
    editor.press('z', { ctrlKey: true, shiftKey: true });

  it("[adr:diary-collaboration-kernel#3] [adr:diary-collaboration-kernel#19] undo and redo leave the other person's text alone", () => {
    const editor = setup();
    editor.type('今天很累');
    editor.commit();
    editor.bob((text) => text.insert(2, '（抱抱）'));
    undo(editor);
    editor.commit();

    expect(editor.authors()).toEqual([[BOB, '（抱抱）']]);
    redo(editor);
    editor.commit();
    expect(editor.text()).toBe('今天（抱抱）很累');
    expect(editor.authors().filter(([author]) => author === BOB)).toEqual([[BOB, '（抱抱）']]);
  });

  it('[adr:diary-collaboration-kernel#19] undo restores own deleted text as a new own operation', () => {
    const editor = setup();
    editor.type('写字');
    editor.press('Backspace');
    undo(editor);
    editor.commit();

    expect(editor.operations.at(-1)!.intent).toEqual([
      { kind: 'insert', text: '字', before: '写', after: '' },
    ]);
    // The restored character is new: Alice's again, under a later clock.
    expect(editor.serverText()).toBe('写字');
    expect(editor.authors()).toEqual([
      [ALICE, '写'],
      [ALICE, '字'],
    ]);
  });

  it('[adr:diary-collaboration-kernel#19] undo never reverts what the other person wrote', () => {
    const editor = setup();
    editor.bob((text) => text.insert(0, '抱抱'));
    undo(editor);

    expect(editor.text()).toBe('抱抱');
    expect(editor.operations).toEqual([]);
  });

  it("routes the browser's own undo and line-break input through the same paths", () => {
    const editor = setup();
    const input = (inputType: string) =>
      editor.view.dom.dispatchEvent(
        new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }),
      );
    editor.type('一');
    input('insertParagraph');
    expect(editor.text()).toBe('一\n');
    input('historyUndo'); // typing, line breaks included, is one undo step
    expect(editor.text()).toBe('');
    input('historyRedo');
    editor.commit();

    expect(editor.serverText()).toBe('一\n');
  });

  it('breaks the line once when iOS replays the Enter key after its own line break', () => {
    const editor = setup();
    const { view } = editor;
    // What prosemirror-view does on iOS: lets the Enter keydown through, then, with no DOM
    // change after it, hands the same key to `handleKeyDown` with no keydown event.
    const replay = () =>
      view.someProp('handleKeyDown', (handle) =>
        handle(view, new KeyboardEvent('keydown', { key: 'Enter' })),
      );
    const enterDown = () =>
      view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const breakLine = (inputType: string) =>
      view.dom.dispatchEvent(
        new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }),
      );
    editor.type('一');
    enterDown();
    expect(editor.text()).toBe('一\n');

    breakLine('insertParagraph');
    replay();
    breakLine('insertLineBreak');
    replay();
    expect(editor.text()).toBe('一\n\n\n');

    // A real Enter after that breaks the line again.
    enterDown();
    expect(editor.text()).toBe('一\n\n\n\n');
  });

  it('read-only makes no operation from typing, pasting or undo, and still shows remote text', () => {
    const editor = alongsideBob();
    editor.type('累');
    editor.commit();
    const before = editor.operations.length;
    editor.binding.setEditable(false);
    expect(editor.view.dom.getAttribute('contenteditable')).toBe('false');

    editor.type('字');
    editor.paste('贴');
    editor.press('z', { ctrlKey: true });
    expect(editor.operations).toHaveLength(before);
    editor.bob((text) => text.insert(0, '早'));
    expect(editor.text()).toBe(editor.serverText());

    editor.binding.setEditable(true);
    editor.type('好');
    expect(editor.operations).toHaveLength(before + 1);
  });

  it('[adr:diary-collaboration-kernel#19] a new generation starts with an empty undo history', () => {
    const first = setup();
    first.type('上一起点');
    first.commit();
    const baseline = buildBaseline(Y.encodeStateAsUpdate(first.server));
    if (!baseline.ok) throw new Error(baseline.problem);
    first.binding.destroy();

    const server = createDiaryDoc();
    Y.applyUpdate(server, baseline.baseline);
    const next = setup({ server, bindings: first.bindings });
    undo(next);

    expect(next.text()).toBe('上一起点');
    expect(next.operations).toEqual([]);
  });
});

describe('IME composition', () => {
  const compositionEvent = (editor: ReturnType<typeof setup>, type: string) =>
    editor.view.dom.dispatchEvent(new CompositionEvent(type, { bubbles: true }));

  it('emits only the confirmed text, once', () => {
    const editor = setup();
    editor.type('我');
    compositionEvent(editor, 'compositionstart');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('n'));
    view.dispatch(view.state.tr.insertText('ni', 2, 3));
    compositionEvent(editor, 'compositionend');
    // ProseMirror's read of the final DOM change, after the end event.
    view.dispatch(view.state.tr.insertText('你', 2, 4).setMeta('composition', 1));
    editor.commit();

    expect(editor.operations).toHaveLength(2);
    expect(editor.operations[1]!.intent).toEqual([
      { kind: 'insert', text: '你', before: '我', after: '' },
    ]);
    expect(insertedStrings(editor.operations[1]!.update)).toEqual(['你']);
    expect(editor.serverText()).toBe('我你');
    // The composed text takes its author's color once the composition ends.
    expect(editor.view.dom.querySelector('.author-slot-1')?.textContent).toBe('我你');
  });

  it('completes a composition whose last change was read before it ended', async () => {
    const editor = setup();
    compositionEvent(editor, 'compositionstart');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('h'));
    view.dispatch(view.state.tr.insertText('好', 1, 2));
    compositionEvent(editor, 'compositionend');
    expect(editor.operations).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve));
    editor.commit();

    expect(editor.operations).toHaveLength(1);
    expect(editor.serverText()).toBe('好');
  });

  it('holds remote deltas until the composition ends, then shows both', () => {
    const editor = alongsideBob();
    editor.select(5);
    compositionEvent(editor, 'compositionstart');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('z'));
    editor.bob((text) => text.insert(0, '早'));
    expect(editor.text()).toBe('今天很累，z抱抱！');
    view.dispatch(view.state.tr.insertText('在', 6, 7));
    compositionEvent(editor, 'compositionend');
    view.dispatch(view.state.tr.setMeta('composition', 1).insertText('在', 6, 7));
    editor.commit();

    expect(editor.text()).toBe('早今天很累，在抱抱！');
    expect(editor.serverText()).toBe(editor.text());
    expect(editor.caret()).toEqual([7, 7]);
    expect(insertedStrings(editor.operations.at(-1)!.update)).toEqual(['在']);
  });

  describe('the own caret the other person sees', () => {
    /** Where a sent caret lands in the committed text, as the other person's copy resolves it. */
    const landing = (editor: ReturnType<typeof setup>, caret: Caret | null) =>
      caret &&
      Y.createAbsolutePositionFromRelativePosition(
        Y.decodeRelativePosition(caret.head),
        editor.server,
      )?.index;
    /** Shows each candidate in turn where the caret is, as an input method does. */
    const compose = (editor: ReturnType<typeof setup>, candidates: string[], shown = '') => {
      const { view } = editor;
      const at = view.state.selection.from - shown.length;
      for (const candidate of candidates) {
        view.dispatch(view.state.tr.insertText(candidate, at, at + shown.length));
        shown = candidate;
      }
      return shown;
    };
    /** "AB" committed, the caret between A and B, focused. */
    const betweenAB = () => {
      const editor = setup();
      editor.view.focus();
      editor.type('AB');
      editor.commit();
      editor.select(1);
      return editor;
    };
    const ended = () => new Promise((resolve) => setTimeout(resolve));

    // Candidates as each input method shows them; the last is replaced by the confirmed text
    // before the composition ends, as Chromium reads it.
    it.each([
      ['Chinese pinyin', ['n', 'ni', 'nih', 'niha', 'nihao'], '你好'],
      ['Japanese conversion', ['n', 'に', 'にh', 'にほ', 'にほn', 'にほん', '日本'], '日本'],
      ['a dead key', ['´'], 'é'],
      ['Vietnamese Telex', ['v', 'vi', 'vie', 'viê', 'việt'], 'việt'],
      ['a keyboard composing whole Latin words', ['h', 'he', 'hel', 'hell', 'hello'], 'hello'],
    ])(
      '%s: stays where composing began, then follows the confirmed text',
      async (_method, candidates, confirmed) => {
        const editor = betweenAB();
        const before = editor.carets.length;
        compositionEvent(editor, 'compositionstart');
        const shown = compose(editor, candidates);
        compose(editor, [confirmed], shown);
        const during = editor.carets.slice(before);
        compositionEvent(editor, 'compositionend');
        await ended();
        editor.commit();

        expect(during.map((caret) => landing(editor, caret))).toEqual(during.map(() => 1));
        expect(editor.serverText()).toBe(`A${confirmed}B`);
        expect(landing(editor, editor.carets.at(-1)!)).toBe(1 + confirmed.length);
      },
    );

    it('Korean: follows each syllable as it is confirmed', async () => {
      const editor = betweenAB();
      // The input method confirms each syllable as its last candidate and starts the next.
      for (const candidates of [
        ['ㅎ', '하', '한'],
        ['ㄱ', '그', '글'],
      ]) {
        const confirmed = candidates.at(-1)!;
        compositionEvent(editor, 'compositionstart');
        compose(editor, candidates);
        compositionEvent(editor, 'compositionend');
        await ended();
        editor.commit();
        expect(landing(editor, editor.carets.at(-1)!)).toBe(
          editor.serverText().indexOf(confirmed) + 1,
        );
      }
      expect(editor.serverText()).toBe('A한글B');
    });

    it('returns to where it was when the composition is cancelled', async () => {
      const editor = betweenAB();
      compositionEvent(editor, 'compositionstart');
      const shown = compose(editor, ['n', 'ni']);
      compose(editor, [''], shown);
      compositionEvent(editor, 'compositionend');
      await ended();

      expect(editor.serverText()).toBe('AB');
      expect(landing(editor, editor.carets.at(-1)!)).toBe(1);
    });

    it('lands after the confirmed text when the other person wrote meanwhile', () => {
      const editor = alongsideBob();
      editor.view.focus();
      editor.select(5);
      compositionEvent(editor, 'compositionstart');
      const { view } = editor;
      view.dispatch(view.state.tr.insertText('z'));
      editor.bob((text) => text.insert(0, '早'));
      compositionEvent(editor, 'compositionend');
      view.dispatch(view.state.tr.setMeta('composition', 1).insertText('在', 6, 7));
      editor.commit();

      expect(editor.serverText()).toBe('早今天很累，在抱抱！');
      expect(landing(editor, editor.carets.at(-1)!)).toBe(7);
    });

    it("stays where the refused composition began over the other person's text", () => {
      const editor = alongsideBob();
      editor.view.focus();
      editor.select(4, 6);
      compositionEvent(editor, 'compositionstart');
      const { view } = editor;
      view.dispatch(view.state.tr.insertText('a'));
      compositionEvent(editor, 'compositionend');
      view.dispatch(view.state.tr.insertText('啊', 5, 6).setMeta('composition', 1));

      expect(editor.refusals).toEqual(['FOREIGN_TEXT']);
      expect(landing(editor, editor.carets.at(-1)!)).toBe(4);
    });
  });

  it("[adr:diary-collaboration-kernel#3] refuses a composition over the other person's text", () => {
    const editor = alongsideBob();
    editor.select(4, 6);
    compositionEvent(editor, 'compositionstart');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('a'));
    compositionEvent(editor, 'compositionend');
    view.dispatch(view.state.tr.insertText('啊', 5, 6).setMeta('composition', 1));

    expect(editor.refusals).toEqual(['FOREIGN_TEXT']);
    expect(editor.text()).toBe('今天很累，抱抱！');
    expect(editor.operations).toHaveLength(5);
  });
});

describe('Unicode', () => {
  it.each([
    ['a family emoji', '👨‍👩‍👧‍👦'],
    ['a flag', '🇨🇳'],
    ['a skin tone', '👍🏽'],
    ['a combining accent', 'é'],
  ])('Backspace removes %s as one character', (_, cluster) => {
    const editor = setup();
    editor.paste(`中文${cluster}`);
    editor.press('Backspace');
    editor.commit();

    expect(editor.text()).toBe('中文');
    expect(editor.operations.at(-1)!.intent).toEqual([
      { kind: 'delete', text: cluster, before: '中文', after: '' },
    ]);
  });

  it('Delete removes the cluster after the caret as one character', () => {
    const editor = setup();
    editor.paste('🇯🇵and');
    editor.select(0);
    editor.press('Delete');
    editor.commit();

    expect(editor.serverText()).toBe('and');
  });
});

describe('paste', () => {
  it('pastes plain text with ordinary line breaks', () => {
    const editor = setup();
    editor.paste('第一行\r\n第二行\r第三\u0000行\t！');
    editor.commit();

    expect(editor.serverText()).toBe('第一行\n第二行\n第三行\t！');
    expect(editor.operations).toHaveLength(1);
  });

  it('replaces an own selection in one operation', () => {
    const editor = setup();
    editor.type('今天累');
    editor.select(2, 3);
    editor.paste('开心');
    editor.commit();

    expect(editor.operations.at(-1)!.intent).toEqual([
      { kind: 'replace', deleted: '累', inserted: '开心', before: '今天', after: '' },
    ]);
    expect(editor.serverText()).toBe('今天开心');
  });

  it('accepts the largest paste whose operation still fits one submit message', () => {
    const editor = setup();
    editor.paste('字'.repeat(Math.floor(MAX_PASTE_BYTES / 3)));
    const [operation] = editor.operations;
    const message = JSON.stringify({
      v: 1,
      type: 'submit',
      diaryId: crypto.randomUUID(),
      batchId: crypto.randomUUID(),
      generationId: crypto.randomUUID(),
      operations: [
        {
          operationId: operation!.operationId,
          update: Buffer.from(operation!.update).toString('base64'),
          writtenAt: operation!.writtenAt.toISOString(),
        },
      ],
    });

    expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(MAX_MESSAGE_BYTES);
  });

  it('refuses a larger paste at input and creates no operation', () => {
    const editor = setup();
    editor.paste('a'.repeat(MAX_PASTE_BYTES + 1));

    expect(editor.refusals).toEqual(['PASTE_TOO_LARGE']);
    expect(editor.operations).toEqual([]);
    expect(editor.text()).toBe('');
  });
});

describe('written time', () => {
  const times = (editor: ReturnType<typeof setup>) =>
    editor.operations.map((op) => op.writtenAt.toISOString().slice(11, 19));

  it('gives continuous typing the time its write session started', () => {
    const editor = setup();
    editor.type('今天');
    vi.setSystemTime(new Date('2026-10-26T09:00:20Z'));
    editor.press('Backspace');
    editor.type('日');
    vi.setSystemTime(new Date('2026-10-26T09:00:20Z').getTime() + WRITE_SESSION_GAP_MS + 1);
    editor.type('记');

    expect(times(editor)).toEqual(['09:00:00', '09:00:00', '09:00:00', '09:00:00', '09:00:50']);
  });

  it('starts a new session at another place or for a replacement', () => {
    const editor = setup();
    editor.type('ab');
    vi.setSystemTime(new Date('2026-10-26T09:00:05Z'));
    editor.select(0);
    editor.type('x');
    vi.setSystemTime(new Date('2026-10-26T09:00:06Z'));
    editor.select(0, 1);
    editor.type('y');

    expect(times(editor)).toEqual(['09:00:00', '09:00:00', '09:00:05', '09:00:06']);
  });
});

describe('writing rounds', () => {
  const numbers = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.querySelectorAll('.round-mark:not(.round-mark-leave)')].map(
      (el) => el.firstChild?.textContent,
    );
  const clientOf = (editor: ReturnType<typeof setup>, user: string) =>
    [...editor.bindings].find(([, owner]) => owner === user)![0];
  /** Keys by author: every committed character of one author takes one key. */
  const keysBy = (editor: ReturnType<typeof setup>, keys: Record<string, number>) =>
    authorRuns(editor.server, editor.bindings).map((run) => ({
      client: run.client,
      clock: run.clock,
      length: run.text.length,
      key: keys[run.author]!,
    }));
  const show = (
    editor: ReturnType<typeof setup>,
    keys: Record<string, number>,
    pending: number | null = null,
  ) => {
    const ranges = keysBy(editor, keys);
    editor.binding.showRounds({ ranges: () => ranges, pending: () => pending });
  };

  it('[adr:text-round-numbers#5] numbers each passage by round, none for one round, and adds no text', () => {
    const editor = alongsideBob(); // 今天很累，抱抱！
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    expect(numbers(editor)).toEqual(['1', '2']);
    const first = editor.view.dom.querySelector('.round-mark')!;
    expect(first.getAttribute('aria-label')).toBe('第 1 轮');
    expect(first.previousSibling?.textContent).toBe('今天很累，');
    expect(editor.text()).toBe('今天很累，抱抱！');
    // Both passages end in full-width punctuation, so both numbers move back into it.
    expect(
      [...editor.view.dom.querySelectorAll('.round-mark')].map((el) =>
        el.classList.contains('round-mark-tucked'),
      ),
    ).toEqual([true, true]);

    show(editor, { [ALICE]: 0, [BOB]: 0 });
    expect(numbers(editor)).toEqual([]);
  });

  it('[adr:text-round-numbers#1] gives own unconfirmed text the last commit’s key, never its neighbour’s', () => {
    const editor = setup();
    editor.type('第一段很长的文字');
    editor.commit();
    editor.bob((text) => text.insert(8, '回复的话'));
    const ranges = keysBy(editor, { [ALICE]: 0, [BOB]: 1 });
    let pending: number | null = 4;
    editor.binding.showRounds({ ranges: () => ranges, pending: () => pending });
    editor.select(3);
    editor.type('补写的新内容');
    // Written in the middle of the old passage, it is the newest round, not the old one.
    expect(numbers(editor)).toEqual(['1', '3', '1', '2']);

    // Without a recent commit the new text waits unnumbered, inside the old passage.
    pending = null;
    editor.binding.showRounds({ ranges: () => ranges, pending: () => pending });
    expect(numbers(editor)).toEqual(['1', '2']);
  });

  /** The text of the pieces tinted as looked at, and the numbers shown, in text order. */
  const looked = (editor: ReturnType<typeof setup>) => ({
    current: [...editor.view.dom.querySelectorAll('.round-current')]
      .map((el) => el.textContent)
      .join(''),
    shown: [...editor.view.dom.querySelectorAll('.round-mark-shown')].map(
      (el) => el.firstChild?.textContent,
    ),
  });
  const NOTHING = { current: '', shown: [] };
  const ALICES = { current: '今天很累，', shown: ['1'] };
  const BOBS = { current: '抱抱！', shown: ['2'] };
  const selectAll = (editor: ReturnType<typeof setup>) => {
    const range = document.createRange();
    range.selectNodeContents(editor.view.dom);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  };
  const unselect = () => {
    getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
  };

  it('[adr:text-round-numbers#9] counts no round for a selected line break, which opens the next passage', () => {
    const editor = setup();
    editor.type('今天很累，');
    editor.commit();
    editor.bob((text) => text.insert(5, '\n抱抱！'));
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    // Her whole line with its line break, as Home then Shift+Down selects it: up to the
    // start of the next line.
    const range = document.createRange();
    range.setStart(editor.view.dom, 0);
    range.setEnd(editor.view.dom.children[1]!, 0);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    expect(looked(editor)).toEqual({ current: '今天很累，', shown: ['1'] });
    unselect();
  });

  it('[adr:text-round-numbers#9] hides the numbers until a round is looked at, then tints that round only', () => {
    const editor = alongsideBob(); // 今天很累，抱抱！
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const alice = { client: clientOf(editor, ALICE), clock: 0 };
    const bob = { client: clientOf(editor, BOB), clock: 0 };
    expect(numbers(editor)).toEqual(['1', '2']);
    expect(looked(editor)).toEqual(NOTHING);

    // A tap on Bob's reply: his round alone, with its number, never Alice's beside it.
    editor.binding.highlightRound(bob);
    expect(looked(editor)).toEqual(BOBS);
    expect(editor.text()).toBe('今天很累，抱抱！');

    // The mouse over Alice's text looks at her round instead, until it leaves.
    editor.binding.hoverRound(alice);
    expect(looked(editor)).toEqual(ALICES);
    editor.binding.hoverRound(null);
    expect(looked(editor)).toEqual(BOBS);

    // A selection over both rounds looks at both; without it the tap shows again.
    selectAll(editor);
    expect(looked(editor)).toEqual({ current: '今天很累，抱抱！', shown: ['1', '2'] });
    unselect();
    expect(looked(editor)).toEqual(BOBS);
  });

  it('[adr:rest-then-wheel-rounds#2] looks at the held round before a selection, the hover and the click', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const alice = { client: clientOf(editor, ALICE), clock: 0 };
    const bob = { client: clientOf(editor, BOB), clock: 0 };
    expect(editor.binding.roundCount()).toBe(2);
    expect(editor.roundCounts).toEqual([2]);

    editor.binding.highlightRound(bob);
    editor.binding.hoverRound(bob);
    editor.binding.holdRound(1);
    expect(looked(editor)).toEqual(ALICES);
    selectAll(editor);
    expect(looked(editor)).toEqual(ALICES);

    // The hold ended: the selection, the hover and the click come first again in turn.
    editor.binding.holdRound(null);
    expect(looked(editor).shown).toEqual(['1', '2']);
    unselect();
    expect(looked(editor)).toEqual(BOBS);
    editor.binding.hoverRound(alice);
    expect(looked(editor)).toEqual(ALICES);
    editor.binding.hoverRound(null);
    expect(looked(editor)).toEqual(BOBS);

    // Escape and typing end the hold.
    editor.binding.holdRound(1);
    editor.press('Escape');
    expect(looked(editor)).toEqual(NOTHING);
    editor.binding.holdRound(2);
    editor.select(0);
    editor.type('嗯');
    expect(looked(editor)).toEqual(NOTHING);
  });

  it('[adr:text-round-numbers#9] looks at a dragged round before everything, until it ends', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const bob = { client: clientOf(editor, BOB), clock: 0 };
    editor.binding.highlightRound(bob);
    editor.binding.holdRound(2);
    selectAll(editor);
    editor.binding.dragRound(1);
    expect(looked(editor)).toEqual(ALICES);
    editor.binding.dragRound(null);
    expect(looked(editor)).toEqual(BOBS);
    editor.binding.holdRound(null);
    unselect();
  });

  it('starts a drag on an unnumbered character from the nearest numbered round', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const bob = clientOf(editor, BOB);
    expect(editor.binding.roundNear(bob, 1)).toBe(2);
    // A comma Alice added later inside her text, too short to take a number of its own.
    editor.select(2);
    editor.type('，');
    editor.commit();
    const comma = authorRuns(editor.server, editor.bindings).find((run) => run.text === '，')!;
    const ranges = [
      ...keysBy(editor, { [ALICE]: 0, [BOB]: 1 }).filter((r) => r.clock !== comma.clock),
      { client: comma.client, clock: comma.clock, length: 1, key: 2 },
    ];
    editor.binding.showRounds({ ranges: () => ranges, pending: () => null });
    expect(editor.binding.roundOf(comma.client, comma.clock)).toBeNull();
    expect(editor.binding.roundNear(comma.client, comma.clock)).toBe(1);

    show(editor, { [ALICE]: 0, [BOB]: 0 });
    expect(editor.binding.roundNear(bob, 0)).toBeNull();
    expect(editor.binding.roundCount()).toBe(0);
    expect(editor.roundCounts).toEqual([2, 0]);
  });

  it('[adr:text-round-numbers#8] looks at a tapped round until typing, Escape or a press outside', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const bob = { client: clientOf(editor, BOB), clock: 0 };

    editor.binding.highlightRound(bob);
    expect(looked(editor).current).toBe('抱抱！');
    expect(editor.binding.roundOf(bob.client, 1)).toBe(2);

    editor.select(0);
    editor.type('嗯');
    expect(looked(editor)).toEqual(NOTHING);

    editor.binding.highlightRound(bob);
    editor.press('Escape');
    expect(looked(editor)).toEqual(NOTHING);

    editor.binding.highlightRound(bob);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(looked(editor)).toEqual(NOTHING);
  });

  it('[adr:text-round-numbers#9] shows the first numbers at once and fades later changes', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    expect(editor.view.dom.querySelectorAll('.round-mark-enter')).toHaveLength(0);

    // Bob's text now counts as the earlier round: both numbers change.
    show(editor, { [ALICE]: 5, [BOB]: 3 });
    expect(numbers(editor)).toEqual(['2', '1']);
    const old = [...editor.view.dom.querySelectorAll('.round-mark-old')].map(
      (el) => el.textContent,
    );
    expect(old).toEqual(['1', '2']);

    // One round left: the numbers go, fading out where they were.
    show(editor, { [ALICE]: 3, [BOB]: 3 });
    expect(numbers(editor)).toEqual([]);
    expect(editor.view.dom.querySelectorAll('.round-mark-leave')).toHaveLength(2);
  });

  it('[adr:text-round-numbers#10] takes the number beside the caret away while an IME composes', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    const bobsNumber = editor.view.dom.querySelectorAll('.round-mark')[1];
    const emitted = editor.operations.length;
    editor.select(5); // right before Alice's number
    const compose = (type: string) =>
      editor.view.dom.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
    compose('compositionstart');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('n'));
    expect(numbers(editor)).toEqual(['2']);
    expect(editor.view.dom.querySelector('.round-mark')).toBe(bobsNumber);
    expect(editor.operations).toHaveLength(emitted);

    compose('compositionend');
    view.dispatch(view.state.tr.insertText('嗯', 6, 7).setMeta('composition', 1));
    expect(editor.text()).toBe('今天很累，嗯抱抱！');
    expect(numbers(editor)).toEqual(['1', '2']);
  });

  it('hides the other person’s numbers with their text and keeps the own ones', () => {
    const editor = alongsideBob();
    show(editor, { [ALICE]: 0, [BOB]: 1 });
    editor.binding.setOwnTextOnly(true);
    expect(numbers(editor)).toEqual(['1']);
  });
});

describe('one line node per line (markdown-formatting D2)', () => {
  /** The editor's lines, after checking that none holds a `\n` (invariant 13). */
  function lines(editor: ReturnType<typeof setup>): string[] {
    const out: string[] = [];
    editor.view.state.doc.forEach((line) => {
      expect(line.type.name).toBe('line');
      expect(line.textContent).not.toContain('\n');
      out.push(line.textContent);
    });
    return out;
  }
  const deletedLength = (update: Uint8Array) =>
    [...Y.decodeUpdate(update).ds.clients.values()].flat().reduce((n, d) => n + d.len, 0);

  it("[adr:markdown-formatting#13] Enter inside the other person's sentence inserts one \\n the server accepts and splits the line", () => {
    const editor = alongsideBob(); // 今天很累，抱抱！
    editor.select(6);
    editor.press('Enter');
    editor.commit(); // acceptBatch accepts it

    const update = editor.operations.at(-1)!.update;
    expect(insertedStrings(update)).toEqual(['\n']);
    expect(deletedLength(update)).toBe(0);
    expect(lines(editor)).toEqual(['今天很累，抱', '抱！']);
    expect(editor.serverText()).toBe('今天很累，抱\n抱！');
    expect(editor.caret()).toEqual([7, 7]);
  });

  it('[adr:markdown-formatting#13] Backspace at a line start joins two own lines by deleting one \\n', () => {
    const editor = setup();
    editor.type('第一行');
    editor.press('Enter');
    editor.type('第二行');
    editor.commit();
    editor.select(4);
    editor.press('Backspace');
    editor.commit();

    const update = editor.operations.at(-1)!.update;
    expect(insertedStrings(update)).toEqual([]);
    expect(deletedLength(update)).toBe(1);
    expect(lines(editor)).toEqual(['第一行第二行']);
    expect(editor.caret()).toEqual([3, 3]);
  });

  it("[adr:markdown-formatting#13] Backspace at a line start never deletes the other person's \\n", () => {
    const editor = setup();
    editor.type('我');
    editor.commit();
    editor.bob((text) => text.insert(1, '\n'));
    editor.select(2);
    editor.press('Backspace');

    expect(lines(editor)).toEqual(['我', '']);
    expect(editor.caret()).toEqual([1, 1]);
    expect(editor.operations).toHaveLength(1);
  });

  it('[adr:markdown-formatting#13] remote inserts and deletes of \\n split and join lines, keeping the caret on its text', () => {
    const editor = setup();
    editor.type('今天很累');
    editor.commit();
    editor.select(4);
    editor.bob((text) => text.insert(2, '\n\n抱'));
    expect(lines(editor)).toEqual(['今天', '', '抱很累']);
    expect(editor.caret()).toEqual([7, 7]);
    editor.bob((text) => text.delete(2, 2));
    expect(lines(editor)).toEqual(['今天抱很累']);
    expect(editor.caret()).toEqual([5, 5]);
  });

  it('[adr:markdown-formatting#13] pastes several lines as one operation of splits', () => {
    const editor = setup();
    editor.type('前后');
    editor.select(1);
    editor.paste('一\r\n二\n\n三');
    editor.commit();

    expect(lines(editor)).toEqual(['前一', '二', '', '三后']);
    expect(editor.serverText()).toBe('前一\n二\n\n三后');
    expect(insertedStrings(editor.operations.at(-1)!.update)).toEqual(['一\n二\n\n三']);
    expect(editor.caret()).toEqual([7, 7]);
  });

  it('[adr:markdown-formatting#13] undo and redo cross lines', () => {
    const editor = setup();
    editor.type('一');
    editor.press('Enter');
    editor.type('二');
    editor.press('z', { ctrlKey: true });
    expect(lines(editor)).toEqual(['']);
    editor.press('y', { ctrlKey: true });
    expect(lines(editor)).toEqual(['一', '二']);
    editor.select(1);
    editor.paste('\n\n');
    editor.press('z', { ctrlKey: true });
    expect(lines(editor)).toEqual(['一', '二']);
    editor.commit();
    expect(editor.serverText()).toBe('一\n二');
  });

  it('[adr:markdown-formatting#13] a line break arriving during a composition splits the line once it ends', () => {
    const editor = setup();
    editor.type('今天很累');
    editor.commit();
    editor.select(4);
    const { view } = editor;
    view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    view.dispatch(view.state.tr.insertText('z'));
    editor.bob((text) => text.insert(2, '\n'));
    expect(lines(editor)).toEqual(['今天很累z']);
    view.dispatch(view.state.tr.insertText('在', 5, 6));
    view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    view.dispatch(view.state.tr.setMeta('composition', 1).insertText('在', 5, 6));
    editor.commit();

    expect(lines(editor)).toEqual(['今天', '很累在']);
    expect(editor.serverText()).toBe('今天\n很累在');
    expect(editor.caret()).toEqual([6, 6]);
  });

  it('[adr:markdown-formatting#13] input read back from the page with a \\n in a line becomes a split', () => {
    const editor = setup();
    editor.type('前后');
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('\n', 2, 2));
    editor.commit();

    expect(lines(editor)).toEqual(['前', '后']);
    expect(editor.serverText()).toBe('前\n后');
  });

  it('[adr:markdown-formatting#13] keeps the lines equal to Y.Text through random local and remote edits', () => {
    // A small seeded generator, so a failure replays the same sequence.
    let seed = 20261206;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    const below = (n: number) => Math.floor(random() * (n + 1));
    const snippet = () => pick(['一', '二三', '\n', 'a\nb', '\n\n', '好\n', '🙂', '- '] as const);

    const editor = setup();
    let most = 0;
    // A place between two characters, never inside an emoji's surrogate pair, which no
    // caret or selection of a browser reaches.
    const whole = (text: string, i: number) => (/[\udc00-\udfff]/.test(text[i] ?? '') ? i - 1 : i);
    const at = (n: number) => whole(editor.text(), below(n));
    for (let step = 0; step < 400; step++) {
      const length = editor.text().length;
      switch (
        pick([
          'type',
          'enter',
          'backspace',
          'delete',
          'paste',
          'undo',
          'redo',
          'bob',
          'bobDelete',
        ] as const)
      ) {
        case 'type':
          editor.select(at(length));
          editor.type(pick(['你', 'x', '。']));
          break;
        case 'enter':
          editor.select(at(length));
          editor.press('Enter', { shiftKey: random() < 0.3 });
          break;
        case 'backspace':
        case 'delete':
          editor.select(at(length));
          editor.press(random() < 0.5 ? 'Backspace' : 'Delete');
          editor.release('Backspace');
          editor.release('Delete');
          break;
        case 'paste': {
          const from = at(length);
          editor.select(from, whole(editor.text(), from + below(Math.min(2, length - from))));
          editor.paste(snippet());
          break;
        }
        case 'undo':
          editor.press('z', { ctrlKey: true });
          break;
        case 'redo':
          editor.press('y', { ctrlKey: true });
          break;
        case 'bob':
          editor.commit();
          editor.bob((text) => text.insert(whole(text.toString(), below(text.length)), snippet()));
          break;
        case 'bobDelete': {
          editor.commit();
          let offset = 0;
          const own = authorRuns(editor.server, editor.bindings).flatMap((run) => {
            const start = offset;
            offset += run.text.length;
            return run.author === BOB ? [{ start, end: offset }] : [];
          });
          if (!own.length) break;
          const run = pick(own);
          const text = editor.serverText();
          const from = whole(text, run.start + below(run.end - run.start - 1));
          const to = whole(text, from + 1 + below(run.end - from - 1));
          if (to > from) editor.bob((body) => body.delete(from, to - from));
          break;
        }
      }
      editor.commit();
      expect(lines(editor).join('\n'), `step ${step}`).toBe(editor.serverText());
      most = Math.max(most, lines(editor).length);
    }
    // The run really went through many lines and operations.
    expect(most).toBeGreaterThan(10);
    expect(editor.operations.length).toBeGreaterThan(150);
  });
});

describe('Markdown markers (markdown-formatting D1, D9)', () => {
  const marked = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.querySelectorAll('.day-text-unread')].map((el) => el.textContent);

  /** Alice wrote 很想你; Bob put `***` on both sides of it. */
  function boldenedByBob() {
    const editor = setup();
    editor.type('很想你');
    editor.commit();
    editor.bob((text) =>
      text.doc!.transact(() => {
        text.insert(3, '***');
        text.insert(0, '***');
      }),
    );
    return editor;
  }

  it('[adr:markdown-formatting#7] never marks an effective marker unread or hands it to the read tracker', () => {
    const editor = boldenedByBob();
    expect(editor.text()).toBe('***很想你***');
    editor.binding.showUnread([]);
    expect(marked(editor)).toEqual([]);
    expect(editor.binding.othersCharacters(0, Infinity)).toEqual([]);

    // Words Bob writes are unread; a marker that is not effective is a character too.
    editor.bob((text) => text.insert(9, '抱抱 *'));
    expect(marked(editor)).toEqual(['抱抱 *']);
    expect(editor.binding.othersCharacters(0, Infinity)).toEqual([
      expect.objectContaining({ index: 9, length: 4 }),
    ]);
  });

  it('[adr:markdown-formatting#7] numbers rounds as if effective markers were spaces', () => {
    const editor = boldenedByBob();
    editor.select(9);
    editor.type('。晚上写的。');
    editor.commit();
    // Alice's first words, Bob's markers and Alice's later words, each a round of its own.
    const ranges = authorRuns(editor.server, editor.bindings).map((run) => ({
      client: run.client,
      clock: run.clock,
      length: run.text.length,
      key: run.author === BOB ? 1 : run.text.startsWith('很') ? 0 : 2,
    }));
    editor.binding.showRounds({ ranges: () => ranges, pending: () => null });
    expect(
      [...editor.view.dom.querySelectorAll('.round-mark')].map((el) => el.firstChild?.textContent),
    ).toEqual(['1', '2']);
  });

  it('[adr:markdown-formatting#2] copies the selection as Markdown with hard breaks and pastes it back unchanged', () => {
    const editor = setup();
    editor.paste('**一段**\n同一段\n\n下一段');
    editor.select(0, editor.text().length);
    const data = new Map<string, string>();
    const event = new Event('copy', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { clearData: () => data.clear(), setData: (t: string, v: string) => data.set(t, v) },
    });
    editor.view.dom.dispatchEvent(event);
    const copied = data.get('text/plain')!;
    expect(copied).toBe('**一段**  \n同一段\n\n下一段');

    editor.select(editor.text().length);
    editor.paste(`\n${copied}`);
    expect(editor.text()).toBe('**一段**\n同一段\n\n下一段\n**一段**\n同一段\n\n下一段');
    // A pasted line-end backslash is a hard break too; an escaped one is a character.
    editor.paste('\n甲\\\n乙\\\\\n丙');
    expect(editor.text().split('\n').slice(-3)).toEqual(['甲', '乙\\\\', '丙']);
  });
});

describe('Markdown formats in the editor (markdown-formatting D2, D5 第二档)', () => {
  const lines = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.children].map((line) => ({
      text: line.textContent,
      className: line.className,
      lead: (line as HTMLElement).style.getPropertyValue('--md-lead'),
    }));
  const texts = (editor: ReturnType<typeof setup>, selector: string) =>
    [...editor.view.dom.querySelectorAll(selector)].map((el) => el.textContent);

  it('[adr:markdown-formatting#6] styles each line by its block format and keeps every character', () => {
    const editor = setup();
    editor.paste('**粗**的\n# 标题\n> 引用\n  - 嵌套\n1. 一\n   续');
    expect(editor.text()).toBe('**粗**的\n# 标题\n> 引用\n  - 嵌套\n1. 一\n   续');
    // A selection over every line shows the inline markers it touches; the leading ones
    // stay hidden, the line's style drawing them (block-markers-always-hidden D1).
    editor.view.dom.dispatchEvent(new FocusEvent('focus'));
    editor.select(0, editor.text().length);
    expect(lines(editor)).toEqual([
      { text: '**粗**的', className: 'editor-line', lead: '' },
      { text: '# 标题', className: 'editor-line md-line md-heading md-h1', lead: '0' },
      { text: '> 引用', className: 'editor-line md-line md-quote md-quoted', lead: '0' },
      { text: '  - 嵌套', className: 'editor-line md-line md-bullet md-item', lead: '0' },
      { text: '1. 一', className: 'editor-line md-line md-ordered md-item', lead: '0' },
      { text: '   续', className: 'editor-line md-line md-ordered md-continued', lead: '0' },
    ]);
    // Every effective marker stays in the text, the inline ones shown lighter.
    expect(texts(editor, '.md-mark')).toEqual(['**', '**']);
    expect(texts(editor, '.md-hidden')).toEqual(['# ', '> ', '  - ', '1. ', '   ']);
    expect(texts(editor, '.md-lead')).toEqual([]);
    expect(texts(editor, '.md-strong').join('')).toBe('**粗**');
    expect(texts(editor, '.md-quote-text').join('')).toBe('> 引用');
  });

  it('[adr:markdown-formatting#8] keeps the drawn formats while an IME composes, then draws them again', async () => {
    const editor = setup();
    editor.type('**粗');
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('*'));
    view.dispatch(view.state.tr.insertText('**', 4, 5));
    expect(editor.text()).toBe('**粗**');
    expect(texts(editor, '.md-strong')).toEqual([]);
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve));
    editor.commit();

    expect(editor.serverText()).toBe('**粗**');
    expect(texts(editor, '.md-strong').join('')).toBe('**粗**');
  });
});

describe('Markdown formats while writing (markdown-formatting D5, D6, D7)', () => {
  it('[adr:markdown-formatting#11] puts an emoji in place of its query as the user’s own text, never over the other person’s', () => {
    const editor = alongsideBob();
    editor.select(8);
    expect(editor.binding.insert('🤗', 5)).toBe(true);
    expect(editor.text()).toBe('今天很累，抱抱！');
    expect(editor.refusals.length).toBeGreaterThan(0);
    editor.select(5);
    editor.binding.insert('😴', 3);
    expect(editor.text()).toBe('今天很😴抱抱！');
    editor.commit();
    expect(editor.authors()).toEqual([
      [ALICE, '今天很'],
      [ALICE, '😴'],
      [BOB, '抱抱！'],
    ]);
  });

  const texts = (editor: ReturnType<typeof setup>, selector: string) =>
    [...editor.view.dom.querySelectorAll(selector)].map((el) => el.textContent);
  const focus = (editor: ReturnType<typeof setup>, on = true) =>
    editor.view.dom.dispatchEvent(new FocusEvent(on ? 'focus' : 'blur'));

  const drawn = (editor: ReturnType<typeof setup>) =>
    [...editor.view.dom.children].map((line) =>
      ['data-md-marker', 'data-md-task', 'data-md-rule']
        .filter((name) => line.hasAttribute(name))
        .map((name) => `${name.slice(8)}=${line.getAttribute(name)}`)
        .join(' '),
    );

  it('[adr:markdown-formatting#5] [adr:block-markers-always-hidden#1] shows the inline markers the caret touches; leading markers stay hidden', () => {
    const editor = setup();
    editor.paste('今天**很想你**呀\n- 一项');
    focus(editor);
    editor.select(0);
    expect(texts(editor, '.md-hidden')).toEqual(['**', '**', '- ']);
    expect(drawn(editor)).toEqual(['', 'marker=•']);
    // Touching the bold's end shows its markers; the list line stays as read.
    editor.select(2);
    expect(texts(editor, '.md-mark')).toEqual(['**', '**']);
    expect(texts(editor, '.md-hidden')).toEqual(['- ']);
    // On the list line too its marker stays hidden and the bullet drawn.
    editor.select(14);
    expect(texts(editor, '.md-hidden')).toEqual(['**', '**', '- ']);
    expect(texts(editor, '.md-lead')).toEqual([]);
    expect(drawn(editor)).toEqual(['', 'marker=•']);
    // Without the focus every marker hides; the text never changes.
    focus(editor, false);
    expect(texts(editor, '.md-hidden')).toEqual(['**', '**', '- ']);
    expect(editor.text()).toBe('今天**很想你**呀\n- 一项');
  });

  it('[adr:block-markers-always-hidden#1] [adr:block-markers-always-hidden#6] shows an empty block’s markers only while the caret is on it', () => {
    const editor = setup();
    editor.paste('- [ ] 买花\n- [ ] \n# \n---\n下');
    focus(editor);
    editor.select(editor.text().length);
    expect(texts(editor, '.md-lead')).toEqual([]);
    expect(drawn(editor)).toEqual(['task=', 'task=', '', 'rule=', '']);
    expect(editor.view.dom.querySelectorAll('[data-md-empty]')).toHaveLength(3);
    // The empty task under the caret: its markers hang in the indent; nothing is drawn.
    editor.select(15);
    expect(texts(editor, '.md-lead')).toEqual(['- [ ] ']);
    expect(drawn(editor)).toEqual(['task=', '', '', 'rule=', '']);
    editor.select(18);
    expect(texts(editor, '.md-lead')).toEqual(['# ']);
    editor.select(22);
    expect(texts(editor, '.md-lead')).toEqual(['---']);
  });

  it('[adr:block-markers-always-hidden#2] puts no node of a block format in a line', () => {
    const editor = setup();
    editor.paste('- [x] 买花\n  - 二\n1. 一\n> 引\n---');
    focus(editor);
    editor.select(0);
    expect(editor.view.dom.querySelectorAll('[contenteditable="false"], input')).toHaveLength(0);
    expect(drawn(editor)).toEqual(['task=checked', 'marker=◦', 'marker=1.', '', 'rule=']);
  });

  it('[adr:block-markers-always-hidden#3] keeps the caret off hidden leading markers', () => {
    const editor = setup();
    editor.paste('上\n  - [ ] 买花\n# 标题');
    focus(editor);
    // Anywhere from the line's start to its text: onto the text.
    editor.select(2);
    expect(editor.caret()).toEqual([10, 10]);
    editor.select(5);
    expect(editor.caret()).toEqual([10, 10]);
    // Leftwards from the text's start: on to the end of the line above.
    editor.select(9);
    expect(editor.caret()).toEqual([1, 1]);
    // A range's ends too, so typing over it keeps the markers.
    editor.select(14, 16);
    expect(editor.caret()).toEqual([15, 16]);
    editor.select(11, 14);
    expect(editor.caret()).toEqual([11, 15]);
  });

  it("[adr:markdown-formatting#10] [adr:block-markers-always-hidden#4] a press on the box checks the own task, keeps the caret and refuses the other person's", () => {
    const editor = setup();
    editor.paste('- [ ] 买花\n');
    editor.commit();
    const press = (line: number) =>
      editor.view.dom.children[line]!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: -1 }),
      );
    editor.select(8);
    press(0);
    editor.commit();
    expect(editor.serverText()).toBe('- [x] 买花\n');
    expect(drawn(editor)[0]).toBe('task=checked');
    expect(editor.caret()).toEqual([8, 8]);

    editor.bob((text) => text.insert(text.length, '- [ ] 看海'));
    const sent = editor.operations.length;
    press(1);
    expect(editor.refusals).toEqual(['FOREIGN_TASK']);
    expect(editor.operations).toHaveLength(sent);
    expect(editor.text()).toBe('- [x] 买花\n- [ ] 看海');
  });

  it("[adr:markdown-formatting#4] adds own markers around the other person's words, never deletes theirs", () => {
    const editor = alongsideBob();
    editor.select(5, 8);
    expect(editor.binding.format({ inline: 'strong' })).toBe(true);
    editor.commit();
    expect(editor.serverText()).toBe('今天很累，**抱抱！**');
    expect(editor.authors()).toEqual([
      [ALICE, '今天很累，'],
      [ALICE, '**'],
      [BOB, '抱抱！'],
      [ALICE, '**'],
    ]);

    editor.bob((text) =>
      text.doc!.transact(() => {
        text.insert(text.length, '~~');
        text.insert(0, '~~');
      }),
    );
    editor.select(4);
    const sent = editor.operations.length;
    expect(editor.binding.format({ inline: 'strikethrough' })).toBe(true);
    expect(editor.refusals).toEqual(['FOREIGN_FORMAT']);
    expect(editor.operations).toHaveLength(sent);
  });

  it('[adr:markdown-formatting#8] keeps which markers show while an IME composes', () => {
    const editor = setup();
    editor.paste('**很想你**');
    focus(editor);
    editor.select(7);
    expect(texts(editor, '.md-mark')).toEqual(['**', '**']);
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const { view } = editor;
    view.dispatch(view.state.tr.insertText('h'));
    view.dispatch(view.state.tr.insertText('呀', 8, 9));
    // The caret no longer touches the bold, yet nothing hides mid-composition.
    expect(texts(editor, '.md-mark')).toEqual(['**', '**']);
  });

  it('continues a list on Enter, ends it on an empty item and unmarks on Backspace', () => {
    const editor = setup();
    editor.paste('- 一');
    editor.press('Enter');
    expect(editor.text()).toBe('- 一\n- ');
    editor.press('Enter');
    expect(editor.text()).toBe('- 一\n');
    editor.type('- 二');
    editor.select(6);
    editor.press('Backspace');
    expect(editor.text()).toBe('- 一\n二');
    editor.commit();
    expect(editor.serverText()).toBe('- 一\n二');
  });
});
