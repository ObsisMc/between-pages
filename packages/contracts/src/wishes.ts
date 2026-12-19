import { z } from 'zod';
import { ClientBinding } from './diaries.ts';
import { RecordUnread, Stamp } from './space-records.ts';
import { UserSummary } from './users.ts';

// Wishes and gifts wire shapes (wishes-and-gifts ADR). A gift idea is a wish row of kind
// `idea`, written by its giver (gift-ideas D1). Nothing is private (gift-ideas D6): the
// fields of the removed preparation stay on the wire, always empty, so an app still open
// from before parses every answer (gift-ideas D7).

const Uuid = z.uuid();
const Timestamp = z.iso.datetime({ offset: true });
const Revision = z.number().int().positive();

export const WishName = z.string().trim().min(1).max(100);
/** Only http and https; shown as a preview the worker reads once (D7). */
export const WishLink = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .nullable();
const WishNote = z.string().trim().max(500).nullable();
/** How much it is wanted, shown as 1–5 hearts (D1). */
const Want = z.number().int().min(1).max(5).nullable();

/**
 * Actions of the feature (D6, space-records D4); the database accepts only these. `receive`
 * is the receiver's "收到了", `give` the giver's "送出了", `set_want` the receiver's hearts
 * on an idea (gift-ideas D2, D3). `reveal` is no longer made; gifts revealed before keep it.
 */
export const WishActionKind = z.enum(['receive', 'give', 'set_want']);
export const GiftActionKind = z.enum(['reveal', 'set_date', 'set_occasion']);
/** A wish of its author, or an idea of its author for the partner (gift-ideas D1). */
export const WishKind = z.enum(['wish', 'idea']).meta({ id: 'WishKind' });
export type WishKind = z.infer<typeof WishKind>;
/** The one action on a wish's thread: the partner wrote something new (wish-threads D5). */
export const WishThreadActionKind = z.enum(['wrote']);

/** Generic occasions of a gift (D5); the other kind of occasion is one anniversary (anniversaries D4). */
export const GiftOccasion = z
  .enum(['holiday', 'meeting', 'no_reason'])
  .meta({ id: 'GiftOccasion' });
export type GiftOccasion = z.infer<typeof GiftOccasion>;

/**
 * What the worker read from a link (D7): `pending` until it has tried, then `ready` with
 * whatever it found, each field possibly null. Null when there is no link. The image is an
 * https address on the original site; the server never stores the image.
 */
export const LinkPreview = z
  .object({
    state: z.enum(['pending', 'ready']),
    title: z.string().nullable(),
    site: z.string().nullable(),
    image: z.string().nullable(),
  })
  .nullable()
  .meta({ id: 'LinkPreview' });

/** `mark` goes back in a seen report once the record was on screen (space-records D8). */
const Unseen = { unread: RecordUnread, mark: z.number().int().nonnegative() };

/** A wish's thread (wish-threads D1, D5). */
export const WishThread = z.object({ id: Uuid, ...Unseen }).meta({ id: 'WishThread' });

export const Wish = z
  .object({
    id: Uuid,
    authorId: Uuid,
    name: z.string(),
    link: z.string().nullable(),
    note: z.string().nullable(),
    want: z.number().int().nullable(),
    /** A wish of its author, or an idea of its author for the partner (gift-ideas D1). */
    kind: WishKind,
    /** Who set an idea's hearts last, the receiver; null for a wish (gift-ideas D2). */
    wantSet: Stamp.nullable(),
    preview: LinkPreview,
    revision: Revision,
    createdAt: Timestamp,
    updatedAt: Timestamp,
    /** Always null: nothing is prepared in private any more (gift-ideas D6, D7). */
    preparingGiftId: Uuid.nullable(),
    /**
     * Null until either of the two wrote in it (wish-threads D1): one only opened leaves no
     * trace the partner could see.
     */
    thread: WishThread.nullable(),
    ...Unseen,
  })
  .meta({ id: 'Wish' });

