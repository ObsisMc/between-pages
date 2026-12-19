import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { authorRuns, createDiaryDoc } from '@between-pages/collab';
import type { BodyOf, ResponseOf } from '@between-pages/contracts';
import { isoDateIn } from '@between-pages/time';
import {
  Refused,
  authorOnly,
  keyOf,
  requestDigest,
  type RecordRef,
  type DeletionNote,
  type Refusal,
  type SpaceRecords,
  type UnreadItem,
  type Unseen,
  type WriteContext,
} from '../space-records/space-records.ts';
import { DiaryQueries, type Tx } from '../store/store.ts';
import {
  WishQueries,
  WishWrites,
  type CardRow,
  type GiftRow,
  type ThreadDocument,
  type WishRow,
} from '../store/wishes.ts';

// Wishes, gift ideas and gifts (wishes-and-gifts ADR, gift-ideas ADR), written only through
// space-records. A wish and an idea are both rows of `wishes`; `partiesOf` alone says who
// receives and who gives one (gift-ideas D1). Nothing is private (gift-ideas D6).

type Wish = ResponseOf<'createWish'>['wish'];
type Gift = ResponseOf<'recordGift'>['gift'];
type Thread = ResponseOf<'openWishThread'>['thread'];

/** Binary state, turned to the wire's base64 by the route (wish-threads D8). */
export type ThreadView = {
  thread: Thread;
  readOnly: boolean;
  closed: boolean;
  periodId: string | null;
  generationId: string;
  seq: number;
  state: Uint8Array;
  bindings: Map<number, string>;
};
type Present = {
  tx: Tx;
  caller: string;
  spaceId: string;
  unseen: (refs: readonly RecordRef[]) => Promise<Map<string, Unseen>>;
};

const wishRef = (id: string): RecordRef => ({ type: 'wish', id });
const giftRef = (id: string): RecordRef => ({ type: 'gift', id });
const cardRef = (id: string): RecordRef => ({ type: 'gift_card', id });
const threadRef = (id: string): RecordRef => ({ type: 'wish_thread', id });
const NOTHING_NEW: Unseen = { unread: null, mark: 0 };
const EMPTY_BASELINE = Y.encodeStateAsUpdate(createDiaryDoc());

const threadBody = (row: ThreadDocument, unseen: Map<string, Unseen>): Thread => ({
  id: row.id,
  ...(unseen.get(keyOf(threadRef(row.id))) ?? NOTHING_NEW),
});

const stamp = (by: string | null, at: Date | null) =>
  by && at ? { by, at: at.toISOString() } : null;

const preview = (row: {
  link: string | null;
  previewTitle: string | null;
  previewSite: string | null;
  previewImage: string | null;
  previewReadAt: Date | null;
}) =>
  row.link === null
    ? null
    : {
        state: row.previewReadAt ? ('ready' as const) : ('pending' as const),
        title: row.previewTitle,
        site: row.previewSite,
        image: row.previewImage,
      };
const unreadPreview = {
  previewTitle: null,
  previewSite: null,
  previewImage: null,
  previewReadAt: null,
};
const copiedPreview = (row: WishRow) => ({
  link: row.link,
  previewTitle: row.previewTitle,
  previewSite: row.previewSite,
  previewImage: row.previewImage,
  previewReadAt: row.previewReadAt,
});

/**
 * Who receives and who gives a wish or idea (gift-ideas D1): a wish's author receives it,
 * an idea's author gives it; the other of the two is the other party.
 */
export function partiesOf(
  row: Pick<WishRow, 'kind' | 'authorId'>,
  pair: { caller: string; partnerId: string },
): { receiverId: string; giverId: string } {
  const other = row.authorId === pair.caller ? pair.partnerId : pair.caller;
  return row.kind === 'wish'
    ? { receiverId: row.authorId, giverId: other }
    : { receiverId: other, giverId: row.authorId };
}

function wishBody(row: WishRow, unseen: Unseen, thread: Thread | null): Wish {
  return {
    id: row.id,
    authorId: row.authorId,
    name: row.name,
    link: row.link,
    note: row.note,
    want: row.want,
    kind: row.kind,
    wantSet: stamp(row.wantSetBy, row.wantSetAt),
    preview: preview(row),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    preparingGiftId: null,
    thread,
    ...unseen,
  };
}

