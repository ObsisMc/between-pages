import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { authorRuns, createDiaryDoc } from '@between-pages/collab';
import type { BodyOf, ResponseOf } from '@between-pages/contracts';
import { isoDateIn } from '@between-pages/time';
import {
  Refused,
  authorOnly,
  derivedRequest,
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

// Wishes and gifts (wishes-and-gifts ADR), written only through space-records. A gift in
// preparation, its card and the giver's "我在准备" are private to the giver (D2, space-records
// D9): the receiver's answers are built from rows `visibleTo` them, and the wisher's actions
// on a wish under preparation answer exactly as they would without it (invariant 2).

type Wish = ResponseOf<'createWish'>['wish'];
type Gift = ResponseOf<'prepareGift'>['gift'];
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

function wishBody(
  row: WishRow,
  unseen: Unseen,
  preparingGiftId: string | null,
  thread: Thread | null,
): Wish {
  return {
    id: row.id,
    authorId: row.authorId,
    name: row.name,
    link: row.link,
    note: row.note,
    want: row.want,
    preview: preview(row),
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    preparingGiftId,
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

/**
 * Gifts as the caller sees them. A gift on the wall shows the thread of the wish it came
 * from (wish-threads D4); one in preparation shows none, the wish's own is on the list.
 */
async function giftsOut(ctx: Present, rows: GiftRow[]): Promise<Gift[]> {
  const q = new WishQueries(ctx.tx);
  const cards = await q.cards(
    ctx.caller,
    rows.map((g) => g.id),
  );
  const cardOf = new Map(cards.map((c) => [c.giftId, c]));
  const threads = await q.threads(
    ctx.spaceId,
    rows.flatMap((g) => (g.status === 'revealed' && g.wishId ? [g.wishId] : [])),
  );
  const threadOf = new Map(threads.map((t) => [t.wishId, t]));
  const unseen = await ctx.unseen([
    ...rows.map((g) => giftRef(g.id)),
    ...cards.map((c) => cardRef(c.id)),
    ...threads.map((t) => threadRef(t.id)),
  ]);
  return rows.map((g) => {
    const thread = g.status === 'revealed' && g.wishId ? threadOf.get(g.wishId) : undefined;
    return giftBody(g, cardOf.get(g.id), thread ? threadBody(thread, unseen) : null, unseen);
  });
}

async function wishOut(ctx: Present, row: WishRow): Promise<Wish> {
  const [thread] = await new WishQueries(ctx.tx).threads(ctx.spaceId, [row.id]);
  const unseen = await ctx.unseen([wishRef(row.id), ...(thread ? [threadRef(thread.id)] : [])]);
  return wishBody(
    row,
    unseen.get(keyOf(wishRef(row.id)))!,
    null,
    thread ? threadBody(thread, unseen) : null,
  );
}

/**
 * A revealed gift's wall date (partner-local-dates D4): the receiver's local date, else the
 * revealer's, else UTC.
 */
const receiverDate = async (w: WishWrites, receiver: string, revealer: string, now: Date) =>
  isoDateIn(now.getTime(), (await w.timezoneOf(receiver)) ?? (await w.timezoneOf(revealer)));

const editedLink = (before: string | null, after: string | null) =>
  before === after ? {} : { link: after, ...unreadPreview };

export function createWishService(records: SpaceRecords) {
  const writes = (ctx: WriteContext) => new WishWrites(ctx.tx);

  /** Reveals a gift in preparation and its card in the caller's transaction (D4, space-records D9). */
  async function reveal(ctx: WriteContext, gift: GiftRow, now: Date) {
    const w = writes(ctx);
    const revealed = await w.updateGift(gift.id, {
      status: 'revealed',
      privateTo: null,
      revealedAt: now,
      revealedBy: ctx.caller,
      giftDate: await receiverDate(w, gift.receiverId, ctx.caller, now),
    });
    const card = await w.lockCard(gift.id);
    if (card) await w.updateCard(card.id, { privateTo: null });
    return revealed;
  }

  /**
   * Deletes a wish's thread with the wish or the gift it became (D6), under its document
   * lock, last in the lock order (D8); who wrote in it gets a deletion note.
   */
  async function deleteThreadOf(ctx: WriteContext, wishId: string) {
    const w = writes(ctx);
    const thread = await w.lockThreadOf(wishId);
    if (!thread) return;
    await w.deleteThread(thread.id, ctx.caller);
    await ctx.changed(threadRef(thread.id), 'delete', null);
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
        const [listed, preparing, wall, people] = await Promise.all([
          q.listedWishes(ctx.spaceId),
          q.preparing(caller, ctx.spaceId),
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
        const preparingFor = new Map(
          preparing.flatMap((g) => (g.wishId ? [[g.wishId, g.id] as const] : [])),
        );
        const wishOf = (w: WishRow) => {
          const thread = threadOf.get(w.id);
          return wishBody(
            w,
            unseen.get(keyOf(wishRef(w.id)))!,
            preparingFor.get(w.id) ?? null,
            thread ? threadBody(thread, unseen) : null,
          );
        };
        const notes = await ctx.deletionNotes(['wish', 'gift']);
        const names = await q.names(
          caller,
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
          mine: listed.filter((w) => w.authorId === caller).map(wishOf),
          theirs: listed.filter((w) => w.authorId !== caller).map(wishOf),
          preparing: await giftsOut(ctx, preparing),
          wall: await giftsOut(ctx, wall),
          notes: notes.sort(newestFirst).map((n) => ({
            type: n.ref.type as 'wish' | 'gift',
            id: n.ref.id,
            name: names.get(n.ref.id) ?? '',
            deleted: { by: n.deletedBy, at: n.deletedAt.toISOString() },
            acted: n.acted.has('prepare') ? ('prepared' as const) : ('acted' as const),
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
     * Every record holding something the caller has not seen (space-records D8): wishes,
     * gifts in preparation and on the wall, their cards, the threads of both (wish-threads
     * D5), and deletion notes.
     */
    async unreadItems(caller: string): Promise<UnreadItem[] | 'NOT_FOUND'> {
      const view = await this.view(caller);
      if (view === 'NOT_FOUND') return view;
      const gifts = [...view.preparing, ...view.wall];
      const item = (type: string, r: { id: string; unread: Unseen['unread']; mark: number }) =>
        r.unread === null ? [] : [{ type, id: r.id, mark: r.mark, unread: r.unread }];
      const wishes = [...view.mine, ...view.theirs];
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
            name: body.name,
            link: body.link,
            note: body.note || null,
            want: body.want,
          });
          await ctx.changed(wishRef(row.id), 'create', null, request);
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
        if (wish.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
        const row = await w.updateWish(wish.id, {
          name: body.name,
          note: body.note || null,
          want: body.want,
          ...editedLink(wish.link, body.link),
          revision: wish.revision + 1,
          updatedAt: new Date(),
        });
        await ctx.changed(wishRef(wish.id), 'edit', null);
        return wishOut(ctx, row);
      });
    },

    /**
     * Deleting a wish someone is preparing for turns that gift into a surprise off the list,
     * card kept (D2); the answer is the same either way.
     */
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
          const preparing = await w.preparingFor(wish.id);
          if (preparing) await w.updateGift(preparing.id, { wishId: null });
          const now = new Date();
          await w.updateWish(wish.id, { deletedAt: now, deletedBy: caller });
          await ctx.changed(wishRef(wish.id), 'delete', null, request);
          await deleteThreadOf(ctx, wish.id);
          return true as const;
        },
        async () => true as const,
      );
    },

    /**
     * "收到了" (D4): the partner's gift in preparation is revealed with its card, or, if none,
     * a gift from the partner goes on the wall. Either way the answer names a gift the
     * caller had never seen. On a wish already received it answers that wish's gift and
     * changes nothing: the giver's "揭晓" may have committed first (D4, 失败与恢复).
     */
    receiveWish(
      caller: string,
      wishId: string,
      requestId: string,
      now: Date,
    ): Promise<{ giftId: string } | Refusal> {
      const request = action('receiveWish', { wishId }, requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const wish = await w.lockWish(ctx.spaceId, wishId);
          if (!wish) throw new Refused('NOT_FOUND');
          authorOnly(caller, wish);
          if (wish.receivedAt) {
            const gift = await w.revealedFor(ctx.spaceId, wish.id);
            if (!gift || gift.deletedAt) throw new Refused('NOT_FOUND');
            return { giftId: gift.id };
          }
          await w.updateWish(wish.id, { receivedAt: now, receivedBy: caller });
          await ctx.acted(wishRef(wish.id), 'receive', null, request);
          const preparing = await w.preparingFor(wish.id);
          // Last in the lock order: the thread's text stops here (wish-threads D3, D8).
          await w.lockThreadOf(wish.id);
          if (preparing) {
            await reveal(ctx, preparing, now);
            await ctx.acted(
              giftRef(preparing.id),
              'reveal',
              null,
              derivedRequest(request, 'reveal'),
            );
            return { giftId: preparing.id };
          }
          const gift = await w.insertGift({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            giverId: ctx.partnerId,
            receiverId: caller,
            wishId: wish.id,
            name: wish.name,
            ...copiedPreview(wish),
            status: 'revealed',
            revealedAt: now,
            revealedBy: caller,
            giftDate: await receiverDate(w, caller, caller, now),
          });
          await ctx.changed(giftRef(gift.id), 'create', null);
          return { giftId: gift.id };
        },
        async (ctx) => ({ giftId: (await writes(ctx).revealedFor(ctx.spaceId, wishId))!.id }),
      );
    },

    /**
     * "我在准备" on a wish of the partner, or a surprise (D2). A wish has at most one gift in
     * preparation and only one possible giver, so preparing it again returns that gift.
     */
    prepareGift(caller: string, body: BodyOf<'prepareGift'>): Promise<Gift | Refusal> {
      const request = change('prepareGift', body, body.requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const base = {
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            privateTo: caller,
            giverId: caller,
            receiverId: ctx.partnerId,
            status: 'preparing' as const,
          };
          if (body.wishId === null) {
            const gift = await w.insertGift({
              ...base,
              wishId: null,
              name: body.name!,
              link: body.link ?? null,
            });
            await ctx.changed(giftRef(gift.id), 'create', caller, request);
            return (await giftsOut(ctx, [gift]))[0]!;
          }
          const wish = await w.lockWish(ctx.spaceId, body.wishId);
          if (!wish || wish.receivedAt || wish.authorId === caller) throw new Refused('NOT_FOUND');
          const existing = await w.preparingFor(wish.id);
          if (existing) return (await giftsOut(ctx, [existing]))[0]!;
          const gift = await w.insertGift({
            ...base,
            wishId: wish.id,
            name: wish.name,
            ...copiedPreview(wish),
          });
          await ctx.changed(giftRef(gift.id), 'create', caller, request);
          await ctx.acted(wishRef(wish.id), 'prepare', caller, derivedRequest(request, 'prepare'));
          return (await giftsOut(ctx, [gift]))[0]!;
        },
        async (ctx, hit) => {
          const gift = await writes(ctx).gift(caller, ctx.spaceId, hit.recordId);
          if (!gift) throw new Refused('NOT_FOUND');
          return (await giftsOut(ctx, [gift]))[0]!;
        },
      );
    },

    editGift(caller: string, giftId: string, body: BodyOf<'editGift'>): Promise<Gift | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const gift = await w.lockGift(caller, ctx.spaceId, giftId);
        if (!gift) throw new Refused('NOT_FOUND');
        authorOnly(caller, gift);
        if (gift.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
        const row = await w.updateGift(gift.id, {
          name: body.name,
          ...editedLink(gift.link, body.link),
          revision: gift.revision + 1,
          updatedAt: new Date(),
        });
        await ctx.changed(giftRef(gift.id), 'edit', gift.privateTo);
        return (await giftsOut(ctx, [row]))[0]!;
      });
    },

    /** For a gift in preparation this is "取消准备", which the receiver never learns of (D2). */
    deleteGift(caller: string, giftId: string, requestId: string): Promise<true | Refusal> {
      const request = change('deleteGift', { giftId }, requestId);
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const gift = await w.lockGift(caller, ctx.spaceId, giftId);
          if (!gift) throw new Refused('NOT_FOUND');
          authorOnly(caller, gift);
          if (gift.status === 'preparing' && gift.wishId)
            await ctx.acted(
              wishRef(gift.wishId),
              'unprepare',
              caller,
              derivedRequest(request, 'unprepare'),
            );
          await w.updateGift(gift.id, { deletedAt: new Date(), deletedBy: caller });
          await ctx.changed(giftRef(gift.id), 'delete', gift.privateTo, request);
          // Only a gift on the wall carries its wish's thread (D4, D6): cancelling a gift in
          // preparation leaves the thread of the listed wish untouched.
          if (gift.status === 'revealed' && gift.wishId) await deleteThreadOf(ctx, gift.wishId);
          return true as const;
        },
        async () => true as const,
      );
    },

    /** "揭晓" by the giver (D4); a gift already revealed answers as it is now. */
    revealGift(
      caller: string,
      giftId: string,
      requestId: string,
      now: Date,
    ): Promise<Gift | Refusal> {
      const request = action('revealGift', { giftId }, requestId);
      const answer = async (ctx: WriteContext) => {
        const gift = await writes(ctx).gift(caller, ctx.spaceId, giftId);
        if (!gift || gift.deletedAt) throw new Refused('NOT_FOUND');
        return (await giftsOut(ctx, [gift]))[0]!;
      };
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          // The wish before the gift, the lock order every flow keeps.
          const before = await w.gift(caller, ctx.spaceId, giftId);
          const wish = before?.wishId ? await w.lockWish(ctx.spaceId, before.wishId) : null;
          const gift = await w.lockGift(caller, ctx.spaceId, giftId);
          if (!gift || gift.giverId !== caller) throw new Refused('NOT_FOUND');
          if (gift.status === 'revealed') return answer(ctx);
          if (wish && gift.wishId === wish.id && !wish.receivedAt) {
            await w.updateWish(wish.id, { receivedAt: now, receivedBy: caller });
            await w.lockThreadOf(wish.id);
          }
          await reveal(ctx, gift, now);
          await ctx.acted(giftRef(gift.id), 'reveal', null, request);
          return answer(ctx);
        },
        answer,
      );
    },

    /** The giver's card (D3): private with its gift until the reveal. */
    saveCard(
      caller: string,
      giftId: string,
      body: BodyOf<'saveGiftCard'>,
    ): Promise<Gift | Refusal> {
      return records.write(caller, null, async (ctx) => {
        const w = writes(ctx);
        const gift = await w.lockGift(caller, ctx.spaceId, giftId);
        if (!gift || gift.giverId !== caller) throw new Refused('NOT_FOUND');
        const card = await w.lockCard(gift.id);
        if (body.expectedRevision === null) {
          if (card) throw new Refused('RECORD_STALE');
          const created = await w.insertCard({
            id: randomUUID(),
            spaceId: ctx.spaceId,
            authorId: caller,
            createdPeriodId: ctx.periodId,
            privateTo: gift.privateTo,
            giftId: gift.id,
            body: body.text,
          });
          await ctx.changed(cardRef(created.id), 'create', gift.privateTo);
        } else {
          if (!card || card.revision !== body.expectedRevision) throw new Refused('RECORD_STALE');
          await w.updateCard(card.id, {
            body: body.text,
            revision: card.revision + 1,
            updatedAt: new Date(),
          });
          await ctx.changed(cardRef(card.id), 'edit', card.privateTo);
        }
        return (await giftsOut(ctx, [gift]))[0]!;
      });
    },

    /**
     * Either of the two changes a revealed gift's date or occasion; each is an action (D5).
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
        const gift = await writes(ctx).gift(caller, ctx.spaceId, giftId);
        if (!gift) throw new Refused('NOT_FOUND');
        return (await giftsOut(ctx, [gift]))[0]!;
      };
      return records.write(
        caller,
        request,
        async (ctx) => {
          const w = writes(ctx);
          const gift = await w.lockGift(caller, ctx.spaceId, giftId);
          if (!gift || gift.status !== 'revealed') throw new Refused('NOT_FOUND');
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
          await ctx.acted(giftRef(gift.id), set.kind, null, request);
          return answer(ctx);
        },
        answer,
      );
    },
  };
}

export type WishService = ReturnType<typeof createWishService>;
