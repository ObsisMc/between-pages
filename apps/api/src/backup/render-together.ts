import { ROOT_FOLDER } from '../store/copy.ts';
import { appendMarkdown, emptyParts, type DocParts, type Rgb } from './markdown-doc.ts';
import { SLOT_COLORS, clean, docHash, type CopyPerson, type CopyRun } from './render.ts';

// The `Together` Docs (google-copy-beyond-diaries D4): one per shared page and three
// summaries, laid out as the app shows them, each rendered whole from the state the viewer
// can read (D6). Pure: nothing in a space is private (gift-ideas D6), so both people's
// Docs hold the same records. Colors follow the space's slots, as on the day Doc.

export const TOGETHER_FOLDER = 'Together';
export const PAGES_FOLDER = 'Shared pages';
/** The app's placeholder for a page without a title. */
export const UNTITLED = '未命名页面';
/** Under the heading of every `Together` Doc once the space is unbound (D7). */
export const UNBOUND_LINE = '（已解绑，内容不再更新）';

export type TogetherDoc = DocParts & {
  /** The Drive file name: the page title, or `Wishes`, `Gifts`, `Anniversaries`. */
  title: string;
  folders: readonly string[];
  /** Of everything above; an unchanged Doc is not written again (D6). */
  sha256: Uint8Array;
};

type Common = { viewer: CopyPerson; partner: CopyPerson; unbound: boolean };

export type PageCopyInput = Common & { title: string; runs: CopyRun[] };

export type ThreadRuns = readonly { author: string; text: string }[];
/** A thread shows once it holds text; one emptied again shows nothing (wish-threads D7). */
const written = (thread: ThreadRuns | null): thread is ThreadRuns =>
  !!thread?.some((run) => run.text.trim());

export type WishEntry = {
  authorId: string;
  name: string;
  want: number | null;
  link: string | null;
  preview: { title: string | null; site: string | null } | null;
  note: string | null;
  /** The wish's thread by its authors' runs, once someone wrote in it (wish-threads D7). */
  thread: ThreadRuns | null;
};
/** A wish's hearts are its author's; an idea's its receiver's, written as who set them. */
export type WishesCopyInput = Common & {
  mine: WishEntry[];
  theirs: WishEntry[];
  /** The viewer's gift ideas for the partner, and the partner's for the viewer (gift-ideas D8). */
  ideasMine: WishEntry[];
  ideasTheirs: WishEntry[];
};

export type GiftEntry = {
  giverId: string;
  receiverId: string;
  name: string;
  link: string | null;
  preview: { title: string | null; site: string | null } | null;
  date: string | null;
  /** The occasion as the app names it, an anniversary's current name included. */
  occasion: string | null;
  card: string | null;
  /** The thread of the wish it came from, on the wall only (wish-threads D4, D7). */
  thread: ThreadRuns | null;
};
export type GiftsCopyInput = Common & { wall: GiftEntry[] };

export type AnniversaryEntry = {
  authorId: string;
  kind: 'birthday' | 'together' | 'other';
  birthdayOf: string | null;
  name: string | null;
  note: string | null;
  year: number | null;
  month: number;
  day: number;
};
export type AnniversariesCopyInput = Common & { anniversaries: AnniversaryEntry[] };

const pageName = (title: string) => title.trim() || UNTITLED;

/** The name a summary changed in Google keeps once a new one carries on (D6). */
export const replacedName = (name: string) => `${name}（在 Google 改过，已停止更新）`;
/** The name a page's Doc takes once the page is deleted in the app (D7). */
export const deletedName = (name: string) => `${name}（已在应用中删除）`;

/** Builds one Doc: text with heading ranges, author colors and Markdown, as `renderDay`. */
function builder(input: Common) {
  const pair = [input.viewer, input.partner].sort((a, b) => (a.id < b.id ? -1 : 1));
  const people = new Map(pair.map((p) => [p.id, p]));
  const doc = emptyParts();
  const colorOf = (author: string): Rgb | null => {
    const slot = pair.findIndex((p) => p.id === author);
    return slot < 0 ? null : SLOT_COLORS[slot]!;
  };
  const b = {
    nameOf: (id: string) => people.get(id)?.name ?? '',
    line(content: string, heading?: 1 | 2 | 3, author?: string) {
      if (doc.text) doc.text += '\n';
      const part = clean(content);
      if (heading)
        doc.headings.push({
          start: doc.text.length,
          end: doc.text.length + part.length,
          level: heading,
        });
      if (author) b.colored(part, author);
      else doc.text += part;
    },
    colored(part: string, author: string) {
      const rgb = colorOf(author);
      const start = doc.text.length;
      doc.text += part;
      if (rgb && part) doc.colors.push({ start, end: doc.text.length, rgb });
    },
    /** Text written in the app's Markdown, by its author's runs (markdown-formatting D10). */
    markdown(
      runs: readonly { author: string; text: string }[],
      around?: { before: string; after: string },
    ) {
      appendMarkdown(
        doc,
        runs.map((run) => ({ author: run.author, text: clean(run.text) })),
        colorOf,
        around && { before: clean(around.before), after: clean(around.after) },
      );
    },
    /**
     * One author's Markdown after a label (a note, a card), judged without the label as the
     * app judges it alone; the label is in the same color range, so a note without formats
     * is the same line as before formats.
     */
    note(label: string, text: string, author: string, after = '') {
      if (doc.text) doc.text += '\n';
      b.markdown([{ author, text }], { before: label, after });
    },
    heading(title: string) {
      b.line(title, 1);
      if (input.unbound) b.line(UNBOUND_LINE);
    },
    /** A thread under a wish or gift: its label, then the text in its authors' colors. */
    thread(label: string, runs: ThreadRuns) {
      b.line(label);
      b.line('');
      b.markdown(runs);
    },
    legend() {
      b.line('');
      pair.forEach((person, i) => {
        if (i) doc.text += '   ';
        b.colored(`■ ${person.name}`, person.id);
      });
    },
    done(title: string, folders: readonly string[]): TogetherDoc {
      return { title, folders, ...doc, sha256: docHash(title, folders, doc) };
    },
  };
  return b;
}