function giftBody(
  row: GiftRow,
  card: CardRow | undefined,
  thread: Thread | null,
  unseen: Map<string, Unseen>,
): Gift {
  return {
    id: row.id,
    authorId: row.authorId,
    giverId: row.giverId,
    receiverId: row.receiverId,
    wishId: row.wishId,
    name: row.name,
    link: row.link,
    preview: preview(row),
    status: row.status,
    revealed: stamp(row.revealedBy, row.revealedAt),
    date: row.giftDate,
    dateSet: stamp(row.dateSetBy, row.dateSetAt),
    occasion: row.occasion,
    anniversary: row.occasionAnniversaryId
      ? { id: row.occasionAnniversaryId, name: row.occasionName! }
      : null,
    occasionSet: stamp(row.occasionSetBy, row.occasionSetAt),
    card: card
      ? {
          id: card.id,
          text: card.body,
          revision: card.revision,
          updatedAt: card.updatedAt.toISOString(),
          ...(unseen.get(keyOf(cardRef(card.id))) ?? NOTHING_NEW),
        }
      : null,
    thread,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    ...(unseen.get(keyOf(giftRef(row.id))) ?? NOTHING_NEW),
  };
}

/** Gifts with their cards and the thread of the wish or idea they came from (wish-threads D4). */
async function giftsOut(ctx: Present, rows: GiftRow[]): Promise<Gift[]> {
  const q = new WishQueries(ctx.tx);
  const cards = await q.cards(rows.map((g) => g.id));
  const cardOf = new Map(cards.map((c) => [c.giftId, c]));
  const threads = await q.threads(
    ctx.spaceId,
    rows.flatMap((g) => (g.wishId ? [g.wishId] : [])),
  );
  const threadOf = new Map(threads.map((t) => [t.wishId, t]));
  const unseen = await ctx.unseen([
    ...rows.map((g) => giftRef(g.id)),
    ...cards.map((c) => cardRef(c.id)),
    ...threads.map((t) => threadRef(t.id)),
  ]);
  return rows.map((g) => {
    const thread = g.wishId ? threadOf.get(g.wishId) : undefined;
    return giftBody(g, cardOf.get(g.id), thread ? threadBody(thread, unseen) : null, unseen);
  });
}

async function wishOut(ctx: Present, row: WishRow): Promise<Wish> {
  const [thread] = await new WishQueries(ctx.tx).threads(ctx.spaceId, [row.id]);
  const unseen = await ctx.unseen([wishRef(row.id), ...(thread ? [threadRef(thread.id)] : [])]);
  return wishBody(
    row,
    unseen.get(keyOf(wishRef(row.id)))!,
    thread ? threadBody(thread, unseen) : null,
  );
}

/**
 * A gift's default wall date (gift-ideas D5): the receiver's local date now, else that of
 * the one who put it on the wall, else UTC.
 */
const receiverDate = async (w: WishWrites, receiver: string, actor: string, now: Date) =>
  isoDateIn(now.getTime(), (await w.timezoneOf(receiver)) ?? (await w.timezoneOf(actor)));

const editedLink = (before: string | null, after: string | null) =>
  before === after ? {} : { link: after, ...unreadPreview };

