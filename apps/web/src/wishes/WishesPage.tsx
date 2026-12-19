import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronDown, Gift as GiftIcon, Plus } from 'lucide-react';
import type { GiftOccasion } from '@between-pages/contracts';
import { callApi } from '../api/client.ts';
import { Page, PageHeader } from '../shell/index.ts';
import {
  COPY_STAYS_NOTE,
  ReadOnlyNotice,
  StampText,
  UnreadJump,
  UnreadLabel,
  dayText,
  useRequestId,
  useSeen,
  useSeenReporter,
  type SeenTarget,
} from '../space-common/index.ts';
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  NativeSelect,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from '../ui/index.ts';
import { MarkdownText } from '../day-text/index.ts';
import { DraftList, useLeftDrafts, usePeople } from '../diary/index.ts';
import { MarkdownField } from '../markdown-field/index.ts';
import {
  useOccasions,
  useWishes,
  useWrite,
  wishesKey,
  type Gift,
  type Occasion,
  type Wish,
  type WishesView,
} from './queries.ts';
import { PastThread, THREAD_GOES_NOTE, WishThread, partnerWroteIn } from './WishThread.tsx';

// The wishes page (wishes-and-gifts ADR) by the way a gift goes (gift-ideas D9): "给 TA"
// holds what TA wants and what I mean to give TA, "给我" the other way round, each list on
// its own page of the spread; then the gift wall with its cards, date and occasion
// (wishes-and-gifts D3, D5) and "记一份礼物" (gift-ideas D4); and notes of records the
// partner deleted (space-records D6). Each wish or idea has a thread for the two to write
// in, following it to the wall (wish-threads ADR). The tabs are digital-paper-interface D3;
// every panel stays mounted, hidden while another shows, so a half-written card survives a
// switch, and a hidden record is not on screen, so it is never reported as seen.

const OCCASIONS: Record<GiftOccasion, string> = {
  holiday: '节日',
  meeting: '见面',
  no_reason: '没什么理由',
};

type Tab = 'toThem' | 'toMe' | 'wall';
/** Which of a flow's two lists: the wishes on the left page, the ideas on the right (D9). */
type Side = 'wishes' | 'ideas';
type Flow = Exclude<Tab, 'wall'>;

const elementId = (type: string, id: string) => `${type}-${id}`;

// A gift's occasion as one select value: a generic occasion, or `a:` and an anniversary ID.
const ANNIVERSARY = 'a:';
const occasionValue = (gift: Gift) =>
  gift.anniversary ? ANNIVERSARY + gift.anniversary.id : (gift.occasion ?? '');
/**
 * An anniversary still in the space shows its name now; a deleted one, the name the gift
 * kept (anniversaries D4).
 */
const occasionText = (gift: Gift, occasions: Occasion[]) =>
  gift.anniversary
    ? (occasions.find((o) => o.id === gift.anniversary!.id)?.label ?? gift.anniversary.name)
    : gift.occasion && OCCASIONS[gift.occasion];

const alertClass = 'rounded-xl bg-notice px-4 py-3 text-sm text-ink';

function Refusal({ text }: { text: string | null }) {
  return text ? (
    <p className={cn(alertClass, 'mt-3')} role="alert">
      {text}
    </p>
  ) : null;
}

function Hearts({
  value,
  onChange,
  disabled = false,
}: {
  value: number | null;
  onChange?: (want: number | null) => void;
  /** While one choice is being sent: a second would reuse its request ID (space-records D5). */
  disabled?: boolean;
}) {
  if (!onChange)
    return value ? (
      <span className="tracking-widest text-warm" role="img" aria-label={`想要程度 ${value}/5`}>
        {'♥'.repeat(value)}
      </span>
    ) : null;
  return (
    <span className="flex gap-1" role="group" aria-label="想要程度">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          className={cn(
            'min-h-0 cursor-pointer rounded-md border-0 bg-transparent p-1 text-xl leading-none',
            value !== null && n <= value ? 'text-warm' : 'text-line',
          )}
          aria-pressed={value === n}
          aria-label={`${n} 颗心`}
          disabled={disabled}
          onClick={() => onChange(value === n ? null : n)}
        >
          ♥
        </button>
      ))}
    </span>
  );
}

const hostOf = (link: string) => {
  try {
    return new URL(link).hostname;
  } catch {
    return link;
  }
};

/** The worker's preview, the image loaded from the shop without a referrer (D7, invariant 8). */
function LinkPreview({ link, preview }: { link: string | null; preview: Wish['preview'] }) {
  const [broken, setBroken] = useState(false);
  if (!link) return null;
  const title = preview?.title ?? preview?.site ?? hostOf(link);
  return (
    <a
      className="mt-3 flex max-w-md items-center gap-3 rounded-xl border border-line p-2 text-ink no-underline hover:bg-accent"
      href={link}
      target="_blank"
      rel="noopener noreferrer"
    >
      {preview?.image && !broken && (
        <img
          className="size-14 shrink-0 rounded-lg object-cover"
          src={preview.image}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      )}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm">{title}</span>
        <span className="text-xs text-ink-soft">{preview?.site ?? hostOf(link)}</span>
      </span>
    </a>
  );
}

