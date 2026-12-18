import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { documents, giftCards, gifts, users, wishThreads, wishes } from '../db/schema.ts';
import { visibleTo } from './space-records.ts';
import { insertSpaceDocument, lockSpaceDocument, type Tx } from './store.ts';
import { registerSpaceCopy } from './together.ts';

// SQL for wishes, gifts and cards (wishes-and-gifts ADR). Every read a caller's answer is
// built from filters private rows through `visibleTo` (space-records D9). The two lookups
// that do not, `preparingFor` and `preparingForAny`, decide what a wisher's action does to
// the giver's private gift and are never returned to the wisher.

export type WishRow = typeof wishes.$inferSelect;
export type GiftRow = typeof gifts.$inferSelect;
export type CardRow = typeof giftCards.$inferSelect;
export type ThreadRow = typeof wishThreads.$inferSelect;
/** A thread with what its document says of it (wish-threads D1, D8). */
export type ThreadDocument = ThreadRow & {
  generationId: string;
  version: number;
  /** The wish has left the list for the gift wall (D3, D4). */
  received: boolean;
};
export type Preview = { title: string | null; site: string | null; image: string | null };

const alive = (table: typeof wishes | typeof gifts | typeof giftCards | typeof wishThreads) =>
  isNull(table.deletedAt);

export class WishQueries {
  readonly tx: Tx;
  constructor(tx: Tx) {
    this.tx = tx;
  }

  /** Wishes still on either list: not deleted, not yet received. */
  listedWishes(spaceId: string): Promise<WishRow[]> {
    return this.tx
      .select()
      .from(wishes)
      .where(and(eq(wishes.spaceId, spaceId), alive(wishes), isNull(wishes.receivedAt)))
      .orderBy(sql`${wishes.want} desc nulls last`, desc(wishes.createdAt));
  }

  /** The viewer's own gifts in preparation. */
  preparing(viewer: string, spaceId: string): Promise<GiftRow[]> {
    return this.tx
      .select()
      .from(gifts)
      .where(
        and(
          eq(gifts.spaceId, spaceId),
          eq(gifts.status, 'preparing'),
          alive(gifts),
          visibleTo(gifts.privateTo, viewer),
        ),
      )
      .orderBy(desc(gifts.createdAt));
  }

  /** The gift wall (D5): every revealed gift, newest date first. */
  wall(spaceId: string): Promise<GiftRow[]> {
    return this.tx
      .select()
      .from(gifts)
      .where(and(eq(gifts.spaceId, spaceId), eq(gifts.status, 'revealed'), alive(gifts)))
      .orderBy(desc(gifts.giftDate), desc(gifts.revealedAt));
  }

  /** Revealed gifts given for one anniversary (anniversaries D5), newest date first. */
  forAnniversary(spaceId: string, anniversaryId: string): Promise<GiftRow[]> {
    return this.tx
      .select()
      .from(gifts)
      .where(
        and(
          eq(gifts.spaceId, spaceId),
          eq(gifts.status, 'revealed'),
          eq(gifts.occasionAnniversaryId, anniversaryId),
          alive(gifts),
        ),
      )
      .orderBy(desc(gifts.giftDate));
  }

  cards(viewer: string, giftIds: readonly string[]): Promise<CardRow[]> {
    if (!giftIds.length) return Promise.resolve([]);
    return this.tx
      .select()
      .from(giftCards)
      .where(
        and(
          inArray(giftCards.giftId, [...giftIds]),
          alive(giftCards),
          visibleTo(giftCards.privateTo, viewer),
        ),
      );
  }

  async wish(spaceId: string, id: string): Promise<WishRow | null> {
    const [row] = await this.tx
      .select()
      .from(wishes)
      .where(and(eq(wishes.spaceId, spaceId), eq(wishes.id, id)));
    return row ?? null;
  }

  async gift(viewer: string, spaceId: string, id: string): Promise<GiftRow | null> {
    const [row] = await this.tx
      .select()
      .from(gifts)
      .where(and(eq(gifts.spaceId, spaceId), eq(gifts.id, id), visibleTo(gifts.privateTo, viewer)));
    return row ?? null;
  }

  /** The gift a wish became on the wall, for answering "收到了" on a wish already received. */
  async revealedFor(spaceId: string, wishId: string): Promise<GiftRow | null> {
    const [row] = await this.tx
      .select()
      .from(gifts)
      .where(
        and(eq(gifts.spaceId, spaceId), eq(gifts.wishId, wishId), eq(gifts.status, 'revealed')),
      );
    return row ?? null;
  }

