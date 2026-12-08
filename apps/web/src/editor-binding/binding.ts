import {
  BODY,
  authorRuns,
  createDiaryDoc,
  inRoundFocus,
  keyRuns,
  nearestRound,
  numberRounds,
  roundFocus,
  tucksRoundNumber,
  type ClientBindings,
  type KeyedRange,
  type RoundFocus,
} from '@between-pages/collab';
import { blankMarkers, markup, portable, type Markup, type Range } from '@between-pages/markup';
import { keymap } from 'prosemirror-keymap';
import type { Node } from 'prosemirror-model';
import {
  EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Selection,
  type Transaction,
} from 'prosemirror-state';
import { Mapping, ReplaceStep, Transform, type Step } from 'prosemirror-transform';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import * as Y from 'yjs';
import { hasControlCharacter, pasteFits, plainText } from './input.ts';
import { changesOf, intentOf, type Change, type EditIntent } from './intent.ts';
import { createMarginBars } from './margin-bars.ts';
import {
  continueList,
  indentItems,
  setBlock,
  toggleInline,
  toggleLink,
  toggleTask,
  unmarkLine,
  type BlockFormat,
  type CommandContext,
  type CommandResult,
  type InlineFormat,
} from './commands.ts';
import { formatsPlugin, measureLead } from './formats.ts';
import { erase, ownsRange, spansOf, type Span } from './protection.ts';
import {
  docOf,
  indexOf,
  lengthOf,
  positions,
  posOf,
  replaceText,
  textOf,
  textOfDoc,
} from './schema.ts';
import { createWriteSessions } from './write-session.ts';

/** One change in the editor: one Yjs transaction and what it meant (kernel ADR D13, D7). */
export type EditorOperation = {
  operationId: string;
  /** The transaction exactly as the `update` event emitted it, the form `acceptBatch` takes. */
  update: Uint8Array;
  /** Start of the write session the operation belongs to; for display only (D13, D15). */
  writtenAt: Date;
  /** Its contiguous changes in document order; one, except for some undo steps. */
  intent: EditIntent[];
};

/** Input the editor refused. The text is unchanged and the user should be told why. */
export type Refusal =
  /** It would delete or change the other person's characters (invariant 3). */
  | 'FOREIGN_TEXT'
  /** The paste would not fit one message; the clipboard is untouched (D13). */
  | 'PASTE_TOO_LARGE'
  /** Text the server rejects, which would stop the send queue. */
  | 'CONTROL_CHARACTER'
  /** Taking a format away would delete the other person's marker (markdown-formatting D6). */
  | 'FOREIGN_FORMAT'
  /** The task is the other person's: only its writer checks it (markdown-formatting D7). */
  | 'FOREIGN_TASK';

/** A toolbar button's or shortcut's format command (markdown-formatting D6). */
export type FormatAction =
  { inline: InlineFormat } | { block: BlockFormat } | { link: true } | { task: true };

export type EditorBindingOptions = {
  /** The session user; characters bound to anyone else are the other person's. */
  userId: string;
  /**
   * The class that colors one author's text (EDIT-13): by the author's slot in the space,
   * so a person has one color on every device. Null leaves the text uncolored.
   */
  authorClass?: (author: string) => string | null;
  /** The user's caret moved in this editor (kernel D8); null when it left. Not for remote changes. */
  onCaret?: (caret: Caret | null) => void;
  /** Called synchronously for every operation, in order; nothing else records it. */
  onOperation: (operation: EditorOperation) => void;
  onRefuse: (refusal: Refusal) => void;
  /** How many rounds the text shows changed (0 for none), as numbers are drawn (D5). */
  onRoundCount?: (count: number) => void;
};

export type EditorBinding = {
  /** For mounting and focus; every transaction dispatched to it passes the same checks. */
  view: EditorView;
  /**
   * Applies an update this instance did not make (committed deltas, or the journal's
   * pending operations of an earlier instance) with the bindings naming its authors. It is
   * shown at once, or after an active composition ends; personal undo never includes it.
   * Throws when the update carries text whose clientID has no author.
   */
  applyUpdate(update: Uint8Array, bindings: ClientBindings): void;
  /** Read-only stops every edit path, undo included; applied updates are still shown. */
  setEditable(editable: boolean): void;
  /**
   * "只看我的文字" (EDIT-14): hides the other person's text and stops every edit path while
   * on; nothing in the document changes. Off restores the editability it had.
   */
  setOwnTextOnly(on: boolean): void;
  /**
   * Shows another person's caret, or removes it with null (kernel D8). A position on text
   * this editor has not received yet waits, and appears once that text arrives (K14).
   */
  showCaret(
    user: string,
    caret: Caret | null,
    label: { name: string; className: string | null },
  ): void;
  /** The text the editor shows, lines joined by `\n`; during a composition, with its candidate. */
  text(): string;
  /** The document position of a text index (markdown-formatting D2: line `k` adds `k + 1`). */
  positionOf(index: number): number;
  /** The text index of a document position; between two lines, the end of the first. */
  indexAt(pos: number): number;
  /** The character at a text index, by identity, with its author; null past the end. */
  characterAt(index: number): { client: number; clock: number; author: string } | null;
  /**
   * The characters between text indexes `from` and `to` that someone other than the user
   * wrote, as runs of one clientID with consecutive clocks: what a reader saw there, by
   * character identity (kernel D15).
   */
  othersCharacters(from: number, to: number): CharacterRun[];
  /**
   * The character at a text index as a position that follows it through everyone's edits,
   * an encoded `Y.RelativePosition` like a caret's (unread-and-day-page D5).
   */
  anchorAt(index: number): Uint8Array;
  /** Where an anchor's character is now, as a text index; next to where it was once deleted. */
  indexOfAnchor(anchor: Uint8Array): number | null;
  /** The first text index at or after `index` holding a character the user wrote; null if none. */
  ownCharacterFrom(index: number): number | null;
  /**
   * Highlights text indexes `[from, to)` (unread-and-day-page D4) for `FLASH_MS`, as
   * relative positions, so the passage keeps its highlight while text around it changes or
   * its unread mark is redrawn; changes no text.
   */
  flash(from: number, to: number): void;
  /**
   * Marks the other person's characters by identity, so the marks follow the text through
   * edits: those in `light` light (`day-text-kept`: read during this visit, or arrived live
   * in view; read-marks-until-leaving D1, D5), the others outside `read`, the reader's
   * coverage, as unread (`day-text-unread`, unread-and-day-page D2). With `read` null
   * (coverage unknown) nothing is marked; nor while "只看我的文字" hides that text.
   * Changes no text.
   */
  showUnread(read: readonly ClockRange[] | null, light?: readonly ClockRange[]): void;
  /**
   * Writing-round numbers (text-round-numbers D3–D6): a small grey number above the end of
   * each passage, numbered by `numberRounds` over the whole text from `keys`, read again on
   * every change (call again to redraw when only the keys changed), also while "只看我的文字"
   * hides the other person's (their numbers hidden with it). Each is drawn hidden and shows
   * only while its round is looked at (D5), first of these: the round `dragRound` gave, the
   * one `holdRound` gave (rest-then-wheel-rounds D1), a selection inside this editor, the
   * character `hoverRound` gave, the click (`highlightRound`).
   * Only the rounds looked at show: tinted `round-current`, their numbers shown
   * (`round-mark-shown`), fading in and out. A number that changes fades over
   * (`ROUND_FADE_MS`); redraws during an IME composition do not move. Null shows none.
   * Widgets only: no text, undo or copy.
   */
  showRounds(keys: RoundKeys | null): void;
  /** The displayed round of a character, or null (a small edit, unknown, or one round). */
  roundOf(client: number, clock: number): number | null;
  /**
   * The round a drag from a character starts at (D5): its own, else the nearest numbered
   * character's before it, else after it; null without numbers.
   */
  roundNear(client: number, clock: number): number | null;
  /** How many rounds the text shows, 0 when it shows none. */
  roundCount(): number;
  /**
   * Looks at the round of a tapped character until cleared with null (D5): typing or
   * deleting here, Escape and a press outside the editor clear it too. Changes no text and
   * moves neither caret nor focus.
   */
  highlightRound(character: { client: number; clock: number } | null): void;
  /**
   * Looks at the round the wheel holds after the mouse rested (rest-then-wheel-rounds D1),
   * before a selection and the hover, or stops with null.
   */
  holdRound(round: number | null): void;
  /** Looks at a dragged round before anything else, or stops with null (D5 横拖). */
  dragRound(round: number | null): void;
  /**
   * Looks at the round of the character under the mouse, or stops with null (D5). Typing or
   * deleting here and Escape stop it until it is given again. Redraws only when the round
   * looked at changes.
   */
  hoverRound(character: { client: number; clock: number } | null): void;
  /**
   * Runs a format command on the selection (markdown-formatting D6): adds the format with
   * the user's own markers, or takes it away; false when there is nothing it can do here.
   */
  format(action: FormatAction): boolean;
  destroy(): void;
};

