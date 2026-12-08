import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { BODY, authorRuns } from '@between-pages/collab';
import { markup, stripMarkers } from '@between-pages/markup';
import { VersionUnreadable } from '../errors.ts';
import type { DiaryEvent } from '../events/events.ts';
import { numberedRuns, readRounds, visibleRuns, type RoundRange } from '../rounds/rounds.ts';
import type { EpochRow } from '../store/boundaries.ts';
import type { ClockRange } from '../store/reading.ts';
import type { CommitPoint, DiaryQueries, DiaryRow, Store } from '../store/store.ts';

// The authorized-state reader (kernel D17): the only producer of what a diary's partner
// sees. Its input is (diary, viewer, epoch or version). A partner reads an epoch's
// baseline and the commits stamped with that epoch, never past its frozen version, never
// a private commit, and opens or follows live only the diary's current generation. History
// computed elsewhere starts from the timeline this module authorizes. The day list is built
// here too, the viewer's own diaries beside the partner's, with its unread marks
// (unread-and-day-page D2, D3).

/** A partner's view of one shared diary (D10 "打开共享/冻结版本"). */
export type SharedView = {
  diaryId: string;
  diaryDate: string;
  ownerId: string;
  epochId: string;
  share: 'live' | 'frozen';
  generationId: string;
  seq: number;
  state: Uint8Array;
  bindings: Map<number, string>;
  /** Every visible character's round key, as the owner gets for the same version (text-round-numbers D4). */
  rounds: RoundRange[] | undefined;
};

export type SharedCatchUp = {
  seq: number;
  commits: { seq: number; publicId: string; delta: Uint8Array }[];
  bindings: Map<number, string>;
  /** Every visible character's round key as of `seq`; absent when unknown. */
  rounds: RoundRange[] | undefined;
};

/**
 * One subscription of a socket: the owner's (no epoch) or a partner's live epoch.
 * `stopped` is set once its epoch's stop notice reached it: no private caret follows.
 */
export type Subscription = {
  viewer: string;
  generationId: string;
  epochId: string | null;
  stopped?: boolean;
};

export type SharedSummary = {
  diaryId: string;
  diaryDate: string;
  ownerId: string;
  epochId: string;
  share: 'live' | 'frozen';
  excerpt: string | null;
  updatedAt: Date;
};

export type CharacterInfo = { author: string; writtenAt: Date; clockAdjusted: boolean };

/**
 * Characters of one writer instance with their text, in document order. `at` is where the
 * run starts in the visible text, so runs with nothing visible between them can be told
 * apart from runs a clock gap or another writer instance merely splits.
 */
export type TextRun = ClockRange & { text: string; at: number };

/** A run of visible text and whether the viewer wrote it. */
export type VisibleRun = TextRun & { mine: boolean };

/**
 * A diary the viewer may read that holds another author's text (email-reminders D3):
 * `fresh` is its list unread minus what mails already reported, `visible` every visible
 * character of either author, read or not, and `unsettled` what is not yet in a history
 * point, which list unread leaves out and a mail never shows (email-preview-passages D2).
 */
export type FreshDiary = {
  diaryId: string;
  diaryDate: string;
  /** The viewer's own diary; otherwise one the partner shares. */
  ownDiary: boolean;
  fresh: TextRun[];
  visible: VisibleRun[];
  unsettled: ClockRange[];
};

type FreshText = Pick<FreshDiary, 'fresh' | 'visible' | 'unsettled'>;

/** The caller's own diary on the day list (unread-and-day-page D3). */
export type OwnDayCard = {
  diaryId: string;
  excerpt: string | null;
  updatedAt: Date;
  hasText: boolean;
  unread: boolean;
  sharedWithPartner: boolean;
  writing: boolean;
  partnerWriting: boolean;
};

/** The partner's diary on the day list, by its live share or else its last frozen one. */
export type PartnerDayCard = {
  diaryId: string;
  epochId: string;
  share: 'live' | 'frozen';
  excerpt: string | null;
  updatedAt: Date;
  hasText: boolean;
  unread: boolean;
  writing: boolean;
  partnerWriting: boolean;
};

export type DayCard = {
  diaryDate: string;
  mine: OwnDayCard | null;
  partner: PartnerDayCard | null;
};

/** Older than `before`, newer than `after`, or from the newest when neither. */
export type DateDirection = { before?: string | undefined; after?: string | undefined };

/** What `dayCopy` finds: the timelines are authorized for the viewer, as history uses them. */
export type DayCopySource = {
  mine: { diaryId: string; timeline: CommitPoint[] } | null;
  partner: {
    diaryId: string;
    ownerId: string;
    epochId: string;
    share: 'live' | 'frozen';
    timeline: CommitPoint[];
  } | null;
};

