import { z } from 'zod';

// Personal diary wire shapes (kernel ADR D10). The internal commit version never appears
// here: clients address commits by (generationId, seq) and the random publicId (D2).

const Uuid = z.uuid();

// Intl also accepts UTC offsets such as "+08:00"; an offset is not a zone and drifts
// across daylight-saving changes, so only names are allowed.
function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    // RangeError is the only failure: the runtime does not know this zone name.
    return false;
  }
}

/** An IANA zone name such as `Asia/Shanghai`; decides which date "today" is (spec §4). */
export const TimeZone = z.string().max(64).refine(isTimeZone, 'must be an IANA time zone');

export const DiaryParams = z.object({ diaryId: Uuid });

export const OpenDiaryRequest = z
  .strictObject({
    timezone: TimeZone,
    /** A past date to open or back-fill; omitted means today in `timezone`. */
    date: z.iso.date().optional(),
  })
  .meta({ id: 'OpenDiaryRequest' });

/** Who owns a Yjs clientID in one diary; authors are derived from these (kernel D3). */
export const ClientBinding = z
  .object({ clientId: z.int().min(0).max(0xffffffff), userId: Uuid })
  .meta({ id: 'ClientBinding' });
export type ClientBinding = z.infer<typeof ClientBinding>;

/**
 * Visible characters `[clock, clock + length)` of one clientID and their writing round's key
 * (text-round-numbers D4): an integer that is equal within a round and grows with later
 * rounds, never a time or a displayed number. Clients number them with `numberRounds`.
 */
export const RoundRange = z
  .object({
    client: z.int().min(0).max(0xffffffff),
    clock: z.int().nonnegative(),
    length: z.int().positive(),
    key: z.int().nonnegative(),
  })
  .meta({ id: 'RoundRange' });
export type RoundRange = z.infer<typeof RoundRange>;

/** Every visible character's round key; optional, so a client without it shows no numbers. */
const rounds = z.array(RoundRange).optional();

export const DiaryState = z
  .object({
    diaryId: Uuid,
    diaryDate: z.iso.date(),
    ownerId: Uuid,
    generationId: Uuid,
    /** Commits since the generation's baseline (0 = baseline only). */
    seq: z.int().nonnegative(),
    /** The generation's committed Yjs state, base64. */
    state: z.base64(),
    bindings: z.array(ClientBinding),
    rounds,
  })
  .meta({ id: 'DiaryState' });

export const OpenDiaryResponse = z
  .object({ created: z.boolean(), diary: DiaryState })
  .meta({ id: 'OpenDiaryResponse' });

export const DiaryResponse = z.object({ diary: DiaryState }).meta({ id: 'DiaryResponse' });

/** Diaries dated before `before`; omitted means from the newest. */
export const DiaryListQuery = z.strictObject({ before: z.iso.date().optional() });

/** One card on the home page: the diary's date and the start of its text, as plain text. */
export const DiarySummary = z
  .object({
    diaryId: Uuid,
    diaryDate: z.iso.date(),
    /**
     * The text's first characters with whitespace runs folded to one space; empty for a
     * blank diary, null when its stored text fails verification (`VERSION_UNREADABLE`).
     */
    excerpt: z.string().nullable(),
    /** The last commit, or the creation time when nothing is written yet. */
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'DiarySummary' });

/** Newest date first; `nextBefore` asks for the following page, null on the last. */
export const DiaryListPage = z
  .object({ diaries: z.array(DiarySummary), nextBefore: z.iso.date().nullable() })
  .meta({ id: 'DiaryListPage' });

/** The result of one committed send batch; the same for its ACK and every later query. */
export const CommitReceipt = z
  .object({
    batchId: Uuid,
    operationIds: z.array(Uuid),
    generationId: Uuid,
    seq: z.int().positive(),
    publicId: Uuid,
    committedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'CommitReceipt' });
export type CommitReceipt = z.infer<typeof CommitReceipt>;

export const ReceiptQuery = z
  .strictObject({ batchId: Uuid.optional(), operationId: Uuid.optional() })
  .refine(
    (query) => (query.batchId === undefined) !== (query.operationId === undefined),
    'give exactly one of batchId and operationId',
  );

/** `receipt: null` means nothing with that ID is committed in this diary by the caller. */
export const ReceiptResponse = z
  .object({ receipt: CommitReceipt.nullable() })
  .meta({ id: 'ReceiptResponse' });

export const HistoryQuery = z.strictObject({ cursor: z.string().max(256).optional() });

/** One history list item (kernel D6), addressed by its representative commit. */
export const HistoryPoint = z
  .object({ publicId: Uuid, committedAt: z.iso.datetime({ offset: true }), authors: z.array(Uuid) })
  .meta({ id: 'HistoryPoint' });