/**
 * The server's round keys by character, and the key for this person's text the server has
 * not keyed yet: the last commit's, while recent (text-round-numbers D4), else null.
 */
export type RoundKeys = { ranges: () => readonly KeyedRange[]; pending: () => number | null };

/** How long a round number takes to fade in or out (text-round-numbers D6). */
export const ROUND_FADE_MS = 180;

/** A caret and selection as encoded `Y.RelativePosition`s, stable while text around them changes. */
export type Caret = { anchor: Uint8Array; head: Uint8Array };

/**
 * `length` characters of one clientID from `clock` on, in UTF-16 units as Yjs counts,
 * starting at text index `index`.
 */
export type CharacterRun = { client: number; clock: number; length: number; index: number };

/** Characters of one clientID by clock, `[from, to)`: a read range as the server keeps it. */
export type ClockRange = { clientId: number; from: number; to: number };

/**
 * How long a jumped-to passage stays highlighted: the `unread-flash` animation in
 * `styles.css` (two pulses, then a fade to its mark) takes as long.
 */
export const FLASH_MS = 3_000;

/** Keys that edit text without a character of their own. */
const EDIT_KEYS = new Set(['Backspace', 'Delete', 'Enter']);

// Transaction origins: edits translated from editor steps, and updates applied from outside.
// Undo and redo run with the UndoManager as origin.
const LOCAL = Symbol('editor edit');
const APPLIED = Symbol('applied update');
// Marks a ProseMirror transaction that follows `Y.Text` instead of proposing an edit.
const MIRROR = 'editor-binding/mirror';

type Edit = { from: number; to: number; inserted: string };
/** An IME composition in progress: the editor shows it, `Y.Text` does not have it yet. */
type Composition = { start: Node; steps: Step[]; deferred: Transform };

/**
 * Binds a new ProseMirror view in `place` to a new `Y.Text('body')`. One binding per diary
 * generation: a new generation needs a new document with a new clientID and an undo
 * history that starts empty (D3, D4, D8), so the caller destroys this one and creates
 * another. Before the first `applyUpdate` the text is empty.
 */