/**
 * The commit of the newest history point of a timeline (kernel D6), or null before any;
 * the history service owns the grouping rule and its idle time.
 */
export type SettledPoint = (timeline: readonly CommitPoint[]) => CommitPoint | null;

export const SHARED_PAGE_SIZE = 30;
export const DAYS_PAGE_SIZE = 20;
/** A writer clock this far ahead of the server's receipt is not shown (kernel D15). */
const CLOCK_TOLERANCE_MS = 60_000;

/** Characters, not UTF-16 units, as on the owner's list. */
const EXCERPT_LENGTH = 80;

/** The words of a text without its effective Markdown markers (markdown-formatting D8). */
const excerptOf = (text: string) =>
  Array.from(stripMarkers(text).replace(/\s+/g, ' ').trim()).slice(0, EXCERPT_LENGTH).join('');

/** The last version an epoch authorizes: where it froze, or the diary's current one while live. */
const boundOf = (epoch: EpochRow, diary: DiaryRow) => epoch.frozenVersion ?? diary.version;

/** Bindings of the clientIDs that appear in `doc`, so no unauthorized writer instance is named. */
function bindingsIn(doc: Y.Doc, all: Map<number, string>): Map<number, string> {
  const out = new Map<number, string>();
  for (const client of Y.decodeStateVector(Y.encodeStateVector(doc)).keys()) {
    const user = all.get(client);
    if (user) out.set(client, user);
  }
  return out;
}

/** The parts of `[from, to)` outside every range of `covered`, sorted by `from`. */
function uncoveredParts(
  from: number,
  to: number,
  covered: readonly ClockRange[],
): [number, number][] {
  const parts: [number, number][] = [];
  let at = from;
  for (const range of covered) {
    if (range.to <= at) continue;
    if (range.from >= to) break;
    if (range.from > at) parts.push([at, range.from]);
    at = range.to;
    if (at >= to) return parts;
  }
  if (at < to) parts.push([at, to]);
  return parts;
}

/**
 * `viewer`'s list unread in `doc` (unread-and-day-page D2) as character runs in document
 * order: visible characters another author wrote that are neither in the viewer's read
 * coverage nor inserted after `cutoff`, the version of the newest history point, nor an
 * effective Markdown marker of the current text, which is never shown (markdown-formatting
 * D9). Character
 * identity decides, never a version or time comparison of the whole diary (invariant 2).
 * `visible` is every visible character, `unsettled` the characters inserted after `cutoff`.
 */
async function unreadRuns(
  queries: DiaryQueries,
  viewer: string,
  diaryId: string,
  doc: Y.Doc,
  cutoff: number,
  bound: number,
  read?: readonly ClockRange[],
): Promise<{ unread: TextRun[]; visible: VisibleRun[]; unsettled: ClockRange[] }> {
  let at = 0;
  const visible = authorRuns(doc, await queries.bindings(diaryId)).map((run) => {
    const out = {
      clientId: run.client,
      from: run.clock,
      to: run.clock + run.text.length,
      text: run.text,
      at,
      mine: run.author === viewer,
    };
    at += run.text.length;
    return out;
  });
  const others = visible.filter((run) => !run.mine);
  if (!others.length) return { unread: [], visible, unsettled: [] };
  const unsettled = cutoff < bound ? await queries.insertedAfter(diaryId, cutoff) : [];
  const covered = [...(read ?? (await queries.readRanges(viewer, diaryId))), ...unsettled];
  const markers = markersOf(visible.map((run) => run.text).join(''), others);
  const byClient = Map.groupBy(
    [...covered, ...markers].sort((a, b) => a.from - b.from),
    (range) => range.clientId,
  );
  const unread = others.flatMap((run) =>
    uncoveredParts(run.from, run.to, byClient.get(run.clientId) ?? []).map(([from, to]) => ({
      clientId: run.clientId,
      from,
      to,
      text: run.text.slice(from - run.from, to - run.from),
      at: run.at + from - run.from,
    })),
  );
  return { unread, visible, unsettled };
}

/** The effective markers of `text` inside `runs`, by clientID and clock. */
function markersOf(
  text: string,
  runs: readonly { clientId: number; from: number; to: number; at: number }[],
): ClockRange[] {
  const markers = markup(text).markers;
  if (!markers.length) return [];
  return runs.flatMap((run) => {
    const end = run.at + run.to - run.from;
    return markers
      .filter((marker) => marker.to > run.at && marker.from < end)
      .map((marker) => ({
        clientId: run.clientId,
        from: run.from + Math.max(marker.from, run.at) - run.at,
        to: run.from + Math.min(marker.to, end) - run.at,
      }));
  });
}