/**
 * `nextPointInMs`: how long until the group being written becomes a point if nothing
 * joins it, so the client can fetch it then; null when no group is open. It is relative
 * because the device clock may differ from the server's.
 */
export const HistoryPage = z
  .object({
    points: z.array(HistoryPoint),
    nextCursor: z.string().nullable(),
    nextPointInMs: z.number().int().nonnegative().nullable(),
  })
  .meta({ id: 'HistoryPage' });

export const HistoryVersionParams = z.object({ diaryId: Uuid, publicId: Uuid });

/** A read-only historical text rendered by the server: author runs, no CRDT data (D6). */
export const HistoryVersion = z
  .object({
    publicId: Uuid,
    committedAt: z.iso.datetime({ offset: true }),
    /**
     * Split by author and writing round; `round` is the displayed number, `null` for a
     * small edit or when only one round is numbered (text-round-numbers D4).
     */
    runs: z.array(
      z.object({ author: Uuid, text: z.string(), round: z.int().positive().nullable().optional() }),
    ),
  })
  .meta({ id: 'HistoryVersion' });

// The partner's view of a shared diary (kernel D5, D10, D17). A shared diary is addressed
// by its epoch: the live one follows the owner's current text, a frozen one stays at the
// version it froze at. Everything here comes from the server's authorized-state reader.

export const ShareParams = z.object({ diaryId: Uuid, epochId: Uuid });

/** `live` while shared (the partner may write their own text); `frozen` read-only since sharing stopped. */
export const ShareState = z.enum(['live', 'frozen']);

/** One partner's diary as its recipient may open it: the epoch's baseline plus its authorized commits. */
export const SharedDiaryState = z
  .object({
    diaryId: Uuid,
    diaryDate: z.iso.date(),
    ownerId: Uuid,
    epochId: Uuid,
    share: ShareState,
    generationId: Uuid,
    /** Authorized commits since the epoch's baseline; no gap for private commits (D2). */
    seq: z.int().nonnegative(),
    /** The authorized Yjs state, base64. */
    state: z.base64(),
    bindings: z.array(ClientBinding),
    rounds,
  })
  .meta({ id: 'SharedDiaryState' });

export const SharedDiaryResponse = z
  .object({ diary: SharedDiaryState })
  .meta({ id: 'SharedDiaryResponse' });

/** The partner's shared diary on a list: its live share, or else its last frozen one. */
export const SharedDiarySummary = z
  .object({
    diaryId: Uuid,
    diaryDate: z.iso.date(),
    ownerId: Uuid,
    epochId: Uuid,
    share: ShareState,
    /** As `DiarySummary.excerpt`, from the authorized text. */
    excerpt: z.string().nullable(),
    /** The last authorized commit. */
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'SharedDiarySummary' });

export const SharedDiaryListPage = z
  .object({ diaries: z.array(SharedDiarySummary), nextBefore: z.iso.date().nullable() })
  .meta({ id: 'SharedDiaryListPage' });

export const CharacterParams = z.object({
  diaryId: Uuid,
  clientId: z.coerce.number().int().min(0).max(0xffffffff),
  clock: z.coerce.number().int().nonnegative(),
});

/** Which text view the character was seen in: the partner's epoch; omitted for the owner's own diary. */
export const CharacterQuery = z.strictObject({ epochId: Uuid.optional() });

/**
 * Who wrote one visible character and when (kernel D15, TIME-03). `writtenAt` is the
 * writer's clock, or the server's receipt time when that clock ran more than a minute
 * ahead, which `clockAdjusted` then says.
 */
export const CharacterInfo = z
  .object({
    author: Uuid,
    writtenAt: z.iso.datetime({ offset: true }),
    clockAdjusted: z.boolean(),
  })
  .meta({ id: 'CharacterInfo' });

/**
 * Characters `[from, to)` of one Yjs clientID, by clock (UTF-16 units, as Yjs counts):
 * read coverage follows character identity, not versions, so it survives reopening
 * (kernel D15).
 */
export const ReadRange = z
  .strictObject({
    clientId: z.int().min(0).max(0xffffffff),
    from: z.int().nonnegative(),
    to: z.int().positive(),
  })
  .refine((range) => range.from < range.to, '`from` must be before `to`')
  .meta({ id: 'ReadRange' });
export type ReadRange = z.infer<typeof ReadRange>;

/** What the caller has seen of a diary on a visible screen, from one device. */
export const ReportReadRequest = z
  .strictObject({ ranges: z.array(ReadRange).min(1).max(1000) })
  .meta({ id: 'ReportReadRequest' });

/** The caller's own read coverage of a diary, the union of every device's reports; never anyone else's. */
export const ReadRangesResponse = z
  .object({ ranges: z.array(ReadRange) })
  .meta({ id: 'ReadRangesResponse' });