  /** Names of deleted records for deletion notes, keyed by ID. */
  async names(viewer: string, wishIds: string[], giftIds: string[]): Promise<Map<string, string>> {
    const rows = [
      ...(wishIds.length
        ? await this.tx
            .select({ id: wishes.id, name: wishes.name })
            .from(wishes)
            .where(inArray(wishes.id, wishIds))
        : []),
      ...(giftIds.length
        ? await this.tx
            .select({ id: gifts.id, name: gifts.name })
            .from(gifts)
            .where(and(inArray(gifts.id, giftIds), visibleTo(gifts.privateTo, viewer)))
        : []),
    ];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /**
   * The live threads of these wishes someone wrote in (wish-threads D1): a thread only
   * opened is listed for nobody, so opening one leaves the partner no trace.
   */
  async threads(spaceId: string, wishIds: readonly string[]): Promise<ThreadDocument[]> {
    if (!wishIds.length) return [];
    return this.threadDocuments(
      and(
        eq(wishThreads.spaceId, spaceId),
        inArray(wishThreads.wishId, [...wishIds]),
        gt(documents.version, 0),
      )!,
    );
  }

  /** One live thread of the space with its document; null when deleted or absent. */
  async thread(spaceId: string, id: string): Promise<ThreadDocument | null> {
    const [row] = await this.threadDocuments(
      and(eq(wishThreads.spaceId, spaceId), eq(wishThreads.id, id))!,
    );
    return row ?? null;
  }

  private async threadDocuments(where: ReturnType<typeof eq>): Promise<ThreadDocument[]> {
    const rows = await this.tx
      .select({
        thread: wishThreads,
        generationId: documents.generationId,
        version: documents.version,
        receivedAt: wishes.receivedAt,
      })
      .from(wishThreads)
      .innerJoin(documents, eq(documents.id, wishThreads.id))
      .innerJoin(wishes, eq(wishes.id, wishThreads.wishId))
      .where(and(where, alive(wishThreads)));
    return rows.map((r) => ({
      ...r.thread,
      generationId: r.generationId,
      version: r.version,
      received: r.receivedAt !== null,
    }));
  }

  /** Names of the wishes of deleted threads, for their deletion notes (D6), keyed by thread. */
  async threadNames(threadIds: readonly string[]): Promise<Map<string, string>> {
    if (!threadIds.length) return new Map();
    const rows = await this.tx
      .select({ id: wishThreads.id, name: wishes.name })
      .from(wishThreads)
      .innerJoin(wishes, eq(wishes.id, wishThreads.wishId))
      .where(inArray(wishThreads.id, [...threadIds]));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async people(ids: readonly string[]): Promise<{ id: string; displayName: string }[]> {
    return this.tx
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, [...ids]));
  }

  /** A person's local zone, for the wall date of a reveal (D5); null if never reported. */
  async timezoneOf(userId: string): Promise<string | null> {
    const [row] = await this.tx
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.id, userId));
    return row?.timezone ?? null;
  }
}

/**
 * Writes inside a space-records write. Rows are locked FOR UPDATE before their history is
 * appended; when a flow needs both, the wish is locked before the gift.
 */
export class WishWrites extends WishQueries {
  async lockWish(spaceId: string, id: string): Promise<WishRow | null> {
    const [row] = await this.tx
      .select()
      .from(wishes)
      .where(and(eq(wishes.spaceId, spaceId), eq(wishes.id, id), alive(wishes)))
      .for('update');
    return row ?? null;
  }

  async lockGift(viewer: string, spaceId: string, id: string): Promise<GiftRow | null> {
    const [row] = await this.tx
      .select()
      .from(gifts)
      .where(
        and(
          eq(gifts.spaceId, spaceId),
          eq(gifts.id, id),
          alive(gifts),
          visibleTo(gifts.privateTo, viewer),
        ),
      )
      .for('update');
    return row ?? null;
  }

  /** The gift being prepared for a wish, whoever prepares it; for the wisher's actions only. */
  async preparingFor(wishId: string): Promise<GiftRow | null> {
    const [row] = await this.tx
      .select()
      .from(gifts)
      .where(and(eq(gifts.wishId, wishId), eq(gifts.status, 'preparing'), alive(gifts)))
      .for('update');
    return row ?? null;
  }

  async lockCard(giftId: string): Promise<CardRow | null> {
    const [row] = await this.tx
      .select()
      .from(giftCards)
      .where(and(eq(giftCards.giftId, giftId), alive(giftCards)))
      .for('update');
    return row ?? null;
  }