type Fields = { name: string; link: string; note: string; want: number | null };
const blank: Fields = { name: '', link: '', note: '', want: null };

/** The fields of a wish, or of a gift idea, whose hearts only its receiver sets (D2). */
function WishForm({
  fields,
  onFields,
  submitText,
  withHearts,
  busy,
  onSubmit,
  cancel,
}: {
  fields: Fields;
  onFields: (fields: Fields) => void;
  submitText: string;
  withHearts: boolean;
  busy: boolean;
  onSubmit: () => void;
  cancel: ReactNode;
}) {
  const set = (patch: Partial<Fields>) => onFields({ ...fields, ...patch });
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Label>
        名称
        <Input
          value={fields.name}
          maxLength={100}
          required
          onChange={(e) => set({ name: e.target.value })}
        />
      </Label>
      <Label>
        链接
        <Input
          type="url"
          value={fields.link}
          placeholder="https://"
          onChange={(e) => set({ link: e.target.value })}
        />
      </Label>
      <MarkdownField
        label="备注"
        value={fields.note}
        maxLength={500}
        placeholder={withHearts ? '尺码、颜色、哪个牌子都行' : '为什么想送、打算什么时候送'}
        onChange={(note) => set({ note })}
      />
      {withHearts && <Hearts value={fields.want} onChange={(want) => set({ want })} />}
      <div className="flex justify-end gap-2">
        {cancel}
        <Button type="submit" disabled={busy || !fields.name.trim()}>
          {submitText}
        </Button>
      </div>
    </form>
  );
}

const wishBody = (f: Fields) => ({
  name: f.name.trim(),
  link: f.link.trim() || null,
  note: f.note.trim() || null,
  want: f.want,
});

/** One record's element: an anchor for the unread jump, reported as seen once on screen. */
function Record({
  type,
  record,
  report,
  className,
  mark,
  children,
}: {
  type: SeenTarget['type'];
  record: { id: string; unread: Wish['unread']; mark: number };
  report: (target: SeenTarget) => void;
  className: string;
  /** What stands on the record's left: a picture or its gift mark, on every screen (D9). */
  mark: ReactNode;
  children: ReactNode;
}) {
  const ref = useSeen(record.unread ? { type, id: record.id, mark: record.mark } : null, report);
  return (
    <li
      id={elementId(type, record.id)}
      ref={ref}
      className={cn('flex gap-4 border-b border-line py-6', className)}
    >
      {mark}
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

/** Small buttons on a record. */
function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>;
}

/**
 * Who receives a wish or an idea: a wish's author, an idea's author's partner (gift-ideas
 * D1). The receiver says "收到了", the giver "送出了" (D3).
 */
const receiverOf = (item: Wish, view: WishesView) =>
  item.kind === 'wish'
    ? item.authorId
    : item.authorId === view.me.id
      ? view.partner.id
      : view.me.id;

/**
 * An item's hearts: a wish's are its author's; an idea's are its receiver's to set, and its
 * author sees who set them (gift-ideas D2).
 */
function ItemHearts({ item, view }: { item: Wish; view: WishesView }) {
  const write = useWrite();
  // A tap whose answer never came keeps its request ID to send the same hearts again; other
  // hearts are another request, which the server would refuse under that ID.
  const unanswered = useRef<{ requestId: string; want: Wish['want'] } | null>(null);
  if (item.kind === 'wish')
    return item.want !== null ? (
      <p className="mt-1 text-sm">
        <Hearts value={item.want} />
      </p>
    ) : null;
  const partner = view.partner.displayName;
  if (item.authorId === view.me.id)
    return (
      <p className="mt-1 text-sm text-ink-soft">
        {item.want !== null ? (
          <>
            {partner} 点了 <Hearts value={item.want} />
          </>
        ) : (
          `${partner} 还没点心`
        )}
      </p>
    );
  if (view.readOnly)
    return (
      <p className="mt-1 text-sm">
        <Hearts value={item.want} />
      </p>
    );
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
      有多想要
      <Hearts
        value={item.want}
        disabled={write.busy}
        onChange={(want) => {
          const requestId =
            unanswered.current?.want === want ? unanswered.current.requestId : crypto.randomUUID();
          unanswered.current = { requestId, want };
          void write
            .run(() =>
              callApi('setIdeaWant', {
                params: { wishId: item.id },
                body: { requestId, want },
              }),
            )
            .then((ok) => {
              if (ok) unanswered.current = null;
            });
        }}
      />
      <Refusal text={write.error} />
    </div>
  );
}

/** A note's first line, the rest one tap away (D9). */
function ItemNote({ note }: { note: string | null }) {
  const [whole, setWhole] = useState(false);
  if (!note) return null;
  const [first, ...rest] = note.split('\n');
  const more = rest.some((line) => line.trim());
  return (
    <div className="mt-1 flex items-start gap-2 text-sm text-ink-soft">
      <MarkdownText text={whole ? note : first!} className="min-w-0" />
      {more && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto p-0 text-ink-soft underline"
          onClick={() => setWhole(!whole)}
        >
          {whole ? '收起' : '展开'}
        </Button>
      )}
    </div>
  );
}