export const GiftCard = z
  .object({ id: Uuid, text: z.string(), revision: Revision, updatedAt: Timestamp, ...Unseen })
  .meta({ id: 'GiftCard' });

export const Gift = z
  .object({
    id: Uuid,
    authorId: Uuid,
    giverId: Uuid,
    receiverId: Uuid,
    /** The wish or idea it came from; null for a gift recorded on the wall (gift-ideas D4). */
    wishId: Uuid.nullable(),
    name: z.string(),
    link: z.string().nullable(),
    preview: LinkPreview,
    /** Always `revealed` (gift-ideas D7); the enum stays for apps still open from before. */
    status: z.enum(['preparing', 'revealed']),
    /** Who put it on the wall and when: "收到了", "送出了" or "记一份礼物" (gift-ideas D3, D4). */
    revealed: Stamp.nullable(),
    /** The gift wall's date; the receiver's local day then unless someone changed it (D5). */
    date: z.iso.date().nullable(),
    dateSet: Stamp.nullable(),
    occasion: GiftOccasion.nullable(),
    /**
     * The anniversary it was given for, with its name when that was set (anniversaries D4);
     * the name stays after the anniversary is deleted. Never set together with `occasion`.
     */
    anniversary: z.object({ id: Uuid, name: z.string() }).nullable(),
    occasionSet: Stamp.nullable(),
    card: GiftCard.nullable(),
    /**
     * The thread of the wish it came from, read-only once on the wall, if either of the two
     * wrote in it (wish-threads D4).
     */
    thread: WishThread.nullable(),
    revision: Revision,
    createdAt: Timestamp,
    ...Unseen,
  })
  .meta({ id: 'Gift' });

/**
 * The partner deleted a record the caller had acted on (space-records D6). `prepared` is no
 * longer made (gift-ideas D7); the enum stays for apps still open from before.
 */
export const DeletionNote = z
  .object({
    type: z.enum(['wish', 'gift']),
    id: Uuid,
    name: z.string(),
    deleted: Stamp,
    acted: z.enum(['prepared', 'acted']),
    ...Unseen,
  })
  .meta({ id: 'DeletionNote' });

/**
 * The partner deleted a wish or gift whose thread the caller wrote in (wish-threads D6). Its
 * own list, apart from `notes`, so an app that predates threads still reads the answer.
 */
export const ThreadDeletionNote = z
  .object({ id: Uuid, name: z.string(), deleted: Stamp, ...Unseen })
  .meta({ id: 'ThreadDeletionNote' });

/**
 * Everything of the feature, the same for both but for whose is whose. `readOnly` once
 * unbound (space-records D5). `mine` and `theirs` hold wishes only, `ideasMine` the caller's
 * ideas for the partner and `ideasTheirs` the partner's for the caller (gift-ideas D7);
 * `preparing` is always empty; `wall` holds every gift, newest first.
 */
export const WishesResponse = z
  .object({
    me: UserSummary,
    partner: UserSummary,
    readOnly: z.boolean(),
    mine: z.array(Wish),
    theirs: z.array(Wish),
    ideasMine: z.array(Wish),
    ideasTheirs: z.array(Wish),
    preparing: z.array(Gift),
    wall: z.array(Gift),
    notes: z.array(DeletionNote),
    threadNotes: z.array(ThreadDeletionNote),
  })
  .meta({ id: 'WishesResponse' });

export const WishParams = z.object({ wishId: Uuid });
export const GiftParams = z.object({ giftId: Uuid });

const WishFields = { name: WishName, link: WishLink, note: WishNote, want: Want };

/** An idea's hearts are the receiver's (gift-ideas D2): its author sends none. */
export const CreateWishRequest = z
  .strictObject({ requestId: Uuid, kind: WishKind.optional(), ...WishFields })
  .refine((r) => r.kind !== 'idea' || r.want === null, 'an idea’s hearts are the receiver’s')
  .meta({ id: 'CreateWishRequest' });