/** Whether `viewer` has list unread in `doc`: any run of `unreadRuns`. */
const listUnread = async (...args: Parameters<typeof unreadRuns>) =>
  (await unreadRuns(...args)).unread.length > 0;

/** The list facts of one text; an unreadable one keeps its card without them. */
async function summarize(
  build: () => Promise<Y.Doc>,
  unread: (doc: Y.Doc) => Promise<boolean>,
): Promise<{ excerpt: string | null; hasText: boolean; unread: boolean }> {
  let doc: Y.Doc;
  try {
    doc = await build();
  } catch (error) {
    if (!(error instanceof VersionUnreadable)) throw error;
    return { excerpt: null, hasText: false, unread: false };
  }
  const text = doc.getText(BODY).toString();
  // A text of markers alone, a rule, still is text, though its excerpt is empty.
  return { excerpt: excerptOf(text), hasText: text.trim() !== '', unread: await unread(doc) };
}

const dayAfter = (date: string) =>
  new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);

/** No limit on a query that takes one: a search walks every date in its direction. */
const ALL = Number.MAX_SAFE_INTEGER;

const inDirection = (date: string, { before, after }: DateDirection) =>
  after !== undefined ? date > after : before === undefined || date < before;

/** Distinct dates nearest the starting point first: newest first, or oldest first going `up`. */
const nearestFirst = (dates: string[], up: boolean) => (up ? dates.sort() : dates.sort().reverse());

/**
 * Who wrote after the newest history point (book-frontend-workspace D8), told apart for
 * `viewer`; an opening's baseline has no author, so a share that only just opened is not
 * being written.
 */
function writtenAfter(timeline: readonly CommitPoint[], point: CommitPoint | null, viewer: string) {
  const authors = timeline
    .filter((c) => c.version > (point?.version ?? -1))
    .flatMap((c) => (c.authorId === null ? [] : [c.authorId]));
  return { writing: authors.length > 0, partnerWriting: authors.some((a) => a !== viewer) };
}

const NOT_WRITING = { writing: false, partnerWriting: false };

function clientsOf(deltas: readonly Uint8Array[], all: Map<number, string>) {
  const out = new Map<number, string>();
  for (const delta of deltas)
    for (const struct of Y.decodeUpdate(delta).structs) {
      const user = all.get(struct.id.client);
      if (user) out.set(struct.id.client, user);
    }
  return out;
}

/**
 * The commits `viewer` may see, in version order: all for the owner; for the partner,
 * each epoch's commits up to its bound, which excludes every private commit (D6).
 * `received` are the epochs of this diary shared with `viewer`.
 */
function authorize(
  timeline: CommitPoint[],
  diary: DiaryRow,
  viewer: string,
  received: readonly EpochRow[],
): CommitPoint[] | null {
  if (diary.ownerId === viewer) return timeline;
  if (!received.length) return null;
  const bounds = new Map(received.map((e) => [e.id, boundOf(e, diary)]));
  return timeline.filter(
    (c) => c.epochId !== null && bounds.has(c.epochId) && c.version <= bounds.get(c.epochId)!,
  );
}

async function authorizedTimeline(
  queries: DiaryQueries,
  viewer: string,
  diary: DiaryRow,
): Promise<CommitPoint[] | null> {
  const timeline = await queries.timeline(diary.id);
  if (diary.ownerId === viewer) return timeline;
  return authorize(timeline, diary, viewer, await queries.epochs.recipientEpochs(diary.id, viewer));
}

/** The viewer's own diary on the day list; partner text counts once a history point holds it. */
async function ownCard(
  queries: DiaryQueries,
  viewer: string,
  row: DiaryRow & { updatedAt: Date },
  sharedWithPartner: boolean,
  settled: SettledPoint,
): Promise<OwnDayCard> {
  const timeline = await queries.timeline(row.id);
  const point = settled(timeline);
  const facts = await summarize(
    () => queries.state(row.id, row.generationId, row.version),
    (doc) => listUnread(queries, viewer, row.id, doc, point?.version ?? -1, row.version),
  );
  return {
    diaryId: row.id,
    updatedAt: row.updatedAt,
    sharedWithPartner,
    ...writtenAfter(timeline, point, viewer),
    ...facts,
  };
}

/**
 * The partner's diary on the day list, from the epoch's authorized text only (D17). Its
 * history points are those of the viewer's authorized timeline; a frozen share became a
 * point when it stopped, so all of its text counts (D2).
 */