/** A listed item's link: its picture sits on the left (D9), so only the words here. */
function ItemLink({ link, preview }: { link: string | null; preview: Wish['preview'] }) {
  if (!link) return null;
  const site = preview?.site ?? hostOf(link);
  const title = preview?.title ?? site;
  return (
    <a
      className="mt-1 flex max-w-full gap-2 text-sm no-underline"
      href={link}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className="truncate text-warm underline underline-offset-4">{title}</span>
      {title !== site && <span className="shrink-0 text-ink-soft">{site}</span>}
    </a>
  );
}

const markBox = 'size-12 shrink-0 rounded-xl sm:size-16';

/**
 * The gift mark on a record's left, in the ink of the list's author so the two lists tell
 * apart without an edge (D9); a wall gift, or an unknown author, keeps the warm one.
 */
function GiftMark({ slot }: { slot?: number | undefined }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        markBox,
        'flex items-center justify-center [&_svg]:size-5 sm:[&_svg]:size-6',
        slot === 1
          ? 'bg-author-1/10 text-author-1'
          : slot === 2
            ? 'bg-author-2/10 text-author-2'
            : 'bg-accent text-warm',
      )}
    >
      <GiftIcon />
    </span>
  );
}

/** An item's link picture when there is one, else its gift mark (D9). */
function ItemMark({ item, slot }: { item: Wish; slot: number | undefined }) {
  const [broken, setBroken] = useState(false);
  if (!item.link || !item.preview?.image || broken) return <GiftMark slot={slot} />;
  return (
    <a href={item.link} target="_blank" rel="noopener noreferrer" className="shrink-0">
      <img
        className={cn(markBox, 'object-cover')}
        src={item.preview.image}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    </a>
  );
}

/**
 * A wish or a gift idea on a list: its author edits and deletes it; its receiver says
 * "收到了" and its giver "送出了", either one putting it on the wall (gift-ideas D3).
 */
function Item({
  item,
  slot,
  view,
  report,
}: {
  item: Wish;
  /** Its author's slot, for the ink of its mark. */
  slot: number | undefined;
  view: WishesView;
  report: (t: SeenTarget) => void;
}) {
  const [editing, setEditing] = useState<Fields | null>(null);
  const write = useWrite();
  const [deleteId, renewDelete] = useRequestId();
  const [wallId, renewWall] = useRequestId();
  const mine = item.authorId === view.me.id;
  const receiving = receiverOf(item, view) === view.me.id;
  const noun = item.kind === 'wish' ? '心愿' : '想送的';
  return (
    <Record
      type="wish"
      record={item}
      report={report}
      className={item.kind}
      mark={<ItemMark key={item.preview?.image} item={item} slot={slot} />}
    >
      {editing ? (
        <WishForm
          fields={editing}
          onFields={setEditing}
          submitText="保存"
          withHearts={item.kind === 'wish'}
          busy={write.busy}
          cancel={
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
              取消
            </Button>
          }
          onSubmit={() =>
            void write
              .run(() =>
                callApi('editWish', {
                  params: { wishId: item.id },
                  body: {
                    expectedRevision: item.revision,
                    ...wishBody(editing),
                    // An idea's hearts are its receiver's; the author sends none (D2).
                    want: item.kind === 'wish' ? editing.want : null,
                  },
                }),
              )
              .then((ok) => ok && setEditing(null))
          }
        />
      ) : (
        <div>
          <p className="font-serif text-xl">
            {item.name} <UnreadLabel unread={item.unread} />
          </p>
          <ItemHearts item={item} view={view} />
          <ItemNote note={item.note} />
          <ItemLink link={item.link} preview={item.preview} />
          {!view.readOnly && (
            <Actions>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={write.busy}
                onClick={() =>
                  void write
                    .run(() =>
                      callApi(receiving ? 'receiveWish' : 'giveWish', {
                        params: { wishId: item.id },
                        body: { requestId: wallId },
                      }),
                    )
                    .then((ok) => ok && renewWall())
                }
              >
                {receiving ? '收到了' : '送出了'}
              </Button>
              {mine && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setEditing({
                        name: item.name,
                        link: item.link ?? '',
                        note: item.note ?? '',
                        want: item.want,
                      })
                    }
                  >
                    编辑
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={write.busy}
                    onClick={() =>
                      void partnerWroteIn(item.thread, view.partner.id).then(
                        (wrote) =>
                          window.confirm(
                            `删除${noun}"${item.name}"？${wrote ? THREAD_GOES_NOTE : ''}${COPY_STAYS_NOTE}`,
                          ) &&
                          void write
                            .run(() =>
                              callApi('deleteWish', {
                                params: { wishId: item.id },
                                body: { requestId: deleteId },
                              }),
                            )
                            .then((ok) => ok && renewDelete()),
                      )
                    }
                  >
                    删除
                  </Button>
                </>
              )}
            </Actions>
          )}
          <WishThread
            me={view.me.id}
            wishId={item.id}
            thread={item.thread}
            readOnly={view.readOnly}
            report={report}
          />
        </div>
      )}
      <Refusal text={write.error} />
    </Record>
  );
}