export function createEditorBinding(
  place: HTMLElement,
  { userId, authorClass, onCaret, onOperation, onRefuse, onRoundCount }: EditorBindingOptions,
): EditorBinding {
  const doc = createDiaryDoc();
  const text = doc.getText(BODY);
  const bound = new Map<number, string>();
  // clientIDs this instance wrote with: Yjs switches to a new one when it meets a collision.
  const own = new Set<number>();
  // Personal undo: only edits this instance made, never applied updates (D8).
  const undoManager = new Y.UndoManager(text, { trackedOrigins: new Set([LOCAL]) });
  const writtenAt = createWriteSessions(text);
  let composition: Composition | undefined;
  let changes: Change[] = [];
  let intent: EditIntent[] = [];
  let lastKind: EditIntent['kind'] | undefined;
  let heldAfterJump = false;
  let compositionTimer: ReturnType<typeof setTimeout> | undefined;
  /** A passage highlighted after a jump, as relative positions so it follows edits. */
  let flashed: { from: Y.RelativePosition; to: Y.RelativePosition } | null = null;
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  /** What `showUnread` was given, by clientID; null draws no marks. */
  let marked: { light: ByClient; seen: ByClient } | null = null;
  /** Round keys from `showRounds`; null draws no numbers. */
  let roundKeys: RoundKeys | null = null;
  /** The character tapped, whose round is looked at (D5). */
  let highlighted: { client: number; clock: number } | null = null;
  /** The round the wheel holds after the mouse rested (rest-then-wheel-rounds D1). */
  let held: number | null = null;
  /** The round a finger drags to (D5). */
  let dragged: number | null = null;
  /** The character under the mouse, whose round is looked at (D5). */
  let hovered: { client: number; clock: number } | null = null;
  /**
   * The text indices `[from, to)` selected, if any: from ProseMirror's state while this
   * editor has focus and owns the selection, else from the page's selection (a read-only
   * editor, or one the selection only reaches into).
   */
  let selected: { from: number; to: number } | null = null;
  let stateSelected: { from: number; to: number } | null = null;
  /** The rounds looked at as last drawn; their numbers show. */
  let focus: RoundFocus | null = null;
  /** Each character's displayed round as last drawn, as pieces in text order. */
  let numbered: {
    client: number;
    clock: number;
    length: number;
    text: string;
    round: number | null;
  }[] = [];
  /** How many rounds were last drawn. */
  let roundCount = 0;
  /** Numbers last drawn, by passage (its first character); null before the first. */
  let shownNumbers: Map<string, ShownNumber> | null = null;
  /** Numbers that appeared or changed, until their fade ends: what each was before. */
  const fading = new Map<string, { from: number | null; until: number }>();
  /** Numbers that went, drawn fading out at their last character until their time ends. */
  let leaving: (ShownNumber & { until: number })[] = [];
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Where an IME composition started: no number is drawn there until it ends, since a
   * widget beside the composing text makes Chromium keep the pinyin as text (D6, EDIT-11).
   */
  let composingAt: number | null = null;

  text.observe((event, transaction) => {
    const origin = transaction.origin;
    if (origin === LOCAL || origin === undoManager) {
      highlighted = null;
      held = null;
      hovered = null;
      const before = read(mirror());
      changes = changesOf(event.delta, before);
      intent = changes.map((change) => intentOf(change, before));
    }
    if (origin !== LOCAL) reflect(event.delta);
  });
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== LOCAL && origin !== undoManager) return;
    const operationId = crypto.randomUUID();
    onOperation({ operationId, update, writtenAt: writtenAt(changes, origin === LOCAL), intent });
  });

  let editable = true;
  let ownOnly = false;
  const writable = () => editable && !ownOnly;

  /** Author colors and the own-text-only filter, from `Y.Text` while it matches the view. */
  const remote = new Map<string, { caret: Caret; name: string; className: string | null }>();

  /** Where a remote caret is now, or null while its text has not arrived. */
  function placeOf(
    { anchor, head }: Caret,
    pos: (index: number) => number,
  ): { from: number; to: number; head: number } | null {
    const at = (bytes: Uint8Array) =>
      Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes), doc)?.index;
    const a = at(anchor);
    const h = at(head);
    if (a === undefined || h === undefined) return null;
    return { from: pos(Math.min(a, h)), to: pos(Math.max(a, h)), head: pos(h) };
  }

  /** The formats of the text now, parsed again only near what changed (markdown-formatting D4). */
  let formats: { text: string; result: Markup } | undefined;
  function formatsOf(text: string): Markup {
    if (formats?.text !== text) formats = { text, result: markup(text, formats?.result) };
    return formats.result;
  }

  function decorationsOf(pmDoc: Node, selection?: Selection): DecorationSet {
    stateSelected =
      selection && !selection.empty
        ? { from: indexOf(pmDoc, selection.from), to: indexOf(pmDoc, selection.to) }
        : null;
    if (
      composition ||
      (!authorClass && !ownOnly && !remote.size && !flashed && !marked && !roundKeys)
    )
      return DecorationSet.empty;
    const marks: Decoration[] = [];
    const pos = positions(pmDoc);
    if (flashed) {
      const at = (position: Y.RelativePosition) =>
        Y.createAbsolutePositionFromRelativePosition(position, doc)?.index;
      const from = at(flashed.from);
      const to = at(flashed.to);
      if (from !== undefined && to !== undefined && to > from)
        marks.push(Decoration.inline(pos(from), pos(to), { class: 'unread-flash' }));
    }
    for (const [user, { caret, name, className }] of remote) {
      const place = placeOf(caret, pos);
      if (!place || (ownOnly && user !== userId)) continue;
      const tint = ['remote-selection', className].filter(Boolean).join(' ');
      if (place.to > place.from)
        marks.push(Decoration.inline(place.from, place.to, { class: tint }));
      marks.push(
        Decoration.widget(
          place.head,
          () => {
            const mark = document.createElement('span');
            mark.className = ['remote-caret', className].filter(Boolean).join(' ');
            mark.dataset.name = name;
            mark.setAttribute('aria-label', name);
            return mark;
          },
          { key: `caret:${user}:${place.head}`, side: -1 },
        ),
      );
    }
    const runs = authorRuns(doc, authors());
    if (roundKeys) marks.push(...roundDecorations(runs, roundKeys, pos));
    // Effective markers are never unread or kept (markdown-formatting D9).
    const markers = marked && !ownOnly ? formatsOf(textOfRuns(runs)).markers : [];
    let offset = 0;
    for (const run of runs) {
      const start = offset;
      offset += run.text.length;
      const classes = [
        authorClass?.(run.author),
        ownOnly && run.author !== userId ? 'author-hidden' : null,
      ].filter(Boolean);
      if (classes.length)
        marks.push(Decoration.inline(pos(start), pos(offset), { class: classes.join(' ') }));
      if (marked && !ownOnly && run.author !== userId) {
        const { clock, client } = run;
        const length = run.text.length;
        const from = start;
        const mark =
          (cls: string) =>
          ([start, end]: [number, number]) => {
            for (const [a, b] of outside(from + start, from + end, markers))
              marks.push(Decoration.inline(pos(a), pos(b), { class: cls }));
          };
        gapsIn(clock, length, marked.seen.get(client)).forEach(mark('day-text-unread'));
        coveredIn(clock, length, marked.light.get(client)).forEach(mark('day-text-kept'));
      }
    }
    return DecorationSet.create(pmDoc, marks);
  }
  /**
   * The round numbers and the tints of the rounds looked at (text-round-numbers D3, D5,
   * D6), and what is remembered for the next draw's fades.
   */
  function roundDecorations(
    runs: { author: string; client: number; clock: number; text: string }[],
    keys: RoundKeys,
    pos: (index: number) => number,
  ): Decoration[] {
    const pending = keys.pending();
    const pieces = keyRuns(runs, keys.ranges(), (author) => (author === userId ? pending : null));
    // Effective markers are numbered as spaces, so markers alone take no number
    // (markdown-formatting D9).
    const blank = blankMarkers(
      pieces.map((piece) => piece.text).join(''),
      formatsOf(textOfRuns(runs)).markers,
    );
    let blanked = 0;
    const rounds = numberRounds(
      pieces.map((piece) => {
        const start = blanked;
        blanked += piece.text.length;
        return { ...piece, text: blank.slice(start, blanked) };
      }),
    );
    numbered = pieces.map((piece, i) => ({
      client: piece.client,
      clock: piece.clock,
      length: piece.text.length,
      text: piece.text,
      round: rounds[i]!.round,
    }));
    countRounds();
    focus = focusNow();
    const now = performance.now();
    const shown = new Map<string, ShownNumber>();
    const out: Decoration[] = [];
    let passage: { key: string; author: string; round: number } | null = null;
    let index = 0;
    pieces.forEach((piece, i) => {
      const { round, mark } = rounds[i]!;
      const start = index;
      index += piece.text.length;
      if (round === null) return;
      const hidden = ownOnly && piece.author !== userId;
      if (passage?.author !== piece.author || passage.round !== round)
        passage = { key: `${piece.client}:${piece.clock}`, author: piece.author, round };
      if (inRoundFocus(round, focus) && !hidden)
        out.push(Decoration.inline(pos(start), pos(index), { class: 'round-current' }));
      if (mark === null) return;
      const at = { client: piece.client, clock: piece.clock + mark - 1 };
      shown.set(passage.key, { round, ...at });
      if (shownNumbers && shownNumbers.get(passage.key)?.round !== round)
        fading.set(passage.key, {
          from: shownNumbers.get(passage.key)?.round ?? null,
          until: now + ROUND_FADE_MS,
        });
      if (!hidden && pos(start + mark) !== composingAt)
        out.push(
          numberWidget(pos(start + mark), passage.key, round, {
            tucked: tucksRoundNumber(piece.text[mark - 1]),
            now,
          }),
        );
    });
    if (shownNumbers)
      for (const [key, gone] of shownNumbers)
        if (
          !shown.has(key) &&
          !leaving.some((l) => l.client === gone.client && l.clock === gone.clock)
        )
          leaving.push({ ...gone, until: now + ROUND_FADE_MS });
    leaving = leaving.filter((gone) => gone.until > now);
    const text = leaving.length ? runs.map((run) => run.text).join('') : '';
    for (const gone of leaving) {
      const at = indexOfCharacter(runs, gone.client, gone.clock);
      if (at !== null && pos(at + 1) !== composingAt)
        out.push(leavingWidget(pos(at + 1), gone.round, tucksRoundNumber(text[at])));
    }
    shownNumbers = shown;
    for (const [key, fade] of fading) if (fade.until <= now) fading.delete(key);
    if ((fading.size || leaving.length) && fadeTimer === undefined)
      fadeTimer = setTimeout(() => {
        fadeTimer = undefined;
        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(MIRROR, true));
      }, ROUND_FADE_MS + 20);
    return out;
  }

  /** One passage's number after the character at `pos - 1`; its DOM is kept while unchanged. */
  function numberWidget(
    pos: number,
    passage: string,
    round: number,
    { tucked, now }: { tucked: boolean; now: number },
  ): Decoration {
    const fade = fading.get(passage);
    const entering = fade && fade.until > now;
    return Decoration.widget(
      pos,
      () => {
        const sup = roundElement(round, tucked, inRoundFocus(round, focus));
        if (entering) {
          sup.classList.add('round-mark-enter');
          if (fade.from !== null) {
            const old = document.createElement('span');
            old.className = 'round-mark-old';
            old.setAttribute('aria-hidden', 'true');
            old.textContent = String(fade.from);
            sup.append(old);
          }
        }
        return sup;
      },
      // After the caret: text typed at a passage's end goes before its number.
      {
        key: `round:${passage}:${round}:${tucked}`,
        side: 1,
        ignoreSelection: true,
        marks: [],
      },
    );
  }

  /** A number that went, fading out where it was. */
  function leavingWidget(pos: number, round: number, tucked: boolean): Decoration {
    return Decoration.widget(
      pos,
      () => {
        const sup = roundElement(round, tucked, inRoundFocus(round, focus));
        sup.classList.add('round-mark-leave');
        sup.setAttribute('aria-hidden', 'true');
        return sup;
      },
      { key: `round-leaving:${pos}:${round}:${tucked}`, side: 1, ignoreSelection: true, marks: [] },
    );
  }

  /**
   * The rounds looked at now (D5), first of: the round dragged to, the round the wheel
   * holds, those of a selection inside this editor, the round of the character under the
   * mouse, the click's.
   */
  function focusNow(): RoundFocus | null {
    if (dragged !== null) return roundFocus([dragged]);
    if (held !== null) return roundFocus([held]);
    const range = ownsSelection() ? stateSelected : selected;
    if (range) return roundFocus(roundsIn(range));
    if (hovered) return roundFocus([roundAt(hovered.client, hovered.clock)]);
    return roundFocus([highlighted && roundAt(highlighted.client, highlighted.clock)]);
  }

  /**
   * The displayed rounds of the characters at text indices `[from, to)`, from the last draw.
   * A line break counts for none: selecting a whole line takes the next passage's leading one.
   */
  function* roundsIn({ from, to }: { from: number; to: number }): Generator<number | null> {
    let index = 0;
    for (const piece of numbered) {
      const part = piece.text.slice(Math.max(0, from - index), Math.max(0, to - index));
      if (/[^\n]/.test(part)) yield piece.round;
      index += piece.length;
    }
  }

  /** ProseMirror holds the selection: an editable editor with focus. */
  function ownsSelection(): boolean {
    return view.editable && view.hasFocus();
  }

  /** Redraws when the rounds looked at changed; numbered text only. */
  function refocus() {
    if (!roundKeys) return;
    const next = focusNow();
    if (next?.first === focus?.first && next?.last === focus?.last) return;
    view.dispatch(view.state.tr.setMeta(MIRROR, true));
  }

  /** Shows the numbers of the rounds looked at; their widgets stay, so they fade (D6). */
  function showFocusedNumbers() {
    for (const mark of view.dom.querySelectorAll<HTMLElement>('.round-mark'))
      mark.classList.toggle('round-mark-shown', inRoundFocus(Number(mark.dataset.round), focus));
  }

  /** Counts the rounds of the last draw, telling `onRoundCount` when it changed. */
  function countRounds() {
    const count = Math.max(0, ...numbered.map((piece) => piece.round ?? 0));
    if (count === roundCount) return;
    roundCount = count;
    onRoundCount?.(count);
  }

  /** The displayed round of a character, from the last draw. */
  function roundAt(client: number, clock: number): number | null {
    for (const piece of numbered)
      if (piece.client === client && piece.clock <= clock && clock < piece.clock + piece.length)
        return piece.round;
    return null;
  }

  const authorKey = new PluginKey<DecorationSet>('authorship');
  const authorship = new Plugin<DecorationSet>({
    key: authorKey,
    state: {
      init: (_config, state) => decorationsOf(state.doc, state.selection),
      // During a composition the view is ahead of `Y.Text`; the old set is mapped along.
      // During a composition the view is ahead of `Y.Text`; the old set is mapped along.
      apply: (tr, old, _before, state) =>
        composition ? old.map(tr.mapping, tr.doc) : decorationsOf(state.doc, state.selection),
    },
    props: { decorations: (state) => authorKey.getState(state) },
    view: () => ({ update: showFocusedNumbers }),
  });

  measureLead(place);
  const view: EditorView = new EditorView(place, {
    editable: writable,
    state: EditorState.create({
      doc: docOf(''),
      plugins: [
        authorship,
        formatsPlugin({
          formatsOf,
          frozen: () => composition !== undefined,
          onTask: (line) => runFormat((context) => toggleTask(context, line)),
        }),
        // Every update may move or change the unread lines.
        new Plugin({ view: (shown) => createMarginBars(shown) }),
        keymap({
          // Both split the line: there is only one kind of line break (invariant 13); Enter
          // in a list item also starts the next one (markdown-formatting D6).
          Enter: newLine,
          'Shift-Enter': () => insert('\n'),
          ...formatKeys(),
          'Mod-z': () => history('undo'),
          'Mod-Shift-z': () => history('redo'),
          'Mod-y': () => history('redo'),
        }),
      ],
    }),
    attributes: { role: 'textbox', 'aria-multiline': 'true', style: 'white-space: pre-wrap' },
    // One `\n` between lines, as `Y.Text` holds them; ProseMirror would put an empty line.
    // Copy and drag give the selection as Markdown with its hard breaks (markdown-formatting D1).
    clipboardTextSerializer: (_slice, view) => {
      const { from, to } = view.state.selection;
      return portable(
        textOfDoc(view.state.doc),
        indexOf(view.state.doc, from),
        indexOf(view.state.doc, to),
      );
    },
    // The caret is scrolled clear of the diary's info line, which sticks to the top of what
    // scrolls on a computer (markdown-formatting D12).
    scrollMargin: { top: 64, right: 5, bottom: 5, left: 5 },
    dispatchTransaction: dispatch,
    handleKeyDown: (_view, event) => {
      if (event.key === 'Escape' && (highlighted || hovered || held !== null)) {
        highlighted = null;
        held = null;
        hovered = null;
        refocus();
        return false;
      }
      // A selection reaching outside this editor (into another diary on the same page)
      // edits nothing, in either (unread-and-day-page D7).
      if (selectionLeaves() && (event.key.length === 1 || EDIT_KEYS.has(event.key))) return true;
      if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
      // Word and line deletion run natively and arrive as steps, which are checked.
      if (event.ctrlKey || event.metaKey || event.altKey || view.composing) return false;
      // A held key that jumped over the other person's text deletes nothing more until it
      // is released (EDIT-05).
      if (heldAfterJump && event.repeat) return true;
      heldAfterJump = false;
      if (event.key === 'Backspace' && !event.repeat && runFormat(unmarkLine)) return true;
      eraseAtCaret(event.key === 'Backspace' ? -1 : 1);
      return true;
    },
    handleDOMEvents: {
      // The caret left this editor: the other person stops seeing it.
      blur: () => {
        onCaret?.(null);
        return false;
      },
      keyup: (_view, event) => {
        if (event.key === 'Backspace' || event.key === 'Delete') heldAfterJump = false;
        return false;
      },
      beforeinput: (_view, event) => {
        if (selectionLeaves()) {
          event.preventDefault();
          return true;
        }
        const { inputType } = event as InputEvent;
        if (inputType === 'historyUndo' || inputType === 'historyRedo') {
          event.preventDefault();
          history(inputType === 'historyUndo' ? 'undo' : 'redo');
          return true;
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
        if (!selectionLeaves()) paste(event.clipboardData?.getData('text/plain') ?? '');
        return true;
      },
      // Cutting across two diaries would delete from both; copying stays allowed.
      cut: (_view, event) => {
        if (!selectionLeaves()) return false;
        event.preventDefault();
        return true;
      },
      // Dropping would move or copy text past the paste rules; dragging out still copies.
      drop: (_view, event) => {
        event.preventDefault();
        return true;
      },
      compositionstart: () => {
        if (!roundKeys) return false;
        // The redraw keeps the page's selection: a key that just moved the caret may not
        // have reached the editor state, which the redraw would otherwise put back.
        const dom = selectionInDom();
        composingAt = dom?.head ?? view.state.selection.head;
        const tr = view.state.tr.setMeta(MIRROR, true);
        if (dom) tr.setSelection(TextSelection.create(tr.doc, dom.anchor, dom.head));
        view.dispatch(tr);
        return false;
      },
      compositionend: () => {
        // ProseMirror reads the last composed DOM change in a microtask after this event, as
        // a transaction marked with the composition; when there is none left to read, the
        // composition is complete once that microtask has run.
        clearTimeout(compositionTimer);
        compositionTimer = setTimeout(() => {
          if (view.composing) return;
          const numberHidden = composingAt !== null;
          composingAt = null;
          // With nothing composed, a caret move made while composing still goes out.
          if (composition) finishComposition();
          else {
            if (numberHidden) view.dispatch(view.state.tr.setMeta(MIRROR, true));
            sendCaret();
          }
        });
        return false;
      },
    },
  });

  /** The page's selection in this editor now, as editor positions; null when it is elsewhere. */
  function selectionInDom(): { anchor: number; head: number } | null {
    const selection = view.dom.ownerDocument.getSelection();
    const { anchorNode, focusNode } = selection ?? {};
    if (!selection || !anchorNode || !focusNode) return null;
    if (!view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return null;
    try {
      return {
        anchor: view.posAtDOM(anchorNode, selection.anchorOffset),
        head: view.posAtDOM(focusNode, selection.focusOffset),
      };
    } catch {
      return null;
    }
  }

  /** A press anywhere outside the editor ends looking at a tapped round (D5). */
  function pressOutside(event: Event) {
    if (!highlighted || view.dom.contains(event.target as globalThis.Node | null)) return;
    highlighted = null;
    refocus();
  }
  document.addEventListener('pointerdown', pressOutside, true);

  /**
   * The page's selection, as text indices of this editor, when it is not empty and reaches
   * into it; a side outside it counts to the editor's start or end (D5). Read from the DOM,
   * so a read-only editor, which has no selection state, is looked at the same way.
   */
  function selectionChanged() {
    // ProseMirror reads the change and dispatches it; a redraw before it would put its old
    // selection back on the page.
    if (ownsSelection()) return;
    const selection = view.dom.ownerDocument.getSelection();
    const range = selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
    const indexAt = (node: globalThis.Node, offset: number, outside: number) => {
      if (!view.dom.contains(node)) return outside;
      try {
        return indexOf(view.state.doc, view.posAtDOM(node, offset));
      } catch {
        // A position inside a widget: the number's place, a passage's end.
        return outside;
      }
    };
    const end = lengthOf(view.state.doc);
    selected =
      range && range.intersectsNode(view.dom)
        ? {
            from: indexAt(range.startContainer, range.startOffset, 0),
            to: indexAt(range.endContainer, range.endOffset, end),
          }
        : null;
    if (selected && selected.to <= selected.from) selected = null;
    refocus();
  }
  document.addEventListener('selectionchange', selectionChanged);

  /** Whether the page's selection runs from inside this editor to outside it, or back. */
  function selectionLeaves(): boolean {
    const selection = view.dom.ownerDocument.getSelection();
    if (!selection?.rangeCount) return false;
    return view.dom.contains(selection.anchorNode) !== view.dom.contains(selection.focusNode);
  }

  /** Tells `onCaret` where the user's own caret is, after the user moved it. */
  function reportCaret(tr: Transaction) {
    // A composing view shows candidate text `Y.Text` lacks, so its positions would land
    // past where the other person's copy has text; the composition's end reports instead.
    if (composition || view.composing) return;
    if (!tr.getMeta(MIRROR) && (tr.selectionSet || tr.docChanged)) sendCaret();
  }

  /** Sends the own caret while this editor has focus; the view must match `Y.Text`. */
  function sendCaret() {
    if (!onCaret || !view.hasFocus()) return;
    const { anchor, head } = view.state.selection;
    const at = (pos: number) =>
      Y.encodeRelativePosition(
        Y.createRelativePositionFromTypeIndex(text, indexOf(view.state.doc, pos)),
      );
    onCaret({ anchor: at(anchor), head: at(head) });
  }

  function dispatch(tr: Transaction) {
    applyTransaction(tr);
    reportCaret(tr);
  }

  function applyTransaction(input: Transaction) {
    let tr = input;
    if (tr.getMeta(MIRROR) || !tr.docChanged) return view.updateState(view.state.apply(tr));
    if (!writable()) return view.updateState(view.state);
    if (composition || view.composing || tr.getMeta('composition') !== undefined)
      return compose(tr);
    const edits = editsOf(tr);
    // Input read back from the page may carry a `\n` into a line; it is redone as splits.
    if (carriesLineBreak(tr)) tr = rewritten(edits);
    const refusal = touchesForeignText(tr)
      ? 'FOREIGN_TEXT'
      : edits.some((edit) => hasControlCharacter(edit.inserted))
        ? 'CONTROL_CHARACTER'
        : undefined;
    if (refusal) return refuse(refusal);
    commit(edits);
    view.updateState(view.state.apply(tr));
  }

  /** Whether a step puts text holding a `\n` into a line (invariant 13). */
  function carriesLineBreak(tr: Transaction): boolean {
    return tr.steps.some((step) => {
      if (!(step instanceof ReplaceStep)) return false;
      let found = false;
      step.slice.content.descendants((node) => {
        if (node.isText && node.text!.includes('\n')) found = true;
      });
      return found;
    });
  }

  /** The same edits as one transaction of splits and joins, caret after the last. */
  function rewritten(edits: readonly Edit[]): Transaction {
    const tr = view.state.tr;
    for (const { from, to, inserted } of edits) replaceText(tr, from, to, inserted);
    const last = edits.at(-1);
    if (last)
      tr.setSelection(
        TextSelection.create(tr.doc, posOf(tr.doc, last.from + last.inserted.length)),
      );
    return tr;
  }

  /**
   * Translates each step into `Y.Text` edits in the order they must be applied: steps in
   * sequence, and the ranges within one step right to left so earlier indexes still hold.
   */
  function editsOf(tr: Transaction): Edit[] {
    return tr.steps.flatMap((step, i) => {
      const before = tr.docs[i]!;
      const after = tr.docs[i + 1] ?? tr.doc;
      const ranges: Edit[] = [];
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        const inserted = textOf(after, indexOf(after, newStart), indexOf(after, newEnd));
        ranges.push({ from: indexOf(before, oldStart), to: indexOf(before, oldEnd), inserted });
      });
      return ranges.reverse();
    });
  }

  /** Whether any step removes a character that existed before the transaction and is not own. */
  function touchesForeignText(tr: Transaction): boolean {
    // Walking the authorship is linear in the text, so typing alone never pays for it.
    let spans: Span[] | undefined;
    return tr.steps.some((step, i) => {
      // Back to the original document; text an earlier step inserted maps to nothing.
      // (`Mapping.slice` bounds are ignored by `invert`, hence a mapping of the prefix.)
      const back = new Mapping(tr.mapping.maps.slice(0, i)).invert();
      let foreign = false;
      step.getMap().forEach((oldStart, oldEnd) => {
        const from = indexOf(tr.before, back.map(oldStart, 1));
        const to = indexOf(tr.before, back.map(oldEnd, -1));
        if (from >= to) return;
        spans ??= spansOf(doc, authors(), userId);
        if (!ownsRange(spans, from, to)) foreign = true;
      });
      return foreign;
    });
  }

  function commit(edits: Edit[]) {
    own.add(doc.clientID);
    const kind = edits.every((edit) => edit.from === edit.to)
      ? 'insert'
      : edits.every((edit) => !edit.inserted)
        ? 'delete'
        : 'replace';
    // Typing, deleting and replacing are separate undo steps however quickly they follow;
    // otherwise Yjs merges whatever falls within its 500 ms capture window.
    if (kind !== lastKind || kind === 'replace') undoManager.stopCapturing();
    lastKind = kind;
    doc.transact(() => edits.forEach(applyEdit), LOCAL);
  }

  function applyEdit({ from, to, inserted }: Edit) {
    if (to > from) text.delete(from, to - from);
    if (inserted) text.insert(from, inserted);
  }

  function refuse(refusal: Refusal) {
    // The DOM may already show the refused input; rendering the unchanged state resets it.
    view.updateState(view.state);
    onRefuse(refusal);
  }

  // Composition (EDIT-11): candidate text stays in the editor and only the confirmed result
  // becomes one operation, so pinyin never reaches `Y.Text` or the server. Updates arriving
  // meanwhile wait in `deferred` instead of disturbing the IME.
  function compose(tr: Transaction) {
    composition ??= beginComposition();
    composition.steps.push(...tr.steps);
    view.updateState(view.state.apply(tr));
    if (!view.composing) finishComposition();
  }

  function beginComposition(): Composition {
    return { start: view.state.doc, steps: [], deferred: new Transform(view.state.doc) };
  }

  function finishComposition() {
    composingAt = null;
    settleComposition();
    // Decorations were only mapped while composing; drawn again from `Y.Text` now.
    view.dispatch(view.state.tr.setMeta(MIRROR, true));
    sendCaret();
  }

  function settleComposition() {
    clearTimeout(compositionTimer);
    const { deferred } = composition!;
    const net = netChange(composition!);
    const toCurrent = (index: number, assoc: number) =>
      indexOf(deferred.doc, deferred.mapping.map(posOf(deferred.before, index), assoc));
    if (!net) {
      composition = undefined;
      if (deferred.docChanged)
        rebuild(toCurrent(indexOf(view.state.doc, view.state.selection.head), 1));
      return;
    }
    const from = toCurrent(net.from, 1);
    const edit = { from, to: Math.max(from, toCurrent(net.to, -1)), inserted: net.inserted };
    const refusal =
      edit.to > from && !ownsRange(spansOf(doc, authors(), userId), from, edit.to)
        ? 'FOREIGN_TEXT'
        : hasControlCharacter(edit.inserted)
          ? 'CONTROL_CHARACTER'
          : undefined;
    if (refusal) {
      composition = undefined;
      rebuild(from);
      return onRefuse(refusal);
    }
    // The observer still reads the pre-edit text from `deferred`, so clear afterwards.
    commit([edit]);
    composition = undefined;
    // A composed `\n` (some keyboards confirm with one) becomes a split like any other.
    if (deferred.docChanged || edit.inserted.includes('\n')) rebuild(from + edit.inserted.length);
  }

  /**
   * The composition's overall replacement of its start text, from the ranges its steps
   * actually changed; undefined when it changed nothing.
   */
  function netChange({ start, steps }: Composition): Edit | undefined {
    const mapping = new Mapping(steps.map((step) => step.getMap()));
    let low = Infinity;
    let high = -Infinity;
    steps.forEach((step, i) => {
      const rest = mapping.slice(i + 1);
      step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        low = Math.min(low, rest.map(newStart, -1));
        high = Math.max(high, rest.map(newEnd, 1));
      });
    });
    if (low > high) return undefined;
    const back = mapping.invert();
    const end = view.state.doc;
    const from = indexOf(start, back.map(low, -1));
    const to = indexOf(start, back.map(high, 1));
    const inserted = textOf(end, indexOf(end, low), indexOf(end, high));
    return from === to && !inserted ? undefined : { from, to, inserted };
  }

  /** Shows `Y.Text` again, for when the editor displayed text the document does not have. */
  function rebuild(caret: number) {
    const tr = view.state.tr.replaceWith(
      0,
      view.state.doc.content.size,
      docOf(text.toString()).content,
    );
    tr.setSelection(TextSelection.create(tr.doc, posOf(tr.doc, caret)));
    view.dispatch(tr.setMeta(MIRROR, true));
  }

  /** The editor document that matches `Y.Text` before the current transaction. */
  function mirror(): Node {
    return composition ? composition.deferred.doc : view.state.doc;
  }

  function reflect(delta: Y.YTextEvent['delta']) {
    if (composition || view.composing) {
      composition ??= beginComposition();
      applyDelta(composition.deferred, delta);
      return;
    }
    const tr = view.state.tr;
    applyDelta(tr, delta);
    view.dispatch(tr.setMeta(MIRROR, true));
  }

  /** A remote `\n` splits a line and a removed one joins two, as typed ones do. */
  function applyDelta(tr: Transform, delta: Y.YTextEvent['delta']) {
    let index = 0;
    for (const op of delta) {
      if (op.retain !== undefined) index += op.retain;
      if (op.delete !== undefined) replaceText(tr, index, index + op.delete, '');
      if (typeof op.insert === 'string') {
        replaceText(tr, index, index, op.insert);
        index += op.insert.length;
      }
    }
  }

  function eraseAtCaret(direction: -1 | 1) {
    const { state } = view;
    const { empty, from, to } = state.selection;
    if (!empty) return view.dispatch(state.tr.delete(from, to));
    const spans = spansOf(doc, authors(), userId);
    const read = (a: number, b: number) => textOf(state.doc, a, b);
    const result = erase(spans, read, lengthOf(state.doc), indexOf(state.doc, from), direction);
    if (!result) return;
    if ('caret' in result) {
      heldAfterJump = true;
      return view.dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, posOf(state.doc, result.caret))),
      );
    }
    view.dispatch(replaceText(state.tr, result.from, result.to, '') as Transaction);
  }

  /** Replaces the selection with `content`, caret after it; a `\n` splits the line. */
  function insert(content: string): boolean {
    const { state } = view;
    const from = indexOf(state.doc, state.selection.from);
    const to = indexOf(state.doc, state.selection.to);
    const tr = replaceText(state.tr, from, to, content) as Transaction;
    view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, posOf(tr.doc, from + content.length))),
    );
    return true;
  }

  /** Enter: the next list item, or a plain split. */
  function newLine(): boolean {
    return runFormat(continueList) || insert('\n');
  }

  /**
   * Runs a format command on the shown text and selection: its edits go out as one
   * transaction, checked like any other; a refusal changes nothing and says why.
   */
  function runFormat(command: (context: CommandContext) => CommandResult): boolean {
    if (composition || view.composing || !writable() || selectionLeaves()) return false;
    const { state } = view;
    const shown = textOfDoc(state.doc);
    let spans: Span[] | undefined;
    const done = command({
      text: shown,
      formats: formatsOf(shown),
      from: indexOf(state.doc, state.selection.from),
      to: indexOf(state.doc, state.selection.to),
      owns: (from, to) => ownsRange((spans ??= spansOf(doc, authors(), userId)), from, to),
    });
    if (!done) return false;
    if ('refusal' in done) {
      onRefuse(done.refusal);
      return true;
    }
    if (!done.edits.length) return true;
    const tr = state.tr;
    for (const { from, to, insert: content } of [...done.edits].reverse())
      replaceText(tr, from, to, content);
    const { from, to } = done.selection;
    tr.setSelection(TextSelection.create(tr.doc, posOf(tr.doc, from), posOf(tr.doc, to)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  function format(action: FormatAction): boolean {
    if ('inline' in action) return runFormat((context) => toggleInline(context, action.inline));
    if ('block' in action) return runFormat((context) => setBlock(context, action.block));
    if ('link' in action) return runFormat(toggleLink);
    return runFormat((context) => toggleTask(context));
  }

  /** The shortcuts of markdown-formatting D6 (Mod is ⌘ on Apple devices, Ctrl elsewhere). */
  function formatKeys(): Record<string, () => boolean> {
    return {
      'Mod-b': () => format({ inline: 'strong' }),
      'Mod-i': () => format({ inline: 'emphasis' }),
      'Mod-Shift-x': () => format({ inline: 'strikethrough' }),
      'Mod-e': () => format({ inline: 'code' }),
      'Mod-k': () => format({ link: true }),
      'Mod-Alt-1': () => format({ block: { kind: 'heading', level: 1 } }),
      'Mod-Alt-2': () => format({ block: { kind: 'heading', level: 2 } }),
      'Mod-Alt-3': () => format({ block: { kind: 'heading', level: 3 } }),
      'Mod-Alt-0': () => format({ block: { kind: 'paragraph' } }),
      'Mod-Shift-7': () => format({ block: { kind: 'ordered' } }),
      'Mod-Shift-8': () => format({ block: { kind: 'bullet' } }),
      'Mod-Shift-9': () => format({ block: { kind: 'task' } }),
      'Mod-Shift-.': () => format({ block: { kind: 'quote' } }),
      'Mod-Enter': () => format({ task: true }),
      Tab: () => runFormat((context) => indentItems(context, 1)),
      'Shift-Tab': () => runFormat((context) => indentItems(context, -1)),
    };
  }

  function paste(raw: string) {
    const content = plainText(raw);
    const { state } = view;
    const from = indexOf(state.doc, state.selection.from);
    const to = indexOf(state.doc, state.selection.to);
    const spans = from < to ? spansOf(doc, authors(), userId) : [];
    const replaced = spans.filter((span) => span.end > from && span.start < to).length;
    if (!pasteFits(content, replaced)) return onRefuse('PASTE_TOO_LARGE');
    insert(content);
  }

  function history(direction: 'undo' | 'redo'): boolean {
    if (composition || view.composing || !writable()) return false;
    own.add(doc.clientID);
    if (direction === 'undo') undoManager.undo();
    else undoManager.redo();
    // The next edit is a new step, not part of the one now on top of the stack.
    undoManager.stopCapturing();
    lastKind = undefined;
    return true;
  }

  /** The server's bindings, plus this instance's clientIDs before they are committed. */
  function authors(): ClientBindings {
    const all = new Map<number, string>();
    for (const client of own) all.set(client, userId);
    for (const [client, user] of bound) all.set(client, user);
    return all;
  }

  return {
    view,
    text: () => textOfDoc(view.state.doc),
    positionOf: (index) => posOf(view.state.doc, index),
    indexAt: (pos) => indexOf(view.state.doc, pos),
    applyUpdate(update, bindings) {
      for (const [client, user] of bindings) bound.set(client, user);
      // Every visible character needs an author before it is shown, or the next edit's
      // authorship check would have nothing to go on.
      for (const struct of Y.decodeUpdate(update).structs) {
        const { client } = struct.id;
        if (struct instanceof Y.Item && struct.content instanceof Y.ContentString)
          if (!bound.has(client) && !own.has(client))
            throw new Error(`clientID ${client} has no bound author`);
      }
      Y.applyUpdate(doc, update, APPLIED);
    },
    othersCharacters(from, to) {
      const runs: CharacterRun[] = [];
      const all = authorRuns(doc, authors());
      const { markers } = formatsOf(textOfRuns(all));
      let offset = 0;
      for (const run of all) {
        const start = offset;
        offset += run.text.length;
        if (run.author === userId || offset <= from || start >= to) continue;
        for (const [a, b] of outside(Math.max(from, start), Math.min(offset, to), markers))
          runs.push({ client: run.client, clock: run.clock + a - start, length: b - a, index: a });
      }
      return runs;
    },
    setEditable(value) {
      editable = value;
      view.setProps({ editable: writable });
    },
    setOwnTextOnly(on) {
      ownOnly = on;
      view.setProps({ editable: writable });
      // Redraws the decorations without changing the document.
      view.dispatch(view.state.tr.setMeta(MIRROR, true));
    },
    showCaret(user, caret, label) {
      if (caret) remote.set(user, { caret, ...label });
      else remote.delete(user);
      view.dispatch(view.state.tr.setMeta(MIRROR, true));
    },
    characterAt(index) {
      let offset = 0;
      for (const run of authorRuns(doc, authors())) {
        if (index < offset + run.text.length)
          return { client: run.client, clock: run.clock + index - offset, author: run.author };
        offset += run.text.length;
      }
      return null;
    },
    anchorAt(index) {
      return Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index));
    },
    indexOfAnchor(anchor) {
      return (
        Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(anchor), doc)
          ?.index ?? null
      );
    },
    ownCharacterFrom(index) {
      let offset = 0;
      for (const run of authorRuns(doc, authors())) {
        const end = offset + run.text.length;
        if (run.author === userId && end > index) return Math.max(offset, index);
        offset = end;
      }
      return null;
    },
    flash(from, to) {
      clearTimeout(flashTimer);
      flashed = {
        from: Y.createRelativePositionFromTypeIndex(text, from),
        to: Y.createRelativePositionFromTypeIndex(text, to),
      };
      view.dispatch(view.state.tr.setMeta(MIRROR, true));
      flashTimer = setTimeout(() => {
        flashed = null;
        view.dispatch(view.state.tr.setMeta(MIRROR, true));
      }, FLASH_MS);
    },
    showUnread(read, light = []) {
      marked = read && { light: byClient(light), seen: byClient([...read, ...light]) };
      view.dispatch(view.state.tr.setMeta(MIRROR, true));
    },
    showRounds(keys) {
      // The first numbers come with the text, without a fade (D6).
      if (!roundKeys) shownNumbers = null;
      roundKeys = keys;
      if (!keys) {
        numbered = [];
        countRounds();
      }
      view.dispatch(view.state.tr.setMeta(MIRROR, true));
    },
    roundOf: roundAt,
    roundNear(client, clock) {
      const at = numbered.findIndex(
        (piece) =>
          piece.client === client && piece.clock <= clock && clock < piece.clock + piece.length,
      );
      return at < 0
        ? null
        : nearestRound(
            numbered.map((piece) => piece.round),
            at,
          );
    },
    roundCount: () => roundCount,
    highlightRound(character) {
      highlighted = character;
      refocus();
    },
    holdRound(round) {
      held = round;
      refocus();
    },
    dragRound(round) {
      dragged = round;
      refocus();
    },
    hoverRound(character) {
      hovered = character;
      refocus();
    },
    format,
    destroy() {
      document.removeEventListener('pointerdown', pressOutside, true);
      document.removeEventListener('selectionchange', selectionChanged);
      clearTimeout(fadeTimer);
      clearTimeout(compositionTimer);
      clearTimeout(flashTimer);
      undoManager.destroy();
      view.destroy();
      doc.destroy();
    },
  };
}