async function partnerCard(
  queries: DiaryQueries,
  viewer: string,
  epoch: EpochRow,
  settled: SettledPoint,
): Promise<PartnerDayCard> {
  const diary = (await queries.findDiary(epoch.diaryId))!;
  const bound = boundOf(epoch, diary);
  const timeline = (await authorizedTimeline(queries, viewer, diary))!;
  const point = settled(timeline);
  const facts = await summarize(
    () => queries.state(diary.id, epoch.generationId, bound),
    (doc) => {
      const cutoff = epoch.closedAt ? bound : (point?.version ?? -1);
      return listUnread(queries, viewer, diary.id, doc, cutoff, bound);
    },
  );
  return {
    diaryId: diary.id,
    epochId: epoch.id,
    share: epoch.closedAt ? 'frozen' : 'live',
    updatedAt: timeline.filter((c) => c.epochId === epoch.id).at(-1)!.committedAt,
    ...(epoch.closedAt ? NOT_WRITING : writtenAfter(timeline, point, viewer)),
    ...facts,
  };
}

/** The day cards of `dates`, newest first, from the viewer's own diaries and their shares. */
async function dayCards(
  queries: DiaryQueries,
  viewer: string,
  dates: readonly string[],
  own: readonly (DiaryRow & { updatedAt: Date })[],
  shared: readonly (EpochRow & { diaryDate: string })[],
  settled: SettledPoint,
): Promise<DayCard[]> {
  const live = await queries.epochs.liveEpochs(own.map((row) => row.id));
  const cards: DayCard[] = [];
  for (const diaryDate of dates) {
    const row = own.find((r) => r.diaryDate === diaryDate);
    const epoch = shared.find((e) => e.diaryDate === diaryDate);
    cards.push({
      diaryDate,
      mine: row ? await ownCard(queries, viewer, row, live.has(row.id), settled) : null,
      partner: epoch ? await partnerCard(queries, viewer, epoch, settled) : null,
    });
  }
  return cards;
}

/**
 * Per (viewer, diary) answers kept with the inputs they were computed from, so a text is
 * rebuilt only when one of them changed (book-frontend-workspace D5, email-reminders D10).
 * A disposable copy of computed answers, lost on restart; never a stored state. A caller
 * that makes readers over one snapshot at a time passes one memo to all of them.
 */
export type ReaderMemo = {
  unread: Map<string, { inputs: string; unread: boolean }>;
  fresh: Map<string, FreshText & { inputs: string }>;
};
export const createReaderMemo = (): ReaderMemo => ({ unread: new Map(), fresh: new Map() });

const digestOf = (ranges: readonly ClockRange[]) =>
  createHash('sha256')
    .update(JSON.stringify(ranges.map((r) => [r.clientId, r.from, r.to]).sort()))
    .digest('base64');