export function createWishService(records: SpaceRecords) {
  const writes = (ctx: WriteContext) => new WishWrites(ctx.tx);

  /**
   * Deletes a thread with its wish or idea (D6), under its document lock, last in the lock
   * order (D8); who wrote in it gets a deletion note.
   */
  async function deleteThreadOf(ctx: WriteContext, wishId: string) {
    const w = writes(ctx);
    const thread = await w.lockThreadOf(wishId);
    if (!thread) return;
    await w.deleteThread(thread.id, ctx.caller);
    await ctx.changed(threadRef(thread.id), 'delete');
  }

  const action = (route: string, input: unknown, requestId: string) => ({
    id: requestId,
    digest: requestDigest(route, input),
    source: 'action' as const,
  });
  const change = (route: string, input: unknown, requestId: string) => ({
    id: requestId,
    digest: requestDigest(route, input),
    source: 'change' as const,
  });

  return {
    async view(caller: string): Promise<ResponseOf<'wishes'> | 'NOT_FOUND'> {
      return records.read(caller, async (ctx) => {
        const q = new WishQueries(ctx.tx);
        const [listed, wall, people] = await Promise.all([
          q.listedWishes(ctx.spaceId),
          q.wall(ctx.spaceId),
          q.people([caller, ctx.partnerId]),
        ]);
        const threads = await q.threads(
          ctx.spaceId,
          listed.map((w) => w.id),
        );
        const threadOf = new Map(threads.map((t) => [t.wishId, t]));
        const unseen = await ctx.unseen([
          ...listed.map((w) => wishRef(w.id)),
          ...threads.map((t) => threadRef(t.id)),
        ]);
        const wishOf = (w: WishRow) => {
          const thread = threadOf.get(w.id);
          return wishBody(
            w,
            unseen.get(keyOf(wishRef(w.id)))!,
            thread ? threadBody(thread, unseen) : null,
          );
        };
        const listOf = (kind: WishRow['kind'], mine: boolean) =>
          listed.filter((w) => w.kind === kind && (w.authorId === caller) === mine).map(wishOf);
        const notes = await ctx.deletionNotes(['wish', 'gift']);
        const names = await q.names(
          notes.filter((n) => n.ref.type === 'wish').map((n) => n.ref.id),
          notes.filter((n) => n.ref.type === 'gift').map((n) => n.ref.id),
        );
        // A thread deleted with its wish or gift, after the caller wrote in it (D6).
        const threadNotes = await ctx.deletionNotes(['wish_thread']);
        const threadNames = await q.threadNames(threadNotes.map((n) => n.ref.id));
        const newestFirst = (a: DeletionNote, b: DeletionNote) =>
          b.deletedAt.getTime() - a.deletedAt.getTime();
        const person = (id: string) => people.find((p) => p.id === id)!;
        return {
          me: person(caller),
          partner: person(ctx.partnerId),
          readOnly: ctx.readOnly,
          mine: listOf('wish', true),
          theirs: listOf('wish', false),
          ideasMine: listOf('idea', true),
          ideasTheirs: listOf('idea', false),
          preparing: [],
          wall: await giftsOut(ctx, wall),
          notes: notes.sort(newestFirst).map((n) => ({
            type: n.ref.type as 'wish' | 'gift',
            id: n.ref.id,
            name: names.get(n.ref.id) ?? '',
            deleted: { by: n.deletedBy, at: n.deletedAt.toISOString() },
            acted: 'acted' as const,
            unread: n.unread ? ('acted' as const) : null,
            mark: n.mark,
          })),
          threadNotes: threadNotes.sort(newestFirst).map((n) => ({
            id: n.ref.id,
            name: threadNames.get(n.ref.id) ?? '',
            deleted: { by: n.deletedBy, at: n.deletedAt.toISOString() },
            unread: n.unread ? ('acted' as const) : null,
            mark: n.mark,
          })),
        };
      });
    },

    /** The wall's gifts given for one anniversary, for its page (anniversaries D5). */
    async giftsFor(
      caller: string,
      anniversaryId: string,
    ): Promise<{ id: string; name: string; giverId: string; date: string }[] | 'NOT_FOUND'> {
      return records.read(caller, async (ctx) =>
        (await new WishQueries(ctx.tx).forAnniversary(ctx.spaceId, anniversaryId)).map((g) => ({
          id: g.id,
          name: g.name,
          giverId: g.giverId,
          date: g.giftDate!,
        })),
      );
    },

    /**
     * Every record holding something the caller has not seen (space-records D8): wishes and
     * ideas, gifts on the wall, their cards, the threads of all of them (wish-threads D5),
     * and deletion notes.
     */
    async unreadItems(caller: string): Promise<UnreadItem[] | 'NOT_FOUND'> {
      const view = await this.view(caller);
      if (view === 'NOT_FOUND') return view;
      const gifts = view.wall;
      const item = (type: string, r: { id: string; unread: Unseen['unread']; mark: number }) =>
        r.unread === null ? [] : [{ type, id: r.id, mark: r.mark, unread: r.unread }];
      const wishes = [...view.mine, ...view.theirs, ...view.ideasMine, ...view.ideasTheirs];
      const deleted = (type: string, n: { id: string; unread: unknown; mark: number }) =>
        n.unread === null ? [] : [{ type, id: n.id, mark: n.mark, unread: 'deleted' as const }];
      return [
        ...wishes.flatMap((w) => item('wish', w)),
        ...gifts.flatMap((g) => item('gift', g)),
        ...gifts.flatMap((g) => (g.card ? item('gift_card', g.card) : [])),
        ...[...wishes, ...gifts].flatMap((r) => (r.thread ? item('wish_thread', r.thread) : [])),
        ...view.notes.flatMap((n) => deleted(n.type, n)),
        ...view.threadNotes.flatMap((n) => deleted('wish_thread', n)),
      ];
    },

    /** How many records the entry dot counts: `unreadItems`. */
    async unread(caller: string): Promise<number | 'NOT_FOUND'> {
      const items = await this.unreadItems(caller);
      return items === 'NOT_FOUND' ? items : items.length;
    },

    /**
     * The thread under a wish still on either list (wish-threads D1): made the first time
     * either of the two opens it, under the wish's lock, so two at once get one and a wish
     * deleted or received meanwhile gets none. Making it is no change of anyone's, so it
     * leaves no history and no unread; nothing lists it until someone writes in it.
     */
    openThread(caller: string, wishId: string): Promise<Thread | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const wish = await w.lockWish(ctx.spaceId, wishId);
        if (!wish || wish.receivedAt) throw new Refused('NOT_FOUND');
        const found = await w.threadOfWish(wish.id);
        const thread =
          found ??
          (await w.insertThread({
            id: randomUUID(),
            generationId: randomUUID(),
            baseline: EMPTY_BASELINE,
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            wishId: wish.id,
          }));
        const unseen = await ctx.unseen([threadRef(thread.id)]);
        return { id: thread.id, ...(unseen.get(keyOf(threadRef(thread.id))) ?? NOTHING_NEW) };
      });
    },

    /**
     * A thread as it opens (D3, D4): on a listed wish to write, on the wall read-only; gone
     * for both once deleted with its wish or gift.
     */
    async openThreadView(caller: string, threadId: string): Promise<ThreadView | 'NOT_FOUND'> {
      return records.read(caller, async (ctx) => {
        const row = await new WishQueries(ctx.tx).thread(ctx.spaceId, threadId);
        if (!row) return 'NOT_FOUND';
        const queries = new DiaryQueries(ctx.tx);
        const doc = await queries.state(row.id, row.generationId, row.version);
        const unseen = await ctx.unseen([threadRef(row.id)]);
        return {
          thread: threadBody(row, unseen),
          readOnly: ctx.readOnly,
          closed: row.received,
          periodId: ctx.periodId,
          generationId: row.generationId,
          seq: await queries.seq(row.id, row.generationId),
          state: Y.encodeStateAsUpdate(doc),
          bindings: await queries.bindings(row.id),
        };
      });
    },

    /**
     * The text of each live thread, its authors' runs joined, for the Wishes and Gifts Docs
     * (wish-threads D7); a thread deleted meanwhile is left out. Read at its newest commit, as
     * a summary is written from the state now (google-copy-beyond-diaries D5).
     */
    async threadRuns(
      caller: string,
      threadIds: readonly string[],
    ): Promise<Map<string, { author: string; text: string }[]>> {
      const found = await records.read(caller, async (ctx) => {
        const runsOf = new Map<string, { author: string; text: string }[]>();
        const queries = new DiaryQueries(ctx.tx);
        for (const id of threadIds) {
          const row = await new WishQueries(ctx.tx).thread(ctx.spaceId, id);
          if (!row) continue;
          const doc = await queries.state(row.id, row.generationId, row.version);
          const runs: { author: string; text: string }[] = [];
          for (const run of authorRuns(doc, await queries.bindings(row.id))) {
            const last = runs.at(-1);
            if (last?.author === run.author) last.text += run.text;
            else runs.push({ author: run.author, text: run.text });
          }
          runsOf.set(id, runs);
        }
        return runsOf;
      });
      return found === 'NOT_FOUND' ? new Map() : found;
    },

    /** As a shared page's catch-up (shared-pages D7), for the two people of the thread's space. */
    async threadCatchUp(viewer: string, threadId: string, generationId: string, knownSeq: number) {
      return records.read(viewer, async (ctx) => {
        const row = await new WishQueries(ctx.tx).thread(ctx.spaceId, threadId);
        if (!row) return 'NOT_FOUND' as const;
        if (row.generationId !== generationId) return 'STALE_CONTEXT' as const;
        const queries = new DiaryQueries(ctx.tx);
        const seq = await queries.seq(threadId, generationId);
        if (knownSeq > seq) return 'STALE_CONTEXT' as const;
        return {
          seq,
          commits: await queries.deltasAfter(threadId, generationId, knownSeq),
          bindings: await queries.bindings(threadId),
        };
      });
    },

    createWish(caller: string, body: BodyOf<'createWish'>): Promise<Wish | Refusal> {
      const request = change('createWish', body, body.requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const row = await writes(ctx).insertWish({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            kind: body.kind ?? 'wish',
            name: body.name,
            link: body.link,
            note: body.note || null,
            want: body.want,
          });
          await ctx.changed(wishRef(row.id), 'create', request);
          return wishOut(ctx, row);
        },
        async (ctx, hit) => wishOut(ctx, (await writes(ctx).wish(ctx.spaceId, hit.recordId))!),
      );
    },

    editWish(caller: string, wishId: string, body: BodyOf<'editWish'>): Promise<Wish | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const wish = await w.lockWish(ctx.spaceId, wishId);
        if (!wish || wish.receivedAt) throw new Refused('NOT_FOUND');
        authorOnly(caller, wish);
        // An idea's hearts are the receiver's: its author sends none and leaves them (gift-ideas D2).
        if (wish.kind === 'idea' && body.want !== null) throw new Refused('VALIDATION_FAILED');
        if (wish.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
        const row = await w.updateWish(wish.id, {
          name: body.name,
          note: body.note || null,
          ...(wish.kind === 'wish' ? { want: body.want } : {}),
          ...editedLink(wish.link, body.link),
          revision: wish.revision + 1,
          updatedAt: new Date(),
        });
        await ctx.changed(wishRef(wish.id), 'edit');
        return wishOut(ctx, row);
      });
    },

    /** Only its author deletes a wish or idea; its thread goes with it (wish-threads D6). */
    deleteWish(caller: string, wishId: string, requestId: string): Promise<true | Refusal> {
      const request = change('deleteWish', { wishId }, requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const wish = await w.lockWish(ctx.spaceId, wishId);
          if (!wish || wish.receivedAt) throw new Refused('NOT_FOUND');
          authorOnly(caller, wish);
          await w.updateWish(wish.id, { deletedAt: new Date(), deletedBy: caller });
          await ctx.changed(wishRef(wish.id), 'delete', request);
          await deleteThreadOf(ctx, wish.id);
          return true as const;
        },
        async () => true as const,
      );
    },

    /**
     * The receiver's hearts on an idea of the partner (gift-ideas D2), an action: the
     * current value on the idea, unread for its author. Only the receiver of an idea still
     * on its list may; its author's edits never touch them.
     */
    setIdeaWant(
      caller: string,
      wishId: string,
      body: BodyOf<'setIdeaWant'>,
      now: Date,
    ): Promise<Wish | Refusal> {
      const request = action('setIdeaWant', { wishId, want: body.want }, body.requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const idea = await w.lockWish(ctx.spaceId, wishId);
          if (!idea || idea.receivedAt || idea.kind !== 'idea' || idea.authorId === caller)
            throw new Refused('NOT_FOUND');
          const row = await w.updateWish(idea.id, {
            want: body.want,
            wantSetBy: caller,
            wantSetAt: now,
          });
          await ctx.acted(wishRef(idea.id), 'set_want', request);
          return wishOut(ctx, row);
        },
        async (ctx) => {
          const row = await writes(ctx).wish(ctx.spaceId, wishId);
          if (!row || row.deletedAt) throw new Refused('NOT_FOUND');
          return wishOut(ctx, row);
        },
      );
    },

    /**
     * "收到了" by the receiver or "送出了" by the giver of a wish or idea (gift-ideas D3): under
     * the row's lock it leaves its list for the wall as a gift from the giver to the
     * receiver, made by the caller and dated the receiver's local day (D5). Whichever comes
     * first wins; the other, or the same once more, answers the gift already made.
     */
    toWall(
      caller: string,
      side: 'receive' | 'give',
      wishId: string,
      requestId: string,
      now: Date,
    ): Promise<{ giftId: string } | Refusal> {
      const route = side === 'receive' ? 'receiveWish' : 'giveWish';
      const request = action(route, { wishId }, requestId);
      const made = async (ctx: WriteContext) => {
        const gift = await writes(ctx).giftOf(ctx.spaceId, wishId);
        if (!gift) throw new Refused('NOT_FOUND');
        return { giftId: gift.id };
      };
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const wish = await w.lockWish(ctx.spaceId, wishId);
          if (!wish) throw new Refused('NOT_FOUND');
          const { receiverId, giverId } = partiesOf(wish, ctx);
          if ((side === 'receive' ? receiverId : giverId) !== caller)
            throw new Refused('NOT_FOUND');
          if (wish.receivedAt) return made(ctx);
          await w.updateWish(wish.id, { receivedAt: now, receivedBy: caller });
          await ctx.acted(wishRef(wish.id), side, request);
          // Last in the lock order: the thread's text stops here (wish-threads D3, D8).
          await w.lockThreadOf(wish.id);
          const gift = await w.insertGift({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            giverId,
            receiverId,
            wishId: wish.id,
            name: wish.name,
            ...copiedPreview(wish),
            status: 'revealed',
            revealedAt: now,
            revealedBy: caller,
            giftDate: await receiverDate(w, receiverId, caller, now),
          });
          await ctx.changed(giftRef(gift.id), 'create');
          return { giftId: gift.id };
        },
        made,
      );
    },

    /**
     * "记一份礼物" (gift-ideas D4): a gift off every list, given by the caller or received
     * from the partner, made by the caller. Its date is the one sent, else the receiver's
     * local day; an anniversary as the occasion comes checked and named by the caller.
     */
    recordGift(
      caller: string,
      body: Omit<BodyOf<'recordGift'>, 'anniversaryId'> & {
        anniversary: { id: string; name: string } | null;
      },
      now: Date,
    ): Promise<Gift | Refusal> {
      const { anniversary, ...asked } = body;
      const request = change(
        'recordGift',
        { ...asked, anniversaryId: anniversary?.id ?? null },
        body.requestId,
      );
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const given = body.direction === 'given';
          const receiverId = given ? ctx.partnerId : caller;
          const gift = await w.insertGift({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            giverId: given ? caller : ctx.partnerId,
            receiverId,
            wishId: null,
            name: body.name,
            link: body.link,
            status: 'revealed',
            revealedAt: now,
            revealedBy: caller,
            giftDate: body.date ?? (await receiverDate(w, receiverId, caller, now)),
            occasion: body.occasion,
            occasionAnniversaryId: anniversary?.id ?? null,
            occasionName: anniversary?.name ?? null,
          });
          await ctx.changed(giftRef(gift.id), 'create', request);
          return (await giftsOut(ctx, [gift]))[0]!;
        },
        async (ctx, hit) => {
          const gift = await writes(ctx).gift(ctx.spaceId, hit.recordId);
          if (!gift) throw new Refused('NOT_FOUND');
          return (await giftsOut(ctx, [gift]))[0]!;
        },
      );
    },

    editGift(caller: string, giftId: string, body: BodyOf<'editGift'>): Promise<Gift | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const gift = await w.lockGift(ctx.spaceId, giftId);
        if (!gift) throw new Refused('NOT_FOUND');
        authorOnly(caller, gift);
        if (gift.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
        const row = await w.updateGift(gift.id, {
          name: body.name,
          ...editedLink(gift.link, body.link),
          revision: gift.revision + 1,
          updatedAt: new Date(),
        });
        await ctx.changed(giftRef(gift.id), 'edit');
        return (await giftsOut(ctx, [row]))[0]!;
      });
    },

    /**
     * Only its author takes a gift off the wall. One that came from a wish or idea puts it
     * back on its list with its thread (gift-ideas D3): the author may be the other of the
     * two, who must not make the item's author's text vanish.
     */
    deleteGift(caller: string, giftId: string, requestId: string): Promise<true | Refusal> {
      const request = change('deleteGift', { giftId }, requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          // The item before the gift, the lock order every flow keeps.
          const before = await w.gift(ctx.spaceId, giftId);
          const item = before?.wishId ? await w.lockWish(ctx.spaceId, before.wishId) : null;
          const gift = await w.lockGift(ctx.spaceId, giftId);
          if (!gift) throw new Refused('NOT_FOUND');
          authorOnly(caller, gift);
          await w.updateGift(gift.id, { deletedAt: new Date(), deletedBy: caller });
          await ctx.changed(giftRef(gift.id), 'delete', request);
          if (item) await w.updateWish(item.id, { receivedAt: null, receivedBy: null });
          return true as const;
        },
        async () => true as const,
      );
    },

    /**
     * The giver's card (D3), on any gift of the wall, whoever put it there (gift-ideas D4);
     * unread for the receiver.
     */
    saveCard(
      caller: string,
      giftId: string,
      body: BodyOf<'saveGiftCard'>,
    ): Promise<Gift | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const gift = await w.lockGift(ctx.spaceId, giftId);
        if (!gift || gift.giverId !== caller) throw new Refused('NOT_FOUND');
        const card = await w.lockCard(gift.id);
        if (body.expectedRevision === null) {
          if (card) throw new Refused('RECORD_STALE');
          const created = await w.insertCard({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            giftId: gift.id,
            body: body.text,
          });
          await ctx.changed(cardRef(created.id), 'create');
        } else {
          if (!card || card.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
          await w.updateCard(card.id, {
            body: body.text,
            revision: card.revision + 1,
            updatedAt: new Date(),
          });
          await ctx.changed(cardRef(card.id), 'edit');
        }
        return (await giftsOut(ctx, [gift]))[0]!;
      });
    },

    /**
     * Either of the two changes a gift's date or occasion; each is an action (D5).
     * An anniversary as the occasion comes checked and named by the caller (anniversaries D4).
     */
    setGift(
      caller: string,
      giftId: string,
      set:
        | { kind: 'set_date'; date: string }
        | {
            kind: 'set_occasion';
            occasion: Gift['occasion'];
            anniversary: { id: string; name: string } | null;
          },
      requestId: string,
      now: Date,
    ): Promise<Gift | Refusal> {
      // The digest covers what was asked, not the name the anniversary has at the moment.
      const asked =
        set.kind === 'set_date'
          ? set
          : { kind: set.kind, occasion: set.occasion, anniversaryId: set.anniversary?.id ?? null };
      const request = action(set.kind, { giftId, set: asked }, requestId);
      const answer = async (ctx: WriteContext) => {
        const gift = await writes(ctx).gift(ctx.spaceId, giftId);
        if (!gift) throw new Refused('NOT_FOUND');
        return (await giftsOut(ctx, [gift]))[0]!;
      };
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const gift = await w.lockGift(ctx.spaceId, giftId);
          if (!gift) throw new Refused('NOT_FOUND');
          await w.updateGift(
            gift.id,
            set.kind === 'set_date'
              ? { giftDate: set.date, dateSetBy: caller, dateSetAt: now }
              : {
                  occasion: set.occasion,
                  occasionAnniversaryId: set.anniversary?.id ?? null,
                  occasionName: set.anniversary?.name ?? null,
                  occasionSetBy: caller,
                  occasionSetAt: now,
                },
          );
          await ctx.acted(giftRef(gift.id), set.kind, request);
          return answer(ctx);
        },
        answer,
      );
    },
  };
}

export type WishService = ReturnType<typeof createWishService>;