  /**
   * The live thread of a wish under its document lock, taken after the wish and its gift
   * (wish-threads D8), so a commit of it lands before this flow or sees what it did.
   */
  async lockThreadOf(wishId: string): Promise<ThreadRow | null> {
    const row = await this.threadOfWish(wishId);
    if (!row) return null;
    await lockSpaceDocument(this.tx, row.id);
    return row;
  }

  /** The live thread of a wish, opened or written; the caller holds the wish's lock. */
  async threadOfWish(wishId: string): Promise<ThreadRow | null> {
    const [row] = await this.tx
      .select()
      .from(wishThreads)
      .where(and(eq(wishThreads.wishId, wishId), alive(wishThreads)));
    return row ?? null;
  }

  /** A wish's thread on a new document (D1, D8); the caller holds the wish's lock. */
  async insertThread(
    row: typeof wishThreads.$inferInsert & { generationId: string; baseline: Uint8Array },
  ): Promise<ThreadRow> {
    const { generationId, baseline, ...thread } = row;
    await insertSpaceDocument(this.tx, { id: thread.id, generationId, baseline });
    const [inserted] = await this.tx.insert(wishThreads).values(thread).returning();
    return inserted!;
  }

  async deleteThread(id: string, by: string): Promise<void> {
    await this.tx
      .update(wishThreads)
      .set({ deletedAt: new Date(), deletedBy: by })
      .where(eq(wishThreads.id, id));
  }

  async insertWish(row: typeof wishes.$inferInsert): Promise<WishRow> {
    const [inserted] = await this.tx.insert(wishes).values(row).returning();
    return inserted!;
  }

  async updateWish(id: string, set: Partial<typeof wishes.$inferInsert>): Promise<WishRow> {
    const [row] = await this.tx.update(wishes).set(set).where(eq(wishes.id, id)).returning();
    return row!;
  }

  async insertGift(row: typeof gifts.$inferInsert): Promise<GiftRow> {
    const [inserted] = await this.tx.insert(gifts).values(row).returning();
    return inserted!;
  }

  async updateGift(id: string, set: Partial<typeof gifts.$inferInsert>): Promise<GiftRow> {
    const [row] = await this.tx.update(gifts).set(set).where(eq(gifts.id, id)).returning();
    return row!;
  }

  async insertCard(row: typeof giftCards.$inferInsert): Promise<CardRow> {
    const [inserted] = await this.tx.insert(giftCards).values(row).returning();
    return inserted!;
  }

  async updateCard(id: string, set: Partial<typeof giftCards.$inferInsert>): Promise<CardRow> {
    const [row] = await this.tx.update(giftCards).set(set).where(eq(giftCards.id, id)).returning();
    return row!;
  }
}

// Link previews (D7): the worker takes links nobody has read yet and stores what it found,
// only if the link is still the one it read.
export type PendingLink = { table: 'wish' | 'gift'; id: string; link: string };

export function createPreviewStore(db: Db) {
  const pending = (table: typeof wishes | typeof gifts) =>
    db
      .select({ id: table.id, link: table.link })
      .from(table)
      .where(and(isNotNull(table.link), isNull(table.previewReadAt), alive(table)))
      .orderBy(table.createdAt)
      .limit(10);
  return {
    async pending(): Promise<PendingLink[]> {
      const [w, g] = await Promise.all([pending(wishes), pending(gifts)]);
      return [
        ...w.map((r) => ({ table: 'wish' as const, id: r.id, link: r.link! })),
        ...g.map((r) => ({ table: 'gift' as const, id: r.id, link: r.link! })),
      ];
    },

    /**
     * Writes the preview back, and in the same transaction queues the record's Google copy
     * with the record's own `private_to`: the preview's title and site are in the Doc
     * (google-copy-beyond-diaries D1, 技术设计).
     */
    async save(item: PendingLink, preview: Preview | null, at: Date): Promise<void> {
      const table = item.table === 'wish' ? wishes : gifts;
      await db.transaction(async (tx) => {
        const [saved] = await tx
          .update(table)
          .set({
            previewTitle: preview?.title ?? null,
            previewSite: preview?.site ?? null,
            previewImage: preview?.image ?? null,
            previewReadAt: at,
          })
          .where(and(eq(table.id, item.id), eq(table.link, item.link), isNull(table.previewReadAt)))
          .returning({ spaceId: table.spaceId, privateTo: table.privateTo });
        if (saved)
          await registerSpaceCopy(tx, {
            spaceId: saved.spaceId,
            recordType: item.table,
            recordId: item.id,
            privateTo: saved.privateTo,
          });
      });
    },
  };
}

export type PreviewStore = ReturnType<typeof createPreviewStore>;