export function createReader(store: Store, memos: ReaderMemo = createReaderMemo()) {
  /** The epoch if it shares this diary with `viewer`; anything else looks missing (D10). */
  async function epochFor(
    queries: DiaryQueries,
    viewer: string,
    diaryId: string,
    epochId: string,
  ): Promise<{ diary: DiaryRow; epoch: EpochRow } | null> {
    const diary = await queries.findDiary(diaryId);
    const epoch = diary && (await queries.epochs.epoch(epochId));
    if (!diary || !epoch || epoch.diaryId !== diaryId || epoch.recipientId !== viewer) return null;
    return { diary, epoch };
  }

  /** The epoch's authorized state at its bound: all commits up to it in its generation are its own. */
  async function epochState(queries: DiaryQueries, diary: DiaryRow, epoch: EpochRow) {
    const version = boundOf(epoch, diary);
    const doc = await queries.state(diary.id, epoch.generationId, version);
    const seq = (await queries.timeline(diary.id)).filter(
      (c) => c.epochId === epoch.id && c.version <= version,
    ).length;
    return { doc, seq: seq - 1 };
  }

  const memo = memos.unread;

  /** The list unread of one text the viewer may read, as on the day list, through the memo. */
  async function unreadOf(
    queries: DiaryQueries,
    viewer: string,
    text: { diaryId: string; generationId: string; bound: number; cutoff: number },
    read: readonly ClockRange[],
  ): Promise<boolean> {
    const inputs = [text.generationId, text.bound, text.cutoff, digestOf(read)].join(' ');
    const key = `${viewer} ${text.diaryId}`;
    const kept = memo.get(key);
    if (kept?.inputs === inputs) return kept.unread;
    const { unread } = await summarize(
      () => queries.state(text.diaryId, text.generationId, text.bound),
      (doc) => listUnread(queries, viewer, text.diaryId, doc, text.cutoff, text.bound, read),
    );
    memo.set(key, { inputs, unread });
    return unread;
  }

  /**
   * Up to `limit` dates nearest first in `direction` whose own diary or partner's share has
   * list unread for `viewer`. Own diaries nobody else has written in cannot hold any and are
   * skipped without reading their text; everything but a changed text is read in a few
   * queries, not per diary.
   */
  async function unreadDates(
    queries: DiaryQueries,
    viewer: string,
    direction: DateDirection,
    settled: SettledPoint,
    limit: number,
  ): Promise<string[]> {
    const writers = await queries.diariesWithOtherWriters(viewer);
    const own = (
      direction.after === undefined
        ? await queries.ownedDiaries(viewer, direction.before ?? null, ALL)
        : await queries.ownedDiariesAfter(viewer, direction.after, ALL)
    ).filter((row) => writers.has(row.id));
    const shared = (await queries.epochs.sharedWith(viewer, null)).filter((e) =>
      inDirection(e.diaryDate, direction),
    );
    const ids = [...own.map((row) => row.id), ...shared.map((e) => e.diaryId)];
    const partner = await queries.findDiaries(shared.map((e) => e.diaryId));
    const timelines = await queries.timelines(ids);
    const reads = await queries.readRangesIn(viewer, ids);
    const received = Map.groupBy(await queries.epochs.allRecipientEpochs(viewer), (e) => e.diaryId);
    const cutoffOf = (timeline: readonly CommitPoint[]) => settled(timeline)?.version ?? -1;

    const unread = async (date: string) => {
      const row = own.find((r) => r.diaryDate === date);
      if (row) {
        const cutoff = cutoffOf(timelines.get(row.id) ?? []);
        const text = {
          diaryId: row.id,
          generationId: row.generationId,
          bound: row.version,
          cutoff,
        };
        if (await unreadOf(queries, viewer, text, reads.get(row.id) ?? [])) return true;
      }
      const epoch = shared.find((e) => e.diaryDate === date);
      if (!epoch) return false;
      const diary = partner.get(epoch.diaryId)!;
      const bound = boundOf(epoch, diary);
      const timeline = authorize(
        timelines.get(diary.id) ?? [],
        diary,
        viewer,
        received.get(diary.id) ?? [],
      )!;
      const cutoff = epoch.closedAt ? bound : cutoffOf(timeline);
      const text = { diaryId: diary.id, generationId: epoch.generationId, bound, cutoff };
      return unreadOf(queries, viewer, text, reads.get(diary.id) ?? []);
    };

    const found: string[] = [];
    for (const date of nearestFirst(
      [...new Set([...own, ...shared].map((d) => d.diaryDate))],
      direction.after !== undefined,
    )) {
      if (found.length >= limit) break;
      if (await unread(date)) found.push(date);
    }
    return found;
  }

  /** As `unreadOf`, with what mails already reported counted as covered, through its memo. */
  async function freshOf(
    queries: DiaryQueries,
    viewer: string,
    text: { diaryId: string; generationId: string; bound: number; cutoff: number },
    read: readonly ClockRange[],
    notified: readonly ClockRange[],
  ): Promise<FreshText> {
    const inputs = [
      text.generationId,
      text.bound,
      text.cutoff,
      digestOf(read),
      digestOf(notified),
    ].join(' ');
    const key = `${viewer} ${text.diaryId}`;
    const kept = memos.fresh.get(key);
    if (kept?.inputs === inputs) return kept;
    let doc: Y.Doc;
    try {
      doc = await queries.state(text.diaryId, text.generationId, text.bound);
    } catch (error) {
      if (!(error instanceof VersionUnreadable)) throw error;
      return { fresh: [], visible: [], unsettled: [] };
    }
    const covered = [...read, ...notified];
    const runs = await unreadRuns(
      queries,
      viewer,
      text.diaryId,
      doc,
      text.cutoff,
      text.bound,
      covered,
    );
    const value = { inputs, fresh: runs.unread, visible: runs.visible, unsettled: runs.unsettled };
    memos.fresh.set(key, value);
    return value;
  }

  return {
    /** A shared diary as its partner opens it, live or frozen; null when not shared with `viewer`. */
    open(viewer: string, diaryId: string, epochId: string): Promise<SharedView | null> {
      return store.read(async (queries) => {
        const found = await epochFor(queries, viewer, diaryId, epochId);
        if (!found) return null;
        const { diary, epoch } = found;
        const { doc, seq } = await epochState(queries, diary, epoch);
        const all = await queries.bindings(diaryId);
        return {
          diaryId,
          diaryDate: diary.diaryDate,
          ownerId: diary.ownerId,
          epochId,
          share: epoch.closedAt ? 'frozen' : 'live',
          generationId: epoch.generationId,
          seq,
          state: Y.encodeStateAsUpdate(doc),
          bindings: bindingsIn(doc, all),
          rounds: await readRounds(queries, diaryId, doc, boundOf(epoch, diary), all),
        };
      });
    },

    /**
     * The live epoch's commits after `knownSeq` (D10 catch-up). A frozen epoch, another
     * generation or a seq the server never reached is STALE_CONTEXT: the client reconciles
     * and opens what it may read now.
     */
    catchUp(
      viewer: string,
      diaryId: string,
      generationId: string,
      epochId: string,
      knownSeq: number,
    ): Promise<SharedCatchUp | 'NOT_FOUND' | 'STALE_CONTEXT'> {
      return store.read(async (queries) => {
        const found = await epochFor(queries, viewer, diaryId, epochId);
        if (!found) return 'NOT_FOUND';
        const { diary, epoch } = found;
        if (epoch.closedAt || epoch.generationId !== generationId) return 'STALE_CONTEXT';
        const seq = await queries.seq(diaryId, generationId);
        if (knownSeq > seq) return 'STALE_CONTEXT';
        const commits = await queries.deltasAfter(diary.id, generationId, knownSeq, epochId);
        const all = await queries.bindings(diaryId);
        const doc = () => queries.state(diary.id, generationId, diary.version);
        return {
          seq,
          commits,
          bindings: clientsOf(
            commits.map((c) => c.delta),
            all,
          ),
          rounds: await readRounds(queries, diaryId, doc, diary.version, all),
        };
      });
    },

    /**
     * Whether a socket subscription receives an event, decided from the event alone (D10):
     * the owner every commit of their generation; the partner only commits stamped with
     * their epoch, so a private commit never reaches them whenever the stop notice
     * arrives. Context changes go to the owner, and to the partner they concern; carets to
     * the other person in the same generation while their share is live.
     */
    deliverable(event: DiaryEvent, sub: Subscription, owner: boolean): boolean {
      // Carets go to the other person reading the same generation now (D8); a partner
      // whose share stopped is no longer reading it, and nobody gets their own back.
      if (event.type === 'cursor')
        return (
          event.generationId === sub.generationId &&
          event.user !== sub.viewer &&
          (owner || !sub.stopped)
        );
      if (event.type === 'context')
        return (
          owner ||
          (event.recipientId === sub.viewer &&
            (event.change === 'opened' || event.epochId === sub.epochId))
        );
      if (event.generationId !== sub.generationId) return false;
      return owner ? sub.epochId === null : sub.epochId !== null && event.epochId === sub.epochId;
    },

    /** The history `viewer` may see, without content; null when the diary is not theirs to read. */
    timeline(viewer: string, diaryId: string): Promise<CommitPoint[] | null> {
      return store.read(async (queries) => {
        const diary = await queries.findDiary(diaryId);
        return diary ? authorizedTimeline(queries, viewer, diary) : null;
      });
    },

    /**
     * One committed version as server-rendered author runs (D6), if `viewer` may see it;
     * with `numbered`, split by writing round, each with its displayed number
     * (text-round-numbers D4), for the history preview. Without it, one run per author
     * stretch, so the Google copy renders as before. Throws VersionUnreadable when its
     * stored parts fail their sha256.
     */
    version(viewer: string, diaryId: string, publicId: string, numbered = false) {
      return store.read(async (queries) => {
        const diary = await queries.findDiary(diaryId);
        const timeline = diary && (await authorizedTimeline(queries, viewer, diary));
        const commit = timeline?.find((c) => c.publicId === publicId);
        if (!commit) return null;
        const doc = await queries.state(diaryId, commit.generationId, commit.version);
        const visible = visibleRuns(doc, await queries.bindings(diaryId));
        if (numbered) {
          const sources = await queries.roundSources(diaryId);
          const runs = numberedRuns(visible, commit.version, sources);
          return { publicId, committedAt: commit.committedAt, runs };
        }
        const runs: { author: string; text: string }[] = [];
        for (const run of visible) {
          const last = runs.at(-1);
          if (last?.author === run.author) last.text += run.text;
          else runs.push({ author: run.author, text: run.text });
        }
        return { publicId, committedAt: commit.committedAt, runs };
      });
    },

    /**
     * The partner's diaries shared with `viewer` in the space, newest date first, one page
     * before `before`; each by its live share or else its last frozen one. Null when
     * `viewer` is not in the space.
     */
    sharedDiaries(
      viewer: string,
      spaceId: string,
      before: string | undefined,
    ): Promise<{ diaries: SharedSummary[]; nextBefore: string | null } | null> {
      return store.read(async (queries) => {
        if (!(await queries.epochs.isParticipant(spaceId, viewer))) return null;
        const shared = (await queries.epochs.sharedWith(viewer, spaceId))
          .filter((e) => before === undefined || e.diaryDate < before)
          .sort((a, b) => (a.diaryDate < b.diaryDate ? 1 : -1));
        const page = shared.slice(0, SHARED_PAGE_SIZE);
        const diaries: SharedSummary[] = [];
        for (const epoch of page) {
          const diary = (await queries.findDiary(epoch.diaryId))!;
          const bound = boundOf(epoch, diary);
          const timeline = (await queries.timeline(diary.id)).filter(
            (c) => c.epochId === epoch.id && c.version <= bound,
          );
          let excerpt: string | null;
          try {
            const doc = await queries.state(diary.id, epoch.generationId, bound);
            excerpt = excerptOf(doc.getText(BODY).toString());
          } catch (error) {
            if (!(error instanceof VersionUnreadable)) throw error;
            excerpt = null;
          }
          diaries.push({
            diaryId: diary.id,
            diaryDate: diary.diaryDate,
            ownerId: diary.ownerId,
            epochId: epoch.id,
            share: epoch.closedAt ? 'frozen' : 'live',
            excerpt,
            updatedAt: timeline.at(-1)!.committedAt,
          });
        }
        return {
          diaries,
          nextBefore: shared.length > SHARED_PAGE_SIZE ? page.at(-1)!.diaryDate : null,
        };
      });
    },

    /**
     * The dates with the viewer's own diary or one the partner shared with them, newest
     * first, one page of DAYS_PAGE_SIZE: before `before` (unread-and-day-page D3), or the
     * nearest after `after` (book-frontend-workspace D4). A diary never shared with the
     * viewer leaves no trace (invariant 10).
     */
    days(
      viewer: string,
      { before, after }: DateDirection,
      settled: SettledPoint,
    ): Promise<{ days: DayCard[]; nextBefore: string | null; nextAfter: string | null }> {
      return store.read(async (queries) => {
        // The nearest DAYS_PAGE_SIZE + 1 own dates and every shared one hold the page's
        // dates and whether another page follows.
        const own =
          after === undefined
            ? await queries.ownedDiaries(viewer, before ?? null, DAYS_PAGE_SIZE + 1)
            : await queries.ownedDiariesAfter(viewer, after, DAYS_PAGE_SIZE + 1);
        const shared = (await queries.epochs.sharedWith(viewer, null)).filter((e) =>
          inDirection(e.diaryDate, { before, after }),
        );
        const dates = nearestFirst(
          [...new Set([...own, ...shared].map((d) => d.diaryDate))],
          after !== undefined,
        );
        const page = dates.slice(0, DAYS_PAGE_SIZE);
        const more = dates.length > DAYS_PAGE_SIZE ? page.at(-1)! : null;
        return {
          days: await dayCards(queries, viewer, page.sort().reverse(), own, shared, settled),
          nextBefore: after === undefined ? more : null,
          nextAfter: after === undefined ? null : more,
        };
      });
    },

    /**
     * The nearest date in the direction asked whose own diary or partner's share has list
     * unread for `viewer` (book-frontend-workspace D5), or null.
     */
    async nextUnread(
      viewer: string,
      direction: DateDirection,
      settled: SettledPoint,
    ): Promise<string | null> {
      return (
        (await store.read((queries) => unreadDates(queries, viewer, direction, settled, 1)))[0] ??
        null
      );
    },

    /**
     * How many dates have list unread for `viewer` (installable-pwa D5): the dates of
     * `nextUnread` in every direction, each once, so a date counts as its dot on the day list.
     */
    async unreadCount(viewer: string, settled: SettledPoint): Promise<number> {
      return (await store.read((queries) => unreadDates(queries, viewer, {}, settled, ALL))).length;
    },

    /**
     * Every diary the viewer may read that holds another author's text, with its list
     * unread not yet reported by an accepted mail (email-reminders D3): the same diaries and
     * the same rule as `nextUnread`, with `notified` (by diary) counted as covered.
     */
    freshDiaries(
      viewer: string,
      notified: ReadonlyMap<string, readonly ClockRange[]>,
      settled: SettledPoint,
    ): Promise<FreshDiary[]> {
      return store.read(async (queries) => {
        const writers = await queries.diariesWithOtherWriters(viewer);
        const own = (await queries.ownedDiaries(viewer, null, ALL)).filter((row) =>
          writers.has(row.id),
        );
        const shared = await queries.epochs.sharedWith(viewer, null);
        const ids = [...own.map((row) => row.id), ...shared.map((e) => e.diaryId)];
        const partner = await queries.findDiaries(shared.map((e) => e.diaryId));
        const timelines = await queries.timelines(ids);
        const reads = await queries.readRangesIn(viewer, ids);
        const received = Map.groupBy(
          await queries.epochs.allRecipientEpochs(viewer),
          (e) => e.diaryId,
        );
        const cutoffOf = (timeline: readonly CommitPoint[]) => settled(timeline)?.version ?? -1;
        const out: FreshDiary[] = [];
        const add = async (
          diaryDate: string,
          ownDiary: boolean,
          text: { diaryId: string; generationId: string; bound: number; cutoff: number },
        ) => {
          const found = await freshOf(
            queries,
            viewer,
            text,
            reads.get(text.diaryId) ?? [],
            notified.get(text.diaryId) ?? [],
          );
          if (found.visible.some((run) => !run.mine))
            out.push({ diaryId: text.diaryId, diaryDate, ownDiary, ...found });
        };
        for (const row of own)
          await add(row.diaryDate, true, {
            diaryId: row.id,
            generationId: row.generationId,
            bound: row.version,
            cutoff: cutoffOf(timelines.get(row.id) ?? []),
          });
        for (const epoch of shared) {
          const diary = partner.get(epoch.diaryId)!;
          const bound = boundOf(epoch, diary);
          const timeline = authorize(
            timelines.get(diary.id) ?? [],
            diary,
            viewer,
            received.get(diary.id) ?? [],
          )!;
          const cutoff = epoch.closedAt ? bound : cutoffOf(timeline);
          await add(epoch.diaryDate, false, {
            diaryId: diary.id,
            generationId: epoch.generationId,
            bound,
            cutoff,
          });
        }
        return out;
      });
    },

    /**
     * The diaries of one date that the viewer's Google copy holds (server-backup-and-google-docs
     * D5), each with the timeline the viewer may see: the own diary, and the partner's by its
     * live share or else its last frozen one. Versions are then read through `version`.
     */
    dayCopy(viewer: string, diaryDate: string): Promise<DayCopySource> {
      return store.read(async (queries) => {
        const [own] = (await queries.ownedDiaries(viewer, dayAfter(diaryDate), 1)).filter(
          (row) => row.diaryDate === diaryDate,
        );
        const [epoch] = (await queries.epochs.sharedWith(viewer, null)).filter(
          (e) => e.diaryDate === diaryDate,
        );
        const partnerDiary = epoch && (await queries.findDiary(epoch.diaryId))!;
        return {
          mine: own ? { diaryId: own.id, timeline: await queries.timeline(own.id) } : null,
          partner: partnerDiary
            ? {
                diaryId: partnerDiary.id,
                ownerId: partnerDiary.ownerId,
                epochId: epoch.id,
                share: epoch.closedAt ? 'frozen' : 'live',
                timeline: (await authorizedTimeline(queries, viewer, partnerDiary))!,
              }
            : null,
        };
      });
    },

    /** One date as on the day list; both sides null when the viewer can see no diary on it. */
    day(viewer: string, diaryDate: string, settled: SettledPoint): Promise<DayCard> {
      return store.read(async (queries) => {
        const own = (await queries.ownedDiaries(viewer, dayAfter(diaryDate), 1)).filter(
          (row) => row.diaryDate === diaryDate,
        );
        const shared = (await queries.epochs.sharedWith(viewer, null)).filter(
          (e) => e.diaryDate === diaryDate,
        );
        const [card] = await dayCards(queries, viewer, [diaryDate], own, shared, settled);
        return card!;
      });
    },

    /**
     * Who wrote a character visible in the text `viewer` reads, and when (D15): the owner's
     * current text, or the partner's epoch. Null for a character not visible there.
     */
    character(
      viewer: string,
      diaryId: string,
      epochId: string | undefined,
      clientId: number,
      clock: number,
    ): Promise<CharacterInfo | null> {
      return store.read(async (queries) => {
        let doc: Y.Doc;
        if (epochId === undefined) {
          const diary = await queries.findDiary(diaryId);
          if (diary?.ownerId !== viewer) return null;
          doc = await queries.state(diaryId, diary.generationId, diary.version);
        } else {
          const found = await epochFor(queries, viewer, diaryId, epochId);
          if (!found) return null;
          doc = (await epochState(queries, found.diary, found.epoch)).doc;
        }
        const bindings = await queries.bindings(diaryId);
        const visible = authorRuns(doc, bindings).some(
          (run) =>
            run.client === clientId && run.clock <= clock && clock < run.clock + run.text.length,
        );
        const origin = visible ? await queries.characterOrigin(diaryId, clientId, clock) : null;
        if (!origin) return null;
        const ahead = origin.writtenAt.getTime() - origin.receivedAt.getTime() > CLOCK_TOLERANCE_MS;
        return {
          author: origin.authorId,
          writtenAt: ahead ? origin.receivedAt : origin.writtenAt,
          clockAdjusted: ahead,
        };
      });
    },
  };
}

export type Reader = ReturnType<typeof createReader>;
