import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FakeSocket, stubLocks } from '../../test/diary.ts';
import { renderAt, stubApi } from '../../test/render.tsx';
import { WishesPage } from './WishesPage.tsx';

// The wishes page (wishes-and-gifts ADR) with the space-common parts it uses (space-records D8).

const ME = { id: '6f1c1d0e-0000-4000-8000-000000000001', displayName: 'alice' };
const PARTNER = { id: '6f1c1d0e-0000-4000-8000-000000000002', displayName: 'bo' };
const AT = '2026-10-30T08:00:00.000Z';
const wish = (over: object = {}) => ({
  id: '0b0b0b0b-0000-4000-8000-000000000001',
  authorId: PARTNER.id,
  name: '灰色围巾',
  link: 'https://shop.example/scarf',
  note: '要羊毛的',
  want: 4,
  preview: { state: 'ready', title: '羊毛围巾', site: '小店', image: 'https://img.example/s.jpg' },
  revision: 1,
  createdAt: AT,
  updatedAt: AT,
  preparingGiftId: null,
  kind: 'wish',
  wantSet: null,
  unread: null,
  mark: 0,
  thread: null,
  ...over,
});
const gift = (over: object = {}) => ({
  id: '0c0c0c0c-0000-4000-8000-000000000001',
  authorId: PARTNER.id,
  giverId: PARTNER.id,
  receiverId: ME.id,
  wishId: null,
  name: '花',
  link: null,
  preview: null,
  status: 'revealed',
  revealed: { by: PARTNER.id, at: AT },
  date: '2026-10-30',
  dateSet: null,
  occasion: null,
  anniversary: null,
  occasionSet: null,
  card: null,
  revision: 1,
  createdAt: AT,
  unread: null,
  mark: 0,
  thread: null,
  ...over,
});
const view = (over: object = {}) => ({
  me: ME,
  partner: PARTNER,
  readOnly: false,
  mine: [],
  theirs: [],
  ideasMine: [],
  ideasTheirs: [],
  preparing: [],
  wall: [],
  notes: [],
  threadNotes: [],
  ...over,
});
const routes = [{ path: '/wishes', element: <WishesPage /> }];
const spaces = () =>
  Response.json({
    spaces: [
      {
        id: '0e0e0e0e-0000-4000-8000-000000000009',
        createdAt: AT,
        state: 'active',
        participants: [
          { user: ME, authorSlot: 1 },
          { user: PARTNER, authorSlot: 2 },
        ],
      },
    ],
  });
/** The API, with the space's people every page load asks for (author colors). */
const stub = (handlers: Parameters<typeof stubApi>[0]) =>
  stubApi({ 'GET /api/spaces': spaces, ...handlers });

const ZONE = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
const anniversariesPath = `GET /api/anniversaries?timezone=${ZONE}`;
/** The space's anniversaries, for the occasion choice. */
const anniversaries = (list: object[] = []) => ({
  [anniversariesPath]: () =>
    Response.json({
      me: ME,
      partner: PARTNER,
      readOnly: false,
      anniversaries: list,
      home: null,
      notes: [],
    }),
});