const linkLine = (link: string | null, preview: WishEntry['preview']) => {
  if (!link) return null;
  const about = [preview?.site, preview?.title].filter((p): p is string => !!p);
  return about.length ? `${link}（${about.join(' · ')}）` : link;
};

/** "2024 年 5 月 20 日", or "3 月 14 日" for a birthday without its year. */
const dateText = (year: number | null, month: number, day: number) =>
  `${year === null ? '' : `${year} 年 `}${month} 月 ${day} 日`;

const isoDateText = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return dateText(y, m, d);
};

/** A shared page: its title, the legend and the whole text in its authors' colors (D4). */
export function renderPage(input: PageCopyInput): TogetherDoc {
  const b = builder(input);
  const name = pageName(input.title);
  b.heading(name);
  b.legend();
  b.line('');
  b.markdown(input.runs);
  return b.done(name, [ROOT_FOLDER, TOGETHER_FOLDER, PAGES_FOLDER]);
}

/**
 * Both wish lists, the viewer's first, then both lists of gift ideas, the viewer's first
 * (D4; gift-ideas D8). An idea's hearts say who set them, and only once set.
 */
export function renderWishes(input: WishesCopyInput): TogetherDoc {
  const b = builder(input);
  b.heading('心愿单');
  const all = [...input.mine, ...input.theirs, ...input.ideasMine, ...input.ideasTheirs];
  if (all.some((w) => written(w.thread))) b.legend();
  const hearts = (want: number | null) => (want ? '♥'.repeat(want) : '');
  const list = (title: string, empty: string, items: WishEntry[], receiver: CopyPerson | null) => {
    b.line(title, 2);
    if (!items.length) b.line(empty);
    for (const item of items) {
      b.line(
        receiver || !item.want ? item.name : `${item.name}  ${hearts(item.want)}`,
        3,
        item.authorId,
      );
      if (receiver && item.want) b.line(`${receiver.name} 点了 ${hearts(item.want)}`);
      const link = linkLine(item.link, item.preview);
      if (link) b.line(link);
      if (item.note) b.note('备注：', item.note, item.authorId);
      if (written(item.thread)) b.thread('留言：', item.thread);
    }
  };
  const { viewer, partner } = input;
  list(`${viewer.name} 的心愿`, '（还没有心愿）', input.mine, null);
  list(`${partner.name} 的心愿`, '（还没有心愿）', input.theirs, null);
  list(`${viewer.name} 想送 ${partner.name} 的`, '（还没有想送的）', input.ideasMine, partner);
  list(`${partner.name} 想送 ${viewer.name} 的`, '（还没有想送的）', input.ideasTheirs, viewer);
  return b.done('Wishes', [ROOT_FOLDER, TOGETHER_FOLDER]);
}

/** The gift wall newest first (D3); nothing is prepared in private (gift-ideas D8). */
export function renderGifts(input: GiftsCopyInput): TogetherDoc {
  const b = builder(input);
  b.heading('礼物墙');
  if (input.wall.some((g) => written(g.thread))) b.legend();
  if (!input.wall.length) b.line('（礼物墙上还没有礼物）');
  const wall = [...input.wall].sort((x, y) => (y.date ?? '').localeCompare(x.date ?? ''));
  for (const g of wall) {
    const when = [g.date && isoDateText(g.date), g.occasion].filter(Boolean).join(' · ');
    b.line(when || '没有日期', 2);
    b.line(`${g.name}  ${b.nameOf(g.giverId)} 送给 ${b.nameOf(g.receiverId)}`);
    const link = linkLine(g.link, g.preview);
    if (link) b.line(link);
    if (g.card) b.note(`卡片（${b.nameOf(g.giverId)} 写）：`, g.card, g.giverId);
    if (written(g.thread)) b.thread('当时的留言：', g.thread);
  }
  return b.done('Gifts', [ROOT_FOLDER, TOGETHER_FOLDER]);
}

/** Every anniversary by month and day, with its note and who recorded it (D4). */
export function renderAnniversaries(input: AnniversariesCopyInput): TogetherDoc {
  const b = builder(input);
  b.heading('纪念日');
  if (!input.anniversaries.length) b.line('（还没有纪念日）');
  const sorted = [...input.anniversaries].sort((x, y) => x.month - y.month || x.day - y.day);
  for (const a of sorted) {
    const label =
      a.kind === 'together'
        ? '在一起的日子'
        : a.kind === 'birthday'
          ? `${b.nameOf(a.birthdayOf!)} 的生日`
          : a.name!;
    b.line(`${label}  ${dateText(a.year, a.month, a.day)}`, 2, a.authorId);
    const by = `（${b.nameOf(a.authorId)} 记的）`;
    if (a.note) b.note('备注：', a.note, a.authorId, by);
    else b.line(by, undefined, a.authorId);
  }
  return b.done('Anniversaries', [ROOT_FOLDER, TOGETHER_FOLDER]);
}