const BACK_TO_LIST_NOTE = '它会带着留言回到原来的清单上。';

const cardClass =
  'mt-3 border-l-2 border-warm pl-4 font-serif leading-relaxed whitespace-pre-wrap text-ink';

function CardEditor({
  gift,
  readOnly,
  showCard = true,
}: {
  gift: Gift;
  readOnly: boolean;
  showCard?: boolean;
}) {
  const [text, setText] = useState(gift.card?.text ?? '');
  const [open, setOpen] = useState(false);
  const write = useWrite();
  if (readOnly || !open)
    return (
      <>
        {showCard && gift.card && (
          <blockquote className={cardClass}>
            <MarkdownText text={gift.card.text} />
          </blockquote>
        )}
        {!readOnly && (
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            {gift.card ? '改卡片' : '写卡片'}
          </Button>
        )}
      </>
    );
  return (
    <form
      className="mt-3 grid w-full gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void write
          .run(() =>
            callApi('saveGiftCard', {
              params: { giftId: gift.id },
              body: { expectedRevision: gift.card?.revision ?? null, text: text.trim() },
            }),
          )
          .then((ok) => ok && setOpen(false));
      }}
    >
      <MarkdownField label="卡片" value={text} maxLength={1000} onChange={setText} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!text.trim() || write.busy}>
          保存卡片
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          取消
        </Button>
      </div>
      <Refusal text={write.error} />
    </form>
  );
}

/** A card is a record of its own (D3), seen on its own. */
function WallCard({
  card,
  report,
}: {
  card: NonNullable<Gift['card']>;
  report: (t: SeenTarget) => void;
}) {
  const ref = useSeen(
    card.unread ? { type: 'gift_card', id: card.id, mark: card.mark } : null,
    report,
  );
  return (
    <blockquote ref={ref} className={cardClass}>
      <MarkdownText text={card.text} />
      <UnreadLabel unread={card.unread} />
    </blockquote>
  );
}