/** For an idea `want` is null and leaves the receiver's hearts as they are (gift-ideas D2). */
export const EditWishRequest = z
  .strictObject({ expectedRevision: Revision, ...WishFields })
  .meta({ id: 'EditWishRequest' });

/** The receiver's hearts on an idea of the partner, or null to clear them (gift-ideas D2). */
export const SetWantRequest = z
  .strictObject({ requestId: Uuid, want: Want })
  .meta({ id: 'SetWantRequest' });

/** An action that only needs to be sent once (space-records D4). */
export const ActionRequest = z.strictObject({ requestId: Uuid }).meta({ id: 'ActionRequest' });

/**
 * "记一份礼物" on the wall (gift-ideas D4): `given` from the caller to the partner, `received`
 * the other way. The date defaults to the receiver's local day; at most one occasion.
 */
export const RecordGiftRequest = z
  .strictObject({
    requestId: Uuid,
    direction: z.enum(['given', 'received']),
    name: WishName,
    link: WishLink,
    date: z.iso.date().nullable(),
    occasion: GiftOccasion.nullable(),
    anniversaryId: Uuid.nullable(),
  })
  .refine((r) => r.occasion === null || r.anniversaryId === null, 'one occasion at most')
  .meta({ id: 'RecordGiftRequest' });

export const EditGiftRequest = z
  .strictObject({ expectedRevision: Revision, name: WishName, link: WishLink })
  .meta({ id: 'EditGiftRequest' });

/** `expectedRevision` is null to write the first card (D3). */
export const SaveCardRequest = z
  .strictObject({
    expectedRevision: Revision.nullable(),
    text: z.string().trim().min(1).max(1000),
  })
  .meta({ id: 'SaveCardRequest' });

export const SetGiftDateRequest = z
  .strictObject({ requestId: Uuid, date: z.iso.date() })
  .meta({ id: 'SetGiftDateRequest' });

/** A generic occasion, an anniversary of the space, or neither to clear it (anniversaries D4). */
export const SetGiftOccasionRequest = z
  .strictObject({
    requestId: Uuid,
    occasion: GiftOccasion.nullable(),
    anniversaryId: Uuid.nullable(),
  })
  .refine((r) => r.occasion === null || r.anniversaryId === null, 'one occasion at most')
  .meta({ id: 'SetGiftOccasionRequest' });

export const WishResponse = z.object({ wish: Wish }).meta({ id: 'WishResponse' });
export const GiftResponse = z.object({ gift: Gift }).meta({ id: 'GiftResponse' });
export const DeletedResponse = z
  .object({ deleted: z.literal(true) })
  .meta({ id: 'DeletedResponse' });

export const WishThreadParams = z.object({ threadId: Uuid });

export const OpenWishThreadResponse = z
  .object({ thread: WishThread })
  .meta({ id: 'OpenWishThreadResponse' });

/** The thread as it opens: the same state a shared page opens with (wish-threads D8). */
export const WishThreadStateResponse = z
  .object({
    thread: WishThread,
    /** Unbound: written again once the two bind again (D3). */
    readOnly: z.boolean(),
    /** On the gift wall: written no more, for good (D4). */
    closed: z.boolean(),
    /** The binding period this state was read in, null while unbound (shared-pages D4). */
    periodId: Uuid.nullable(),
    generationId: Uuid,
    seq: z.int().nonnegative(),
    state: z.base64(),
    bindings: z.array(ClientBinding),
  })
  .meta({ id: 'WishThreadStateResponse' });

/** "收到了" and "送出了" name the gift on the wall, the same one for both (gift-ideas D3). */
export const ReceiveWishResponse = z.object({ giftId: Uuid }).meta({ id: 'ReceiveWishResponse' });