/** IntersectionObserver for jsdom: every observed element is in view. */
class SeeEverything {
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
  disconnect() {}
}
beforeEach(() => vi.stubGlobal('IntersectionObserver', SeeEverything));
/** Radix tabs switch on mouse down. */
const openTab = (tab: HTMLElement) => fireEvent.mouseDown(tab, { button: 0 });
afterEach(() => {
  cleanup();
  FakeSocket.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// A wish's thread (wish-threads ADR): writing itself is a diary session, tested through a
// real browser in e2e/wishes.spec.ts; here, how the page opens, marks and folds it.
const THREAD = '0e0e0e0e-0000-4000-8000-000000000001';
const threadState = (over: object = {}, bindings: object[] = []) => ({
  thread: { id: THREAD, unread: null, mark: 0 },
  readOnly: false,
  closed: false,
  periodId: '0e0e0e0e-0000-4000-8000-000000000003',
  generationId: '0e0e0e0e-0000-4000-8000-000000000002',
  seq: 0,
  state: 'AAA=',
  bindings,
  ...over,
});
/** The page with a live editor available: a socket, locks and the space's people. */
function withEditor(api: Record<string, (init: RequestInit) => Response | Promise<Response>>) {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('navigator', { locks: stubLocks() });
  stub({
    'POST /api/space/seen': () => Response.json({ recorded: true }),
    'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    ...anniversaries(),
    ...api,
  });
}
const editable = () => document.querySelector('.ProseMirror')?.getAttribute('contenteditable');

describe('WishesPage', () => {
  it('[adr:wishes-and-gifts#8] loads the preview image without a referrer, falling back to the site name', async () => {
    stub({ 'GET /api/wishes': () => Response.json(view({ theirs: [wish()] })) });
    renderAt('/wishes', routes);
    await screen.findByText('羊毛围巾');
    const image = document.querySelector('li.wish img')!;
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.getAttribute('src')).toBe('https://img.example/s.jpg');
    fireEvent.error(image);
    await waitFor(() => expect(document.querySelector('li.wish img')).toBeNull());
    expect(screen.getByText('小店')).toBeDefined();
    expect(screen.getByRole('img', { name: '想要程度 4/5' })).toBeDefined();
  });

  it('[adr:space-records#9] reports a new record once it has been on screen for a second, at its mark', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const reported = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ recorded: true });
    });
    stub({
      'GET /api/wishes': () => Response.json(view({ theirs: [wish({ unread: 'new', mark: 1 })] })),
      'POST /api/space/seen': reported,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    await vi.waitFor(() => expect(screen.getByText('新')).toBeDefined());
    expect(screen.getByText(/有 1 处新内容/).textContent).toBe('有 1 处新内容 · 跳到第一处');
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(reported).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(reported).toHaveBeenCalledTimes(1);
    expect(JSON.parse(reported.mock.calls[0]![0]!.body as string)).toEqual({
      records: [{ type: 'wish', id: wish().id, mark: 1 }],
    });
  });

  it('[adr:space-records#7] shows a note for a deleted record the caller had acted on', async () => {
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            notes: [
              {
                type: 'wish',
                id: wish().id,
                name: '灰色围巾',
                deleted: { by: PARTNER.id, at: AT },
                acted: 'acted',
                unread: null,
                mark: 1,
              },
            ],
          }),
        ),
    });
    renderAt('/wishes', routes);
    expect((await screen.findByText(/删了/)).textContent).toContain('bo 删了"灰色围巾"（你动过）');
  });

  it('[adr:wishes-and-gifts#9] is read-only after unbinding: a notice and no writing controls', async () => {
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            readOnly: true,
            mine: [wish({ authorId: ME.id })],
            theirs: [wish({ id: '0b0b0b0b-0000-4000-8000-000000000007' })],
            ideasTheirs: [
              wish({ id: '0b0b0b0b-0000-4000-8000-000000000008', kind: 'idea', want: null }),
            ],
            wall: [gift()],
          }),
        ),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    expect(await screen.findByText('已解绑，记录只读')).toBeDefined();
    for (const tab of ['给 bo', '给我', '礼物墙']) {
      openTab(screen.getByRole('tab', { name: tab }));
      for (const name of [
        '许个愿',
        '记个想送的',
        '收到了',
        '送出了',
        '编辑',
        '删除',
        '修改',
        '记一份礼物',
        '3 颗心',
      ])
        expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByText('花')).toBeDefined();
    expect(screen.queryByLabelText('日期')).toBeNull();
  });

  it('says a deleted wish or wall gift stays in the partner’s Drive', async () => {
    const asked: string[] = [];
    vi.stubGlobal('confirm', (message: string) => {
      asked.push(message);
      return false;
    });
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            mine: [wish({ authorId: ME.id })],
            wall: [gift({ authorId: ME.id, giverId: ME.id, receiverId: PARTNER.id })],
          }),
        ),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const note = '已经备份到对方 Google Drive 的内容不会因此删除。';
    openTab(await screen.findByRole('tab', { name: '给我' }));
    // Asking whether the partner wrote in a thread comes first (wish-threads D6).
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(asked).toHaveLength(1));
    openTab(screen.getByRole('tab', { name: /礼物墙/ }));
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked).toEqual([`删除心愿"灰色围巾"？${note}`, `从礼物墙删除"花"？${note}`]);
  });

  it('says why a write was refused and keeps the request ID for sending again', async () => {
    const bodies: string[] = [];
    let attempts = 0;
    stub({
      'GET /api/wishes': () => Response.json(view({ mine: [wish({ authorId: ME.id })] })),
      'POST /api/wishes/0b0b0b0b-0000-4000-8000-000000000001/received': (init) => {
        bodies.push(init!.body as string);
        attempts++;
        return attempts === 1
          ? Response.json({ error: { code: 'SPACE_READ_ONLY', message: 'x' } }, { status: 409 })
          : Response.json({ giftId: gift().id });
      },
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: '给我' }));
    fireEvent.click(await screen.findByRole('button', { name: '收到了' }));
    expect((await screen.findByRole('alert')).textContent).toBe('已解绑，记录只读');
    fireEvent.click(screen.getByRole('button', { name: '收到了' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toBe(bodies[0]);
  });

  it('[adr:anniversaries#6] filters the gift wall by who gave it and by occasion, a deleted anniversary by the name the gift kept', async () => {
    const MET = '0d0d0d0d-0000-4000-8000-000000000001';
    const GONE = '0d0d0d0d-0000-4000-8000-000000000002';
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            wall: [
              gift(),
              gift({
                id: '0c0c0c0c-0000-4000-8000-000000000002',
                name: '杯子',
                giverId: ME.id,
                receiverId: PARTNER.id,
                occasion: 'holiday',
              }),
              gift({
                id: '0c0c0c0c-0000-4000-8000-000000000003',
                name: '书',
                anniversary: { id: MET, name: '旧名字' },
              }),
              gift({
                id: '0c0c0c0c-0000-4000-8000-000000000004',
                name: '信',
                anniversary: { id: GONE, name: '认识的日子' },
              }),
            ],
          }),
        ),
      ...anniversaries([
        {
          id: MET,
          authorId: ME.id,
          kind: 'other',
          birthdayOf: null,
          name: '第一次见面',
          note: null,
          year: 2024,
          month: 6,
          day: 1,
          dateSet: null,
          showCount: false,
          countSet: null,
          reminder: 7,
          basis: 'partner',
          dayCount: null,
          next: {
            date: '2027-06-01',
            startsAt: '2027-05-31T16:00:00.000Z',
            endsAt: '2027-06-01T16:00:00.000Z',
            type: 'yearly',
            years: 3,
            count: null,
            daysLeft: 214,
          },
          eitherSide: {
            date: '2027-06-01',
            type: 'yearly',
            years: 3,
            count: null,
            own: { startsAt: '2027-05-31T16:00:00.000Z', endsAt: '2027-06-01T16:00:00.000Z' },
            partner: { startsAt: '2027-05-31T16:00:00.000Z', endsAt: '2027-06-01T16:00:00.000Z' },
          },
          due: false,
          revision: 1,
          createdAt: AT,
          updatedAt: AT,
          unread: null,
          mark: 0,
        },
      ]),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: '礼物墙' }));
    expect(await screen.findByText('杯子')).toBeDefined();
    // A linked anniversary shows its name now and links to it; a deleted one, the kept name.
    const linked = await screen.findByRole('link', { name: '第一次见面' });
    expect(linked.getAttribute('href')).toBe(`/anniversaries/${MET}`);
    expect(screen.getByText(/认识的日子/, { selector: '.gift-meta' })).toBeDefined();
    const givers = screen.getByRole('radiogroup', { name: '谁送的' });
    fireEvent.click(within(givers).getByRole('radio', { name: 'TA 送的' }));
    expect(screen.queryByText('杯子')).toBeNull();
    expect(screen.getByText('花')).toBeDefined();
    // A second click keeps the choice: one of them is always on.
    fireEvent.click(within(givers).getByRole('radio', { name: 'TA 送的' }));
    expect(
      within(givers).getByRole('radio', { name: 'TA 送的' }).getAttribute('aria-checked'),
    ).toBe('true');
    fireEvent.click(within(givers).getByRole('radio', { name: '全部' }));
    const occasion = screen.getAllByLabelText('场合').find((el) => !el.closest('li'))!;
    fireEvent.change(occasion, { target: { value: 'holiday' } });
    expect(screen.queryByText('花')).toBeNull();
    expect(screen.getByText('杯子')).toBeDefined();
    fireEvent.change(occasion, { target: { value: `a:${GONE}` } });
    expect(screen.getByText('信')).toBeDefined();
    expect(screen.queryByText('书')).toBeNull();
    fireEvent.change(occasion, { target: { value: 'none' } });
    expect(screen.getByText('花')).toBeDefined();
    expect(screen.queryByText('信')).toBeNull();
  });

  it('[adr:digital-paper-interface#2] adds a wish from its dialog, keeping what was typed when closed unsent, from its own list', async () => {
    const created = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ wish: wish({ authorId: ME.id }) });
    });
    stub({
      'GET /api/wishes': () => Response.json(view()),
      'POST /api/wishes': created,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: '给我' }));
    fireEvent.click(await screen.findByRole('button', { name: '许个愿' }));
    let dialog = screen.getByRole('dialog', { name: '许个愿' });
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '灰色围巾' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '许个愿' }));
    dialog = screen.getByRole('dialog', { name: '许个愿' });
    expect((within(dialog).getByLabelText('名称') as HTMLInputElement).value).toBe('灰色围巾');
    fireEvent.click(within(dialog).getByRole('button', { name: '3 颗心' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '许个愿' }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(JSON.parse(created.mock.calls[0]![0]!.body as string)).toMatchObject({
      kind: 'wish',
      name: '灰色围巾',
      want: 3,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('[adr:digital-paper-interface#2] keeps a half-written card across tab switches', async () => {
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            wall: [gift({ authorId: ME.id, giverId: ME.id, receiverId: PARTNER.id })],
          }),
        ),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: /礼物墙/ }));
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    fireEvent.click(screen.getByRole('button', { name: '写卡片' }));
    fireEvent.paste(screen.getByRole('textbox', { name: '卡片' }), {
      clipboardData: { getData: () => '冬天**快乐**' },
    });
    openTab(screen.getByRole('tab', { name: '给我' }));
    openTab(screen.getByRole('tab', { name: /礼物墙/ }));
    expect(screen.getByRole('textbox', { name: '卡片' }).textContent).toBe('冬天**快乐**');
  });

  it('marks the tabs holding something new, and jumps into the tab of the first one', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    stub({
      'GET /api/wishes': () => Response.json(view({ wall: [gift({ unread: 'new', mark: 1 })] })),
      'POST /api/space/seen': () => Response.json({ recorded: true }),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const wall = await screen.findByRole('tab', { name: /礼物墙/ });
    expect(within(wall).getByRole('img', { name: '有新内容' })).toBeDefined();
    expect(
      within(screen.getByRole('tab', { name: /给 bo/, selected: true })).queryByRole('img'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '跳到第一处' }));
    expect(wall.getAttribute('aria-selected')).toBe('true');
    expect(scrolled).toHaveBeenCalled();
  });

  it('[adr:wish-threads#1] [adr:wish-threads#2] makes the thread the first time it is opened, then writes in it', async () => {
    const made = vi.fn(() => Response.json({ thread: { id: THREAD, unread: null, mark: 0 } }));
    withEditor({
      'GET /api/wishes': () => Response.json(view({ theirs: [wish()] })),
      [`POST /api/wishes/${wish().id}/thread`]: made,
      [`GET /api/wish-threads/${THREAD}`]: () => Response.json(threadState()),
    });
    renderAt('/wishes', routes);
    const trigger = await screen.findByRole('button', { name: '留言' });
    expect(made).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    await waitFor(() => expect(made).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(editable()).toBe('true'));
    await waitFor(() =>
      expect(FakeSocket.all.at(-1)!.sent).toContainEqual(
        expect.objectContaining({ type: 'subscribe', diaryId: THREAD }),
      ),
    );
  });

  it('[adr:wish-threads#6] marks a thread with new words, jumps to it, and reads it only once opened', async () => {
    const seen = vi.fn<(init: RequestInit) => Response>(() => Response.json({ recorded: true }));
    Element.prototype.scrollIntoView = vi.fn();
    withEditor({
      'GET /api/wishes': () =>
        Response.json(
          view({
            mine: [wish({ authorId: ME.id, thread: { id: THREAD, unread: 'acted', mark: 2 } })],
          }),
        ),
      [`GET /api/wish-threads/${THREAD}`]: () => Response.json(threadState()),
      'POST /api/space/seen': seen,
    });
    renderAt('/wishes', routes);
    const mine = await screen.findByRole('tab', { name: /给我/ });
    expect(within(mine).getByRole('img', { name: '有新内容' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '跳到第一处' }));
    expect(mine.getAttribute('aria-selected')).toBe('true');
    const trigger = screen.getByRole('button', { name: /留言/ });
    expect(trigger.textContent).toContain('新留言');
    // On screen, the wish is seen; its thread is not, until it is opened.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    expect(seen).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    await waitFor(() => expect(seen).toHaveBeenCalled());
    expect(JSON.parse(seen.mock.calls[0]![0]!.body as string)).toEqual({
      records: [{ type: 'wish_thread', id: THREAD, mark: 2 }],
    });
  });

  it('[adr:wish-threads#4] folds the thread of a received wish under its wall gift, read-only', async () => {
    withEditor({
      'GET /api/wishes': () =>
        Response.json(
          view({
            wall: [gift({ wishId: wish().id, thread: { id: THREAD, unread: null, mark: 0 } })],
          }),
        ),
      [`GET /api/wish-threads/${THREAD}`]: () => Response.json(threadState({ closed: true })),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: /礼物墙/ }));
    expect(document.querySelector('.ProseMirror')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '当时的留言' }));
    await screen.findByText('心愿已经收到，留言只读');
    await waitFor(() => expect(editable()).toBe('false'));
    expect(screen.queryByRole('button', { name: '留言' })).toBeNull();
  });

  it('[adr:wish-threads#8] keeps the first words of a thread whose wish was received meanwhile, after the wish leaves the list', async () => {
    let received = false;
    withEditor({
      // Received: the wish leaves the list, and an unwritten thread shows on no gift.
      'GET /api/wishes': () =>
        Response.json(
          received ? view({ wall: [gift({ wishId: wish().id })] }) : view({ theirs: [wish()] }),
        ),
      [`POST /api/wishes/${wish().id}/thread`]: () =>
        Response.json({ thread: { id: THREAD, unread: null, mark: 0 } }),
      [`GET /api/wish-threads/${THREAD}`]: () => Response.json(threadState({ closed: received })),
    });
    renderAt('/wishes', routes);
    fireEvent.click(await screen.findByRole('button', { name: '留言' }));
    await waitFor(() => expect(editable()).toBe('true'));
    await waitFor(() => expect(FakeSocket.all.length).toBeGreaterThan(0));
    FakeSocket.answer = () => {
      received = true;
      return 'THREAD_CLOSED';
    };
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: (type: string) => (type === 'text/plain' ? '还想问一句' : '') },
    });
    document.querySelector('.ProseMirror')!.dispatchEvent(paste);

    const left = await screen.findByRole('region', { name: '没发出去的留言' });
    await waitFor(() => expect(left.textContent).toContain('还想问一句'));
    expect(screen.queryByRole('button', { name: '留言' })).toBeNull();
  });

  it('[adr:wish-threads#7] says which threads the partner deleted, and warns before deleting one they wrote in', async () => {
    const confirm = vi.fn<(message: string) => boolean>(() => false);
    vi.stubGlobal('confirm', confirm);
    withEditor({
      'GET /api/wishes': () =>
        Response.json(
          view({
            mine: [wish({ authorId: ME.id, thread: { id: THREAD, unread: null, mark: 0 } })],
            threadNotes: [
              {
                id: '0e0e0e0e-0000-4000-8000-000000000005',
                name: '旧围巾',
                deleted: { by: PARTNER.id, at: AT },
                unread: 'acted',
                mark: 4,
              },
            ],
          }),
        ),
      [`GET /api/wish-threads/${THREAD}`]: () =>
        Response.json(threadState({}, [{ clientId: 7, userId: PARTNER.id }])),
    });
    renderAt('/wishes', routes);
    await screen.findByText(/bo 删了"旧围巾"（你留过言）/);
    openTab(screen.getByRole('tab', { name: /给我/ }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![0]).toContain('TA 在这里留的言也会一起消失');
  });
  // Gift ideas (gift-ideas ADR): a list per kind and flow (D9), hearts by the receiver (D2),
  // "收到了" by the receiver and "送出了" by the giver (D3), and "记一份礼物" (D4).
  const idea = (over: object = {}) =>
    wish({
      id: '0b0b0b0b-0000-4000-8000-000000000009',
      kind: 'idea',
      name: '香薰',
      note: '冬天点\n买大瓶的',
      want: null,
      link: null,
      preview: null,
      ...over,
    });

  it('[adr:gift-ideas#11] puts each kind on its own list in its flow, with counts and new marks on the phone switch', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            theirs: [wish()],
            ideasMine: [idea({ authorId: ME.id })],
            mine: [
              wish({
                id: '0b0b0b0b-0000-4000-8000-000000000003',
                authorId: ME.id,
                name: '书',
                unread: 'acted',
                mark: 2,
              }),
            ],
            ideasTheirs: [
              idea({ id: '0b0b0b0b-0000-4000-8000-000000000004', unread: 'new', mark: 3 }),
            ],
          }),
        ),
      'POST /api/space/seen': () => Response.json({ recorded: true }),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const theirs = await screen.findByRole('region', { name: 'bo 想要的' });
    const giving = screen.getByRole('region', { name: '我想送 bo 的' });
    expect(within(theirs).getByText('灰色围巾')).toBeDefined();
    expect(within(theirs).queryByText('香薰')).toBeNull();
    expect(within(giving).getByText('香薰')).toBeDefined();
    // Each list has its own new-item button, only on the caller's side.
    expect(within(giving).getByRole('button', { name: '记个想送的' })).toBeDefined();
    expect(within(theirs).queryByRole('button', { name: /许个愿|记个想送的/ })).toBeNull();
    // The phone switch: counts, and the dot where something is new.
    const toMe = screen.getByRole('tab', { name: /给我/ });
    expect(within(toMe).getByRole('img', { name: '有新内容' })).toBeDefined();
    const segment = screen.getByRole('radio', { name: /TA 想送的/, hidden: true });
    // Something new on both pages: the switch rests on the first, and the jump moves it.
    expect(segment.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '跳到第一处' }));
    expect(toMe.getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '下一处' }));
    const panel = screen.getByRole('tabpanel', { name: /给我/ });
    expect(segment.textContent).toContain('TA 想送的 1');
    expect(within(segment).getByRole('img', { name: '有新内容' })).toBeDefined();
    expect(segment.getAttribute('aria-checked')).toBe('true');
    expect(within(panel).getByRole('radio', { name: /我想要的/ }).textContent).toContain(
      '我想要的 1',
    );
    // The other list is out of sight on a phone only.
    expect(within(panel).getByRole('region', { name: '我想要的' }).className.split(' ')).toEqual(
      expect.arrayContaining(['hidden', 'md:block']),
    );
  });

  it('[adr:gift-ideas#11] marks each item on its left, on a phone too: its picture, else a gift in its author’s ink', async () => {
    stub({
      'GET /api/wishes': () =>
        Response.json(view({ theirs: [wish()], ideasMine: [idea({ authorId: ME.id })] })),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const theirs = await screen.findByRole('region', { name: 'bo 想要的' });
    const picture = within(theirs).getByRole('listitem').firstElementChild!;
    expect(picture.querySelector('img')?.getAttribute('src')).toBe('https://img.example/s.jpg');
    const giving = screen.getByRole('region', { name: '我想送 bo 的' });
    const mark = () => within(giving).getByRole('listitem').firstElementChild!;
    expect(mark().querySelector('svg')).not.toBeNull();
    // The ink comes with the space's people, which load beside the lists.
    await waitFor(() =>
      expect(mark().getAttribute('class')!.split(' ')).toContain('text-author-1'),
    );
    expect(mark().getAttribute('class')!.split(' ')).not.toContain('hidden');
  });

  it('[adr:gift-ideas#2] lets the receiver set an idea’s hearts, and shows its author who set them', async () => {
    const wanted = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ wish: idea({ want: 3 }) });
    });
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            ideasTheirs: [idea()],
            ideasMine: [
              idea({
                id: '0b0b0b0b-0000-4000-8000-000000000005',
                authorId: ME.id,
                want: 2,
                name: '围巾',
              }),
            ],
          }),
        ),
      [`POST /api/wishes/${idea().id}/want`]: wanted,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    const giving = await screen.findByRole('region', { name: '我想送 bo 的' });
    expect(within(giving).getByText(/bo 点了/)).toBeDefined();
    expect(within(giving).getByRole('img', { name: '想要程度 2/5' })).toBeDefined();
    expect(within(giving).queryByRole('button', { name: '3 颗心' })).toBeNull();
    openTab(screen.getByRole('tab', { name: '给我' }));
    const offered = screen.getByRole('region', { name: 'bo 想送我的' });
    // The first line of the note, the rest a tap away.
    expect(within(offered).queryByText('买大瓶的')).toBeNull();
    fireEvent.click(within(offered).getByRole('button', { name: '展开' }));
    expect(within(offered).getByText(/买大瓶的/)).toBeDefined();
    fireEvent.click(within(offered).getByRole('button', { name: '3 颗心' }));
    await waitFor(() => expect(wanted).toHaveBeenCalled());
    expect(JSON.parse(wanted.mock.calls[0]![0]!.body as string)).toMatchObject({ want: 3 });
    expect(within(offered).queryByRole('button', { name: '编辑' })).toBeNull();
  });

  it('[adr:gift-ideas#2] sends the same hearts again under a request whose answer was lost, other hearts as a new one', async () => {
    const sent: { requestId: string; want: number }[] = [];
    stub({
      'GET /api/wishes': () => Response.json(view({ ideasTheirs: [idea()] })),
      [`POST /api/wishes/${idea().id}/want`]: (init) => {
        sent.push(JSON.parse(init!.body as string));
        throw new TypeError('the answer was lost');
      },
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: '给我' }));
    const offered = screen.getByRole('region', { name: 'bo 想送我的' });
    const tap = async (hearts: number) => {
      fireEvent.click(within(offered).getByRole('button', { name: `${hearts} 颗心` }));
      await waitFor(() =>
        expect(within(offered).getByRole('button', { name: `${hearts} 颗心` })).toHaveProperty(
          'disabled',
          false,
        ),
      );
    };
    await tap(3);
    await tap(3);
    await tap(4);
    expect(sent.map((s) => s.want)).toEqual([3, 3, 4]);
    expect(sent[1]!.requestId).toBe(sent[0]!.requestId);
    expect(sent[2]!.requestId).not.toBe(sent[0]!.requestId);
  });

  it('[adr:gift-ideas#11] rests the phone switch on what is new in the fresh answer, not in the one cached from before', async () => {
    let theirs: object[] = [];
    stub({
      'GET /api/wishes': () => Response.json(view({ ideasTheirs: theirs })),
      'POST /api/space/seen': () => Response.json({ recorded: true }),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    const { router } = renderAt('/wishes', [...routes, { path: '/away', element: <p>away</p> }]);
    openTab(await screen.findByRole('tab', { name: '给我' }));
    await act(() => router.navigate('/away'));
    theirs = [idea({ unread: 'new', mark: 1 })];
    await act(() => router.navigate('/wishes'));
    openTab(await screen.findByRole('tab', { name: '给我' }));
    await waitFor(() =>
      expect(
        screen
          .getByRole('radio', { name: /TA 想送的 1/, hidden: true })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });

  it('[adr:gift-ideas#3] tells a wall gift off a list goes back to it, and says nothing of its thread going', async () => {
    const asked: string[] = [];
    vi.spyOn(window, 'confirm').mockImplementation((message) => {
      asked.push(String(message));
      return false;
    });
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            wall: [
              gift({
                authorId: ME.id,
                giverId: ME.id,
                receiverId: PARTNER.id,
                wishId: wish().id,
                thread: { id: '0d0d0d0d-0000-4000-8000-000000000001', unread: null, mark: 0 },
              }),
            ],
          }),
        ),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: /礼物墙/ }));
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    expect(asked).toEqual([
      '从礼物墙删除"花"？它会带着留言回到原来的清单上。已经备份到对方 Google Drive 的内容不会因此删除。',
    ]);
  });

  it('[adr:wishes-and-gifts#8] shows an item’s new picture after its old one failed to load', async () => {
    let image = 'https://img.example/s.jpg';
    stub({
      'GET /api/wishes': () =>
        Response.json(view({ theirs: [wish({ preview: { ...wish().preview, image } })] })),
      ...anniversaries(),
    });
    const { client } = renderAt('/wishes', routes);
    const theirs = await screen.findByRole('region', { name: 'bo 想要的' });
    fireEvent.error(within(theirs).getByRole('listitem').querySelector('img')!);
    await waitFor(() =>
      expect(within(theirs).getByRole('listitem').querySelector('img')).toBeNull(),
    );
    image = 'https://img.example/new.jpg';
    await act(() => client.invalidateQueries({ queryKey: ['wishes'] }));
    await waitFor(() =>
      expect(within(theirs).getByRole('listitem').querySelector('img')?.getAttribute('src')).toBe(
        image,
      ),
    );
  });

  it('[adr:gift-ideas#3] offers "送出了" to the giver and "收到了" to the receiver of each kind', async () => {
    const given = vi.fn(() => Response.json({ giftId: gift().id }));
    stub({
      'GET /api/wishes': () =>
        Response.json(
          view({
            theirs: [wish()],
            ideasMine: [idea({ authorId: ME.id })],
            mine: [
              wish({ id: '0b0b0b0b-0000-4000-8000-000000000003', authorId: ME.id, name: '书' }),
            ],
            ideasTheirs: [idea({ id: '0b0b0b0b-0000-4000-8000-000000000004', name: '花' })],
          }),
        ),
      [`POST /api/wishes/${wish().id}/given`]: given,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
    const theirs = await screen.findByRole('region', { name: 'bo 想要的' });
    const giving = screen.getByRole('region', { name: '我想送 bo 的' });
    expect(within(giving).getByRole('button', { name: '送出了' })).toBeDefined();
    expect(within(giving).getByRole('button', { name: '编辑' })).toBeDefined();
    fireEvent.click(within(theirs).getByRole('button', { name: '送出了' }));
    await waitFor(() => expect(given).toHaveBeenCalled());
    openTab(screen.getByRole('tab', { name: '给我' }));
    for (const name of ['我想要的', 'bo 想送我的']) {
      const list = screen.getByRole('region', { name });
      expect(within(list).getByRole('button', { name: '收到了' })).toBeDefined();
      expect(within(list).queryByRole('button', { name: '送出了' })).toBeNull();
    }
  });

  it('[adr:gift-ideas#4] records a gift off the lists, either way, from the wall', async () => {
    const recorded = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ gift: gift() });
    });
    stub({
      'GET /api/wishes': () => Response.json(view()),
      'POST /api/gifts/record': recorded,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: /礼物墙/ }));
    fireEvent.click(screen.getByRole('button', { name: '记一份礼物' }));
    const dialog = screen.getByRole('dialog', { name: '记一份礼物' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'bo 送给我' }));
    fireEvent.change(within(dialog).getByLabelText('名称'), { target: { value: '手套' } });
    fireEvent.change(within(dialog).getByLabelText('场合'), { target: { value: 'meeting' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '记下' }));
    await waitFor(() => expect(recorded).toHaveBeenCalled());
    expect(JSON.parse(recorded.mock.calls[0]![0]!.body as string)).toMatchObject({
      direction: 'received',
      name: '手套',
      link: null,
      date: null,
      occasion: 'meeting',
      anniversaryId: null,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