function WallGift({
  gift,
  view,
  report,
}: {
  gift: Gift;
  view: WishesView;
  report: (t: SeenTarget) => void;
}) {
  const write = useWrite();
  const [dateId, renewDate] = useRequestId();
  const [occasionId, renewOccasion] = useRequestId();
  const [deleteId, renewDelete] = useRequestId();
  const occasions = useOccasions().data ?? [];
  const nameOf = (id: string) => (id === view.me.id ? '我' : view.partner.displayName);
  const fromMe = gift.giverId === view.me.id;
  const fresh = gift.unread === 'acted';
  const occasion = occasionText(gift, occasions);
  const linked = gift.anniversary && occasions.some((o) => o.id === gift.anniversary!.id);
  return (
    <Record type="gift" record={gift} report={report} className="gift" mark={<GiftMark />}>
      <p className="font-serif text-xl">
        {gift.name} <UnreadLabel unread={gift.unread} />
      </p>
      <p className="gift-meta mt-1 text-sm text-ink-soft">
        {fromMe ? `我送给 ${view.partner.displayName}` : `${view.partner.displayName} 送给我`}
        {gift.date && ` · ${gift.date}`}
        {occasion && ' · '}
        {linked ? (
          <Link
            to={`/anniversaries/${gift.anniversary!.id}`}
            className="text-warm underline underline-offset-4"
          >
            {occasion}
          </Link>
        ) : (
          occasion
        )}
      </p>
      <LinkPreview link={gift.link} preview={gift.preview} />
      {gift.card && <WallCard card={gift.card} report={report} />}
      {gift.thread && <PastThread me={view.me.id} thread={gift.thread} report={report} />}
      {(gift.revealed || gift.dateSet || gift.occasionSet) && (
        <p className="mt-2">
          {gift.revealed && (
            <StampText
              name={nameOf(gift.revealed.by)}
              verb="放上了礼物墙"
              at={gift.revealed.at}
              fresh={fresh}
            />
          )}
          {gift.dateSet && (
            <StampText
              name={nameOf(gift.dateSet.by)}
              verb="改了日期"
              at={gift.dateSet.at}
              fresh={fresh}
            />
          )}
          {gift.occasionSet && (
            <StampText
              name={nameOf(gift.occasionSet.by)}
              verb="改了场合"
              at={gift.occasionSet.at}
              fresh={fresh}
            />
          )}
        </p>
      )}
      {!view.readOnly && (
        <Collapsible className="mt-3">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="group text-ink-soft">
              修改
              <ChevronDown
                aria-hidden="true"
                className="transition-transform group-data-[state=open]:rotate-180"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-3 grid gap-4 rounded-xl border border-line p-4">
            <div className="flex flex-wrap items-end gap-4">
              <Label>
                日期
                <Input
                  type="date"
                  value={gift.date ?? ''}
                  onChange={(e) =>
                    e.target.value &&
                    void write
                      .run(() =>
                        callApi('setGiftDate', {
                          params: { giftId: gift.id },
                          body: { requestId: dateId, date: e.target.value },
                        }),
                      )
                      .then((ok) => ok && renewDate())
                  }
                />
              </Label>
              <Label>
                场合
                <NativeSelect
                  value={occasionValue(gift)}
                  onChange={(e) => {
                    const value = e.target.value;
                    const anniversary = value.startsWith(ANNIVERSARY);
                    void write
                      .run(() =>
                        callApi('setGiftOccasion', {
                          params: { giftId: gift.id },
                          body: {
                            requestId: occasionId,
                            occasion: anniversary ? null : ((value || null) as GiftOccasion | null),
                            anniversaryId: anniversary ? value.slice(ANNIVERSARY.length) : null,
                          },
                        }),
                      )
                      .then((ok) => ok && renewOccasion());
                  }}
                >
                  <option value="">未选</option>
                  <OccasionOptions gifts={[gift]} occasions={occasions} />
                </NativeSelect>
              </Label>
            </div>
            {(fromMe || gift.authorId === view.me.id) && (
              <div className="flex flex-wrap gap-2">
                {fromMe && <CardEditor gift={gift} readOnly={false} showCard={false} />}
                {gift.authorId === view.me.id && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={write.busy}
                    onClick={() =>
                      // A gift off a list goes back to it with its thread (gift-ideas D3).
                      window.confirm(
                        `从礼物墙删除"${gift.name}"？${gift.wishId ? BACK_TO_LIST_NOTE : ''}${COPY_STAYS_NOTE}`,
                      ) &&
                      void write
                        .run(() =>
                          callApi('deleteGift', {
                            params: { giftId: gift.id },
                            body: { requestId: deleteId },
                          }),
                        )
                        .then((ok) => ok && renewDelete())
                    }
                  >
                    删除
                  </Button>
                )}
              </div>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
      <Refusal text={write.error} />
    </Record>
  );
}

/**
 * A form in a dialog that closes once sent; what was typed stays when it is closed unsent,
 * and a refusal keeps it open with the reason.
 */
function FormDialog({
  trigger,
  title,
  description,
  submitText,
  withHearts,
  send,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  submitText: string;
  withHearts: boolean;
  send: (fields: Fields, requestId: string) => Promise<unknown>;
}) {
  const write = useWrite();
  const [requestId, renew] = useRequestId();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState(blank);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent {...(description ? {} : { 'aria-describedby': undefined })}>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
        <WishForm
          fields={fields}
          onFields={setFields}
          submitText={submitText}
          withHearts={withHearts}
          busy={write.busy}
          cancel={
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                取消
              </Button>
            </DialogClose>
          }
          onSubmit={() =>
            void write
              .run(() => send(fields, requestId))
              .then((ok) => ok && (renew(), setFields(blank), setOpen(false)))
          }
        />
        {write.error && (
          <p className={alertClass} role="alert">
            {write.error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Generic occasions, the space's anniversaries, and deleted ones these gifts still name, by
 * the name they kept.
 */
function OccasionOptions({ gifts, occasions }: { gifts: Gift[]; occasions: Occasion[] }) {
  const kept = new Map<string, string>();
  for (const g of gifts)
    if (g.anniversary && !occasions.some((o) => o.id === g.anniversary!.id))
      kept.set(g.anniversary.id, g.anniversary.name);
  return (
    <>
      {Object.entries(OCCASIONS).map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
      {[...occasions, ...[...kept].map(([id, label]) => ({ id, label }))].map((o) => (
        <option key={o.id} value={ANNIVERSARY + o.id}>
          {o.label}
        </option>
      ))}
    </>
  );
}

type Giver = 'all' | 'me' | 'partner';

type Direction = 'given' | 'received';
const blankRecord = { direction: 'given' as Direction, name: '', link: '', date: '', occasion: '' };

/**
 * "记一份礼物": a gift off the lists, given or received, by either of the two; its recorder
 * is its author (gift-ideas D4). An empty date is the receiver's local date (D5).
 */
function RecordGift({ view }: { view: WishesView }) {
  const occasions = useOccasions().data ?? [];
  const write = useWrite();
  const [requestId, renew] = useRequestId();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState(blankRecord);
  const set = (patch: Partial<typeof blankRecord>) => setFields({ ...fields, ...patch });
  const partner = view.partner.displayName;
  const send = () => {
    const anniversary = fields.occasion.startsWith(ANNIVERSARY);
    return callApi('recordGift', {
      body: {
        requestId,
        direction: fields.direction,
        name: fields.name.trim(),
        link: fields.link.trim() || null,
        date: fields.date || null,
        occasion: anniversary ? null : ((fields.occasion || null) as GiftOccasion | null),
        anniversaryId: anniversary ? fields.occasion.slice(ANNIVERSARY.length) : null,
      },
    });
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Plus aria-hidden="true" />
          记一份礼物
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>记一份礼物</DialogTitle>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void write
              .run(send)
              .then((ok) => ok && (renew(), setFields(blankRecord), setOpen(false)));
          }}
        >
          <ToggleGroup
            type="single"
            aria-label="谁送给谁"
            value={fields.direction}
            onValueChange={(value) => value && set({ direction: value as Direction })}
          >
            <ToggleGroupItem value="given">我送给 {partner}</ToggleGroupItem>
            <ToggleGroupItem value="received">{partner} 送给我</ToggleGroupItem>
          </ToggleGroup>
          <Label>
            名称
            <Input
              value={fields.name}
              maxLength={100}
              required
              onChange={(e) => set({ name: e.target.value })}
            />
          </Label>
          <Label>
            链接
            <Input
              type="url"
              value={fields.link}
              placeholder="https://"
              onChange={(e) => set({ link: e.target.value })}
            />
          </Label>
          <div className="flex flex-wrap items-end gap-4">
            <Label>
              日期
              <Input
                type="date"
                value={fields.date}
                onChange={(e) => set({ date: e.target.value })}
              />
            </Label>
            <Label>
              场合
              <NativeSelect
                value={fields.occasion}
                onChange={(e) => set({ occasion: e.target.value })}
              >
                <option value="">未选</option>
                <OccasionOptions gifts={[]} occasions={occasions} />
              </NativeSelect>
            </Label>
          </div>
          <p className="text-xs text-ink-soft">日期不填就是收礼那边的今天。</p>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                取消
              </Button>
            </DialogClose>
            <Button type="submit" disabled={write.busy || !fields.name.trim()}>
              记下
            </Button>
          </div>
        </form>
        {write.error && (
          <p className={alertClass} role="alert">
            {write.error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Wall({ view, report }: { view: WishesView; report: (t: SeenTarget) => void }) {
  const occasions = useOccasions().data ?? [];
  const [occasion, setOccasion] = useState<string>('all');
  const [giver, setGiver] = useState<Giver>('all');
  const shown = view.wall.filter(
    (g) =>
      (occasion === 'all' ||
        (occasion === 'none'
          ? g.occasion === null && g.anniversary === null
          : occasionValue(g) === occasion)) &&
      (giver === 'all' || (giver === 'me') === (g.giverId === view.me.id)),
  );
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-x-6 gap-y-3">
        {!view.readOnly && <RecordGift view={view} />}
        <ToggleGroup
          type="single"
          aria-label="谁送的"
          value={giver}
          // A single toggle group turns its item off on a second click; one stays chosen.
          onValueChange={(value) => value && setGiver(value as Giver)}
        >
          <ToggleGroupItem value="all">全部</ToggleGroupItem>
          <ToggleGroupItem value="me">我送的</ToggleGroupItem>
          <ToggleGroupItem value="partner">TA 送的</ToggleGroupItem>
        </ToggleGroup>
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          场合
          <NativeSelect
            className="h-9 w-auto"
            value={occasion}
            onChange={(e) => setOccasion(e.target.value)}
          >
            <option value="all">全部</option>
            <OccasionOptions gifts={view.wall} occasions={occasions} />
            <option value="none">未选</option>
          </NativeSelect>
        </label>
      </div>
      {shown.length ? (
        <ul>
          {shown.map((g) => (
            <WallGift key={g.id} gift={g} view={view} report={report} />
          ))}
        </ul>
      ) : (
        <p className="py-6 text-ink-soft">还没有礼物</p>
      )}
    </>
  );
}

function Note({
  note,
  view,
  report,
}: {
  note: WishesView['notes'][number];
  view: WishesView;
  report: (t: SeenTarget) => void;
}) {
  const ref = useSeen(
    note.unread ? { type: note.type, id: note.id, mark: note.mark } : null,
    report,
  );
  return (
    <li
      id={elementId('note', note.id)}
      ref={ref}
      className="rounded-xl bg-accent px-4 py-3 text-sm"
    >
      {view.partner.displayName} 删了"{note.name}"（你动过）· {dayText(note.deleted.at)}{' '}
      <UnreadLabel unread={note.unread ? 'new' : null} />
    </li>
  );
}

/** A thread deleted with its wish or wall gift after the viewer wrote in it (D6). */
function ThreadNote({
  note,
  view,
  report,
}: {
  note: WishesView['threadNotes'][number];
  view: WishesView;
  report: (t: SeenTarget) => void;
}) {
  const ref = useSeen(
    note.unread ? { type: 'wish_thread', id: note.id, mark: note.mark } : null,
    report,
  );
  return (
    <li
      id={elementId('note', note.id)}
      ref={ref}
      className="rounded-xl bg-accent px-4 py-3 text-sm"
    >
      {view.partner.displayName} 删了"{note.name}"（你留过言）· {dayText(note.deleted.at)}{' '}
      <UnreadLabel unread={note.unread ? 'new' : null} />
    </li>
  );
}

function TabDot({ on }: { on: boolean }) {
  return on ? (
    <span className="size-1.5 rounded-full bg-warm" role="img" aria-label="有新内容" />
  ) : null;
}

/** One list of a flow: its title, its own new-item button, its items (D9). */
function ItemList({
  title,
  items,
  empty,
  action,
  slot,
  hidden,
  view,
  report,
}: {
  title: string;
  items: Wish[];
  empty: string;
  action: ReactNode;
  /** The author's slot: the ink of the title's dot and of each item's mark (D9). */
  slot: number | undefined;
  /** Out of sight on a phone while the other segment shows; both show on a wide screen. */
  hidden: boolean;
  view: WishesView;
  report: (t: SeenTarget) => void;
}) {
  return (
    <section aria-label={title} className={cn('min-w-0', hidden && 'hidden md:block')}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-serif text-lg">
          {slot && (
            <span
              aria-hidden="true"
              className={cn('size-2 rounded-full', slot === 1 ? 'bg-author-1' : 'bg-author-2')}
            />
          )}
          {title}
        </h2>
        {action}
      </div>
      {items.length ? (
        <ul>
          {items.map((item) => (
            <Item key={item.id} item={item} slot={slot} view={view} report={report} />
          ))}
        </ul>
      ) : (
        <p className="py-6 text-ink-soft">{empty}</p>
      )}
    </section>
  );
}

/**
 * A flow's two lists: side by side as a book's two pages on a wide screen, one at a time
 * behind a two-part switch on a phone (D9).
 */
function Spread({
  segments,
  side,
  onSide,
  left,
  right,
}: {
  segments: Record<Side, { label: string; count: number; unread: boolean }>;
  side: Side;
  onSide: (side: Side) => void;
  left: (hidden: boolean) => ReactNode;
  right: (hidden: boolean) => ReactNode;
}) {
  return (
    <>
      <ToggleGroup
        type="single"
        aria-label="哪张清单"
        className="mt-2 mb-4 md:hidden"
        value={side}
        onValueChange={(value) => value && onSide(value as Side)}
      >
        {(['wishes', 'ideas'] as const).map((s) => (
          <ToggleGroupItem key={s} value={s} className="gap-1.5">
            {segments[s].label} {segments[s].count}
            <TabDot on={segments[s].unread} />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div className="grid gap-8 md:grid-cols-2">
        {left(side !== 'wishes')}
        {right(side !== 'ideas')}
      </div>
    </>
  );
}

const hasNew = (item: Wish) => Boolean(item.unread || item.thread?.unread);

export function WishesPage() {
  const wishes = useWishes();
  const report = useSeenReporter(wishesKey);
  const { people } = usePeople();
  const [tab, setTab] = useState<Tab>('toThem');
  // Each flow's segment on a phone, set once the first answer is in.
  const [chosen, setChosen] = useState<Record<Flow, Side | null>>({ toThem: null, toMe: null });
  const view = wishes.data;
  // Input left in a thread deleted or closed under its writer (wish-threads 失败与恢复): only
  // the threads of listed items take input. The items themselves are in the list too, so an
  // item leaving it looks again, also when its thread was never written.
  const left = useLeftDrafts(
    view?.me.id,
    view &&
      [...view.mine, ...view.theirs, ...view.ideasMine, ...view.ideasTheirs].flatMap((w) => [
        w.id,
        ...(w.thread ? [w.thread.id] : []),
      ]),
    'thread',
  );
  if (wishes.isError)
    return (
      <Page>
        <p className={alertClass} role="alert">
          打不开心愿与礼物，请稍后再试
        </p>
        <Link to="/" className="mt-4 inline-block text-sm text-ink-soft underline">
          回到首页
        </Link>
      </Page>
    );
  if (!view) return <Page className="text-ink-soft">正在打开…</Page>;
  const partner = view.partner.displayName;
  const lists: Record<Flow, Record<Side, Wish[]>> = {
    toThem: { wishes: view.theirs, ideas: view.ideasMine },
    toMe: { wishes: view.mine, ideas: view.ideasTheirs },
  };
  const newIn = (items: Wish[]) => items.filter(hasNew).map((w) => elementId('wish', w.id));
  const wallNew = view.wall
    .filter((g) => g.unread || g.card?.unread || g.thread?.unread)
    .map((g) => elementId('gift', g.id));
  // A flow's segment rests, as the page first opens, on the only one holding something new
  // (D9), and stays there as it is read: only the person or the unread jump moves it.
  const resting = (flow: Flow): Side =>
    newIn(lists[flow].ideas).length && !newIn(lists[flow].wishes).length ? 'ideas' : 'wishes';
  // Settled on the fresh answer: a cached view shown first may not hold what is new yet.
  if ((chosen.toThem === null || chosen.toMe === null) && !wishes.isFetching)
    setChosen({ toThem: chosen.toThem ?? resting('toThem'), toMe: chosen.toMe ?? resting('toMe') });
  const sideOf = (flow: Flow): Side => chosen[flow] ?? resting(flow);
  const placeOf = (id: string): { tab: Tab; side?: Side } | null => {
    for (const flow of ['toThem', 'toMe'] as const)
      for (const side of ['wishes', 'ideas'] as const)
        if (lists[flow][side].some((w) => elementId('wish', w.id) === id))
          return { tab: flow, side };
    return view.wall.some((g) => elementId('gift', g.id) === id) ? { tab: 'wall' } : null;
  };
  const reveal = (id: string) => {
    const place = placeOf(id);
    if (!place) return;
    setTab(place.tab);
    if (place.side) setChosen((c) => ({ ...c, [place.tab]: place.side }));
  };
  // In tab and page order, after the notes on top, so "下一处" walks through the tabs.
  const unreadIds = [
    ...view.notes.filter((n) => n.unread).map((n) => elementId('note', n.id)),
    ...view.threadNotes.filter((n) => n.unread).map((n) => elementId('note', n.id)),
    ...newIn(lists.toThem.wishes),
    ...newIn(lists.toThem.ideas),
    ...newIn(lists.toMe.wishes),
    ...newIn(lists.toMe.ideas),
    ...wallNew,
  ];
  const slotOf = (id: string) => people.get(id)?.slot;
  const segments = (flow: Flow, wishesLabel: string, ideasLabel: string) => ({
    wishes: {
      label: wishesLabel,
      count: lists[flow].wishes.length,
      unread: newIn(lists[flow].wishes).length > 0,
    },
    ideas: {
      label: ideasLabel,
      count: lists[flow].ideas.length,
      unread: newIn(lists[flow].ideas).length > 0,
    },
  });
  const flowNew = (flow: Flow) =>
    newIn(lists[flow].wishes).length + newIn(lists[flow].ideas).length > 0;
  const newButton = (kind: 'wish' | 'idea') =>
    !view.readOnly && (
      <FormDialog
        trigger={
          <Button size="sm">
            <Plus aria-hidden="true" />
            {kind === 'wish' ? '许个愿' : '记个想送的'}
          </Button>
        }
        title={kind === 'wish' ? '许个愿' : `想送 ${partner} 的`}
        submitText={kind === 'wish' ? '许个愿' : '记下'}
        withHearts={kind === 'wish'}
        send={(f, requestId) =>
          callApi('createWish', {
            body: { requestId, kind, ...wishBody(f), want: kind === 'wish' ? f.want : null },
          })
        }
      />
    );
  return (
    <Page>
      <PageHeader title="心愿与礼物" description="把喜欢的小事，留给彼此。" />
      {view.readOnly && <ReadOnlyNotice />}
      <UnreadJump ids={unreadIds} show={reveal} />
      {left.drafts.length > 0 && (
        <section className="mb-6" aria-label="没发出去的留言">
          <p className="text-sm text-ink-soft">
            这些内容写在已经收到或删除的心愿留言里，没有发出去，可以复制。
          </p>
          <DraftList drafts={left.drafts} onDelete={(ids) => void left.remove(ids)} />
        </section>
      )}
      {view.notes.length + view.threadNotes.length > 0 && (
        <ul className="mb-6 grid gap-2">
          {view.notes.map((n) => (
            <Note key={n.id} note={n} view={view} report={report} />
          ))}
          {view.threadNotes.map((n) => (
            <ThreadNote key={n.id} note={n} view={view} report={report} />
          ))}
        </ul>
      )}
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <TabsList aria-label="心愿与礼物">
          <TabsTrigger value="toThem">
            给 {partner} <TabDot on={flowNew('toThem')} />
          </TabsTrigger>
          <TabsTrigger value="toMe">
            给我 <TabDot on={flowNew('toMe')} />
          </TabsTrigger>
          <TabsTrigger value="wall">
            礼物墙 <TabDot on={wallNew.length > 0} />
          </TabsTrigger>
        </TabsList>
        <TabsContent value="toThem" forceMount hidden={tab !== 'toThem'}>
          <Spread
            segments={segments('toThem', 'TA 想要的', '我想送的')}
            side={sideOf('toThem')}
            onSide={(side) => setChosen((c) => ({ ...c, toThem: side }))}
            left={(hidden) => (
              <ItemList
                title={`${partner} 想要的`}
                items={lists.toThem.wishes}
                empty="TA 还没有许愿"
                action={null}
                slot={slotOf(view.partner.id)}
                hidden={hidden}
                view={view}
                report={report}
              />
            )}
            right={(hidden) => (
              <ItemList
                title={`我想送 ${partner} 的`}
                items={lists.toThem.ideas}
                empty="还没有想送的"
                action={newButton('idea')}
                slot={slotOf(view.me.id)}
                hidden={hidden}
                view={view}
                report={report}
              />
            )}
          />
        </TabsContent>
        <TabsContent value="toMe" forceMount hidden={tab !== 'toMe'}>
          <Spread
            segments={segments('toMe', '我想要的', 'TA 想送的')}
            side={sideOf('toMe')}
            onSide={(side) => setChosen((c) => ({ ...c, toMe: side }))}
            left={(hidden) => (
              <ItemList
                title="我想要的"
                items={lists.toMe.wishes}
                empty="还没有许愿"
                action={newButton('wish')}
                slot={slotOf(view.me.id)}
                hidden={hidden}
                view={view}
                report={report}
              />
            )}
            right={(hidden) => (
              <ItemList
                title={`${partner} 想送我的`}
                items={lists.toMe.ideas}
                empty="TA 还没记想送你的"
                action={null}
                slot={slotOf(view.partner.id)}
                hidden={hidden}
                view={view}
                report={report}
              />
            )}
          />
        </TabsContent>
        <TabsContent value="wall" forceMount hidden={tab !== 'wall'}>
          <Wall view={view} report={report} />
        </TabsContent>
      </Tabs>
    </Page>
  );
}
