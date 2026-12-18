import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ROUND_HOLD_MS } from '@between-pages/collab';
import type { ResponseOf } from '@between-pages/contracts';
import type { ReadMarks } from '../read-tracker/index.ts';
import { RoundHint } from '../day-feed/index.ts';
import { HistoryPanel, HistoryPreview, type HistoryPointView } from '../history/index.ts';
import { useEmojiCandidates } from '../emoji/index.ts';
import {
  FormatToolbar,
  useCoarsePointer,
  useEmojiEntry,
  type EmojiTarget,
} from '../markdown-field/index.ts';
import { Button, cn } from '../ui/index.ts';
import { DraftList } from './DraftList.tsx';
import { useRoundSteps } from './round-steps.ts';
import { ScrollBox } from './scroll-box.ts';
import {
  createDiarySession,
  type DiarySession,
  type DiaryState,
  type PageClosed,
  type PageSource,
} from './session.ts';
import { InfoRow, type GoogleCopy } from './InfoRow.tsx';
import { failureText, refusalText, statusLine } from './status.ts';
import './diary-block.css';

const REFUSAL_SHOWN_MS = 4_000;

export type Person = { name: string; slot: 1 | 2 };

/** What a page holding diaries learns of one: its state, whether it has text, a preview. */
export type BlockReport = { state: DiaryState; hasText: boolean; previewing: boolean };

/** One open history preview, and where the current text stood when it opened. */
type Preview = { point: HistoryPointView; remoteChanges: number; scrollY: number };

/**
 * One diary session and everything that belongs to it alone (kernel D5, D6, D10; EDIT-13):
 * the editor in each author's color, the save status, its own history, the frozen and
 * reopened notices, the writing rounds looked at and stepped through, refusals,
 * the copy when it cannot be stored, and the recovery drafts. The day holds one per diary,
 * each with its own session, so nothing of one reaches the other (unread-and-day-page D6,
 * invariant 9). `title` heads it; `onSession` hands the session to
 * the page for the filter, unread jumps and the reading position.
 */
/** One side of the day's Doc in the caller's Drive. */
export const copyOf = (
  google: ResponseOf<'day'>['google'],
  side: 'mine' | 'partner',
): GoogleCopy => ({
  connected: google.connected,
  backedUpAt: google[side],
  docUrl: google.docUrl,
  problem: google.problem,
});

const CLOSED_TEXT: Record<PageClosed, string> = {
  SPACE_READ_ONLY: '已解绑，记录只读',
  NOT_FOUND: '这一页已被删除',
  THREAD_CLOSED: '心愿已经收到，留言只读',
};
/** A wish's thread is deleted only with its wish or gift (wish-threads D6). */
const THREAD_GONE = '这条心愿已被删除，留言也一起删除了';
const closedText = (closed: PageClosed, page: PageSource | undefined) =>
  closed === 'NOT_FOUND' && page?.thread ? THREAD_GONE : CLOSED_TEXT[closed];

const noticeClass = 'mt-3 rounded-xl bg-notice px-4 py-3 text-sm text-ink';