type ByClient = Map<number, ClockRange[]>;

/** Ranges grouped by clientID, each group sorted by `from`. */
function byClient(ranges: readonly ClockRange[]): ByClient {
  const grouped: ByClient = new Map();
  for (const range of ranges)
    grouped.set(range.clientId, [...(grouped.get(range.clientId) ?? []), range]);
  for (const group of grouped.values()) group.sort((a, b) => a.from - b.from);
  return grouped;
}

/** The offsets `[start, end)` within a run of `length` characters from `clock` inside `ranges`. */
function coveredIn(clock: number, length: number, ranges: readonly ClockRange[] = []) {
  const covered: [number, number][] = [];
  let at = 0;
  for (const [start, end] of gapsIn(clock, length, ranges)) {
    if (start > at) covered.push([at, start]);
    at = end;
  }
  if (at < length) covered.push([at, length]);
  return covered;
}

/**
 * The offsets `[start, end)` within a run of `length` characters from `clock` that no
 * range of one clientID's, sorted by `from`, covers.
 */
function gapsIn(clock: number, length: number, ranges: readonly ClockRange[] = []) {
  const gaps: [number, number][] = [];
  let at = clock;
  const end = clock + length;
  for (const range of ranges) {
    if (range.to <= at) continue;
    if (range.from >= end) break;
    if (range.from > at) gaps.push([at - clock, range.from - clock]);
    at = Math.max(at, range.to);
    if (at >= end) break;
  }
  if (at < end) gaps.push([at - clock, end - clock]);
  return gaps;
}

const textOfRuns = (runs: readonly { text: string }[]) => runs.map((run) => run.text).join('');

/** The parts of text indexes `[from, to)` outside every range of `ranges`, sorted and disjoint. */
function outside(from: number, to: number, ranges: readonly Range[]): [number, number][] {
  const parts: [number, number][] = [];
  let at = from;
  for (const range of ranges) {
    if (range.to <= at) continue;
    if (range.from >= to) break;
    if (range.from > at) parts.push([at, range.from]);
    at = range.to;
  }
  if (at < to) parts.push([at, to]);
  return parts;
}

function read(doc: Node) {
  return (from: number, to: number) => textOf(doc, from, to);
}

/** A number as last drawn: its round and the character it follows. */
type ShownNumber = { round: number; client: number; clock: number };

/** A round number: grey, not selectable or copied, named "第 N 轮" for screen readers (D6). */
function roundElement(round: number, tucked: boolean, shown: boolean): HTMLElement {
  const sup = document.createElement('sup');
  sup.className = ['round-mark', tucked && 'round-mark-tucked', shown && 'round-mark-shown']
    .filter(Boolean)
    .join(' ');
  sup.contentEditable = 'false';
  sup.setAttribute('role', 'img');
  sup.setAttribute('aria-label', `第 ${round} 轮`);
  sup.dataset.round = String(round);
  sup.textContent = String(round);
  return sup;
}

/** The text index of a visible character, or null when it is not visible. */
function indexOfCharacter(
  runs: readonly { client: number; clock: number; text: string }[],
  client: number,
  clock: number,
): number | null {
  let offset = 0;
  for (const run of runs) {
    if (run.client === client && run.clock <= clock && clock < run.clock + run.text.length)
      return offset + clock - run.clock;
    offset += run.text.length;
  }
  return null;
}