export function DiaryBlock({
  userId,
  diaryId,
  epochId,
  page,
  people,
  title,
  googleCopy,
  keepPosition,
  onSession,
  onReport,
  onReopen,
  onClosed,
  closed,
  marks,
}: {
  userId: string;
  diaryId: string;
  epochId?: string | undefined;
  /** Opens a shared page instead of a diary; it has no history or per-character origin. */
  page?: PageSource | undefined;
  /** Shown beside the save status once known; "已备份到 Google" never means more than the Doc holds. */
  googleCopy?: GoogleCopy | undefined;
  /** By user ID; author colors follow the space's slots, so one person has one color. */
  people: Map<string, Person>;
  title?: ReactNode;
  keepPosition?: (apply: () => void) => void;
  onSession?: (session: DiarySession | null) => void;
  onReport?: (report: BlockReport) => void;
  /** The partner shared this diary again while it was open; the page opens the new epoch. */
  onReopen?: () => void;
  /** A shared page stopped taking input here: unbound or deleted (shared-pages D4). */
  onClosed?: () => void;
  /** The screen learned the shared page is gone; the open session ends, drafts shown. */
  closed?: PageClosed | undefined;
  /** The diary page's record of what this visit read (read-marks-until-leaving D3). */
  marks?: ReadMarks | undefined;
}) {
  const peopleRef = useRef(people);
  const keepRef = useRef(keepPosition);
  const pageRef = useRef(page);
  const reportRef = useRef(onReport);
  const sessionRef = useRef(onSession);
  const closedRef = useRef(onClosed);
  useEffect(() => {
    peopleRef.current = people;
    keepRef.current = keepPosition;
    reportRef.current = onReport;
    sessionRef.current = onSession;
    closedRef.current = onClosed;
  });
  const place = useRef<HTMLDivElement>(null);
  const session = useRef<DiarySession | null>(null);
  const [state, setState] = useState<DiaryState | null>(null);
  /** The refusal count the notice was last hidden at. */
  const [dismissed, setDismissed] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const scrollBox = useContext(ScrollBox);
  const coarse = useCoarsePointer();
  /** Whether the text has the focus, for the phone's format bar. */
  const [editing, setEditing] = useState(false);
  /** When the server last confirmed all saved, as seen here (D12). */
  const [syncedAt, setSyncedAt] = useState<Date | null>(null);
  const lastState = useRef<DiaryState | null>(null);
  const steps = useRoundSteps(place, session);
  const emojiTarget = useCallback((): EmojiTarget | null => session.current, []);
  const entry = useEmojiEntry(
    emojiTarget,
    useCallback(() => session.current?.caretRect() ?? null, []),
  );
  const candidates = useEmojiCandidates((emoji, from) => session.current?.insert(emoji, from));
  // The session is made once per diary and calls these; they reach the latest.
  const emojiRef = useRef({ candidates, open: entry.open });
  useLayoutEffect(() => {
    emojiRef.current = { candidates, open: entry.open };
  });

  useEffect(() => {
    if (!place.current) return;
    const opened = createDiarySession({
      place: place.current,
      userId,
      diaryId,
      epochId,
      page: pageRef.current,
      authorClass: (author) => {
        const slot = peopleRef.current.get(author)?.slot;
        return slot ? `author-slot-${slot}` : null;
      },
      nameOf: (user) => peopleRef.current.get(user)?.name ?? '',
      onChange: (next) => {
        // Saved anew, or the other person's change arrived while all is saved.
        const before = lastState.current;
        lastState.current = next;
        const saved = (s: DiaryState | null) => !!s && statusLine(s).icon === 'saved';
        if (saved(next) && (!saved(before) || before!.remoteChanges !== next.remoteChanges))
          setSyncedAt(new Date());
        setState(next);
      },
      scroller: scrollBox?.current ?? undefined,
      marks,
      typing: {
        onCaretText: (caret) => emojiRef.current.candidates.caret(caret),
        onKey: (event) => emojiRef.current.candidates.key(event),
        onEmojiKey: () => emojiRef.current.open(),
      },
      // A page that holds the position itself says so when the diary opens.
      ...(keepRef.current
        ? { keepPosition: (apply: () => void) => keepRef.current?.(apply) ?? apply() }
        : {}),
    });
    session.current = opened;
    sessionRef.current?.(opened);
    return () => {
      opened.destroy();
      session.current = null;
      sessionRef.current?.(null);
    };
  }, [userId, diaryId, epochId, scrollBox, marks]);

  const closedHere = state?.closed;
  useEffect(() => {
    if (closedHere) closedRef.current?.();
  }, [closedHere]);
  // Only once the session is open: one still opening learns it from the server itself.
  const opened = state?.phase === 'open';
  useEffect(() => {
    if (closed && opened) session.current?.closePage(closed);
  }, [closed, opened]);

  useEffect(() => {
    if (state)
      reportRef.current?.({
        state,
        hasText: (session.current?.text() ?? '').trim() !== '',
        previewing: preview !== null,
      });
  }, [state, preview]);

  // A click on a character looks at its writing round (text-round-numbers D5); it shows
  // neither author nor time (rest-then-wheel-rounds D2). Only a plain click: a drag, a double
  // click, a long press or a composition leaves the selection and the IME alone and shows
  // nothing. The mouse over a character looks at its round too, and resting there lets the
  // wheel step rounds (`useRoundSteps`); a finger has no hover.
  const pressedAt = useRef<number | null>(null);
  const lookAtClicked = (event: MouseEvent) => {
    const pressed = pressedAt.current;
    pressedAt.current = null;
    if (page || !session.current) return;
    // The second click of a double click takes back what its first one lit.
    if (event.detail > 1) return session.current.highlightRound(null);
    const plain =
      (pressed === null || performance.now() - pressed < ROUND_HOLD_MS) &&
      (window.getSelection()?.isCollapsed ?? true) &&
      !session.current.composing();
    if (!plain) return;
    session.current.highlightRound(session.current.characterAt(event.clientX, event.clientY));
  };

  const refused = state?.refusal;
  useEffect(() => {
    if (!refused) return;
    const timer = setTimeout(() => setDismissed(refused.count), REFUSAL_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [refused]);
  const refusal = refused && refused.count !== dismissed ? refusalText[refused.reason] : null;

  const copyText = () => void navigator.clipboard?.writeText(session.current?.text() ?? '');
  const downloadText = () => {
    const url = URL.createObjectURL(
      new Blob([session.current?.text() ?? ''], { type: 'text/plain' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'diary.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  // The editor stays mounted, hidden, while a version is previewed, so pending input, undo
  // and the caret are untouched; the scroll position comes back with it (kernel D6).
  const showVersion = (point: HistoryPointView) =>
    setPreview((open) => ({
      point,
      remoteChanges: open?.remoteChanges ?? state?.remoteChanges ?? 0,
      scrollY: open?.scrollY ?? scrollBox?.current?.scrollTop ?? window.scrollY,
    }));
  const closePreview = () => {
    const scrollY = preview?.scrollY ?? 0;
    setPreview(null);
    requestAnimationFrame(() => {
      if (scrollBox?.current) scrollBox.current.scrollTop = scrollY;
      else window.scrollTo(0, scrollY);
    });
  };

  const status = state ? statusLine(state) : null;
  const open = state?.phase === 'open';
  // The diary that can be written now: emoji and the phone's format bar belong to it alone
  // (markdown-formatting D11, D12).
  const writable =
    open &&
    !state.closed &&
    state.share !== 'frozen' &&
    state.save !== 'readonly' &&
    !state.ownOnly;
  return (
    <div>
      <InfoRow
        title={title}
        status={open && status && !state.closed ? status : null}
        syncedAt={syncedAt}
        googleCopy={open ? googleCopy : undefined}
        history={
          open && !page
            ? {
                open: historyOpen,
                toggle: () => {
                  if (historyOpen) closePreview();
                  setHistoryOpen(!historyOpen);
                },
              }
            : undefined
        }
        emoji={writable && !coarse ? { open: entry.open } : undefined}
      />
      {writable && (editing || entry.toolbar.open) && coarse && preview === null && (
        <FormatToolbar
          onFormat={(action) => session.current?.format(action)}
          emoji={entry.toolbar}
          above={entry.panelHeight}
        />
      )}
      {writable && entry.element}
      {candidates.list}
      {state?.closed && (
        <p className={noticeClass} role="status">
          {closedText(state.closed, page)}
        </p>
      )}
      {state?.share === 'frozen' && (
        <p className={noticeClass} role="status">
          已停止共享，内容不再更新
        </p>
      )}
      {state?.reopened && onReopen && (
        <p className={noticeClass}>
          对方重新共享了这篇日记。
          <Button type="button" variant="link" className="text-warm underline" onClick={onReopen}>
            打开最新的版本
          </Button>
        </p>
      )}
      {(!state || state.phase === 'opening') && (
        <p className="py-8 text-center text-ink-soft">正在打开…</p>
      )}
      {state?.phase === 'failed' && (
        <p className={noticeClass} role="alert">
          {page && state.failure === 'NOT_FOUND'
            ? closedText('NOT_FOUND', page)
            : failureText(state.failure)}
        </p>
      )}
      {state?.storeFailed && (
        <div className={cn(noticeClass, 'grid gap-3')} role="alert">
          <p>这台设备暂时无法保存，刚写的字还没有存下。请先不要关闭页面。</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={copyText}>
              复制正文
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={downloadText}>
              下载正文
            </Button>
          </div>
        </div>
      )}
      {refusal && (
        <p className={cn('refusal', noticeClass)} role="alert">
          {refusal}
        </p>
      )}
      {preview && (
        <HistoryPreview
          diaryId={diaryId}
          publicId={preview.point.publicId}
          userId={userId}
          currentChanged={(state?.remoteChanges ?? 0) !== preview.remoteChanges}
          onClose={closePreview}
        />
      )}
      {open && preview === null && steps.label && (
        <div className="round-step-anchor" aria-hidden={!steps.label.shown}>
          <p className={cn('round-step-label', steps.label.shown && 'round-step-label-shown')}>
            第 {steps.label.round} 轮 / 共 {steps.label.count}
          </p>
        </div>
      )}
      <div
        ref={place}
        className="diary-editor mt-2"
        hidden={!open || preview !== null}
        onPointerDown={() => (pressedAt.current = performance.now())}
        onPointerMove={(event) => {
          if (event.pointerType === 'touch') return;
          session.current?.hoverAt({ left: event.clientX, top: event.clientY });
          steps.moved({ x: event.clientX, y: event.clientY });
        }}
        onPointerLeave={() => {
          session.current?.hoverAt(null);
          steps.left();
        }}
        onClick={lookAtClicked}
        onFocus={() => {
          setEditing(true);
          entry.closePanel();
        }}
        onBlur={() => setEditing(false)}
      />
      {open && preview === null && <RoundHint rounds={state.rounds} />}
      {state && (
        <DraftList
          drafts={state.drafts}
          onDelete={(draftIds) => void session.current?.deleteDrafts(draftIds)}
        />
      )}
      {/* Below the text at every width: the main area holds one reading column. */}
      {open && historyOpen && (
        <HistoryPanel
          diaryId={diaryId}
          commits={state.remoteChanges}
          selected={preview?.point.publicId ?? null}
          onSelect={showVersion}
        />
      )}
    </div>
  );
}
