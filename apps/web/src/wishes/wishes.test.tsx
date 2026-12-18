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
  preparing: [],
  wall: [],
  notes: [],
  threadNotes: [],
  ...over,
});
const routes = [{ path: '/wishes', element: <WishesPage /> }];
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
const spaces = () =>
  Response.json({
    spaces: [
      {
        id: '0e0e0e0e-0000-4000-8000-000000000009',
        participants: [
          { user: ME, authorSlot: 1 },
          { user: PARTNER, authorSlot: 2 },
        ],
      },
    ],
  });
/** The page with a live editor available: a socket, locks and the space's people. */
function withEditor(api: Record<string, (init: RequestInit) => Response | Promise<Response>>) {
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('navigator', { locks: stubLocks() });
  stubApi({
    'GET /api/spaces': spaces,
    'POST /api/space/seen': () => Response.json({ recorded: true }),
    'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    ...anniversaries(),
    ...api,
  });
}
const editable = () => document.querySelector('.ProseMirror')?.getAttribute('contenteditable');

describe('WishesPage', () => {
  it('[adr:wishes-and-gifts#8] loads the preview image without a referrer, falling back to the site name', async () => {
    stubApi({ 'GET /api/wishes': () => Response.json(view({ theirs: [wish()] })) });
    renderAt('/wishes', routes);
    const image = (await screen.findByText('羊毛围巾')).closest('a')!.querySelector('img')!;
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.getAttribute('src')).toBe('https://img.example/s.jpg');
    fireEvent.error(image);
    await waitFor(() =>
      expect(screen.getByText('羊毛围巾').closest('a')!.querySelector('img')).toBeNull(),
    );
    expect(screen.getByText('小店')).toBeDefined();
    expect(screen.getByRole('img', { name: '想要程度 4/5' })).toBeDefined();
  });

  it("marks the caller's own preparation on the partner's wish, and offers to start one otherwise", async () => {
    const prepared = vi.fn(() =>
      Response.json({ gift: gift({ status: 'preparing', revealed: null, date: null }) }),
    );
    stubApi({
      'GET /api/wishes': () =>
        Response.json(
          view({
            theirs: [
              wish(),
              wish({
                id: '0b0b0b0b-0000-4000-8000-000000000002',
                name: '书',
                preparingGiftId: gift().id,
              }),
            ],
          }),
        ),
      'POST /api/gifts': prepared,
    });
    renderAt('/wishes', routes);
    expect((await screen.findByText(/你在准备/)).textContent).toBe('你在准备 · 写卡片、揭晓');
    fireEvent.click(screen.getByRole('button', { name: '我在准备' }));
    await waitFor(() => expect(prepared).toHaveBeenCalled());
  });

  it('[adr:space-records#9] reports a new record once it has been on screen for a second, at its mark', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const reported = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ recorded: true });
    });
    stubApi({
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
    stubApi({
      'GET /api/wishes': () =>
        Response.json(
          view({
            notes: [
              {
                type: 'wish',
                id: wish().id,
                name: '灰色围巾',
                deleted: { by: PARTNER.id, at: AT },
                acted: 'prepared',
                unread: null,
                mark: 1,
              },
            ],
          }),
        ),
    });
    renderAt('/wishes', routes);
    expect((await screen.findByText(/删了/)).textContent).toContain(
      'bo 删了"灰色围巾"（你在准备）',
    );
  });

  it('[adr:wishes-and-gifts#9] is read-only after unbinding: a notice and no writing controls', async () => {
    stubApi({
      'GET /api/wishes': () =>
        Response.json(view({ readOnly: true, mine: [wish({ authorId: ME.id })], wall: [gift()] })),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    expect(await screen.findByText('已解绑，记录只读')).toBeDefined();
    for (const tab of ['我的心愿', '悄悄准备', '礼物墙']) {
      openTab(screen.getByRole('tab', { name: tab }));
      for (const name of ['许个愿', '收到了', '编辑', '删除', '准备一份惊喜', '修改'])
        expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByText('花')).toBeDefined();
    expect(screen.queryByLabelText('日期')).toBeNull();
  });

  it('says a deleted wish or wall gift stays in the partner’s Drive, but not for a gift only being prepared', async () => {
    const asked: string[] = [];
    vi.stubGlobal('confirm', (message: string) => {
      asked.push(message);
      return false;
    });
    stubApi({
      'GET /api/wishes': () =>
        Response.json(
          view({
            mine: [wish({ authorId: ME.id })],
            preparing: [
              gift({
                id: '0c0c0c0c-0000-4000-8000-000000000002',
                authorId: ME.id,
                giverId: ME.id,
                receiverId: PARTNER.id,
                name: '书',
                status: 'preparing',
                revealed: null,
                date: null,
              }),
            ],
            wall: [gift({ authorId: ME.id, giverId: ME.id, receiverId: PARTNER.id })],
          }),
        ),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const note = '已经备份到对方 Google Drive 的内容不会因此删除。';
    openTab(await screen.findByRole('tab', { name: '我的心愿' }));
    // Asking whether the partner wrote in a thread comes first (wish-threads D6).
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(asked).toHaveLength(1));
    openTab(screen.getByRole('tab', { name: '悄悄准备' }));
    fireEvent.click(await screen.findByRole('button', { name: '取消准备' }));
    openTab(screen.getByRole('tab', { name: /礼物墙/ }));
    fireEvent.click(await screen.findByRole('button', { name: '修改' }));
    fireEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked).toEqual([
      `删除"灰色围巾"？${note}`,
      '取消准备？TA 不会知道。',
      `从礼物墙删除"花"？${note}`,
    ]);
  });

  it('says why a write was refused and keeps the request ID for sending again', async () => {
    const bodies: string[] = [];
    let attempts = 0;
    stubApi({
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
    openTab(await screen.findByRole('tab', { name: '我的心愿' }));
    fireEvent.click(await screen.findByRole('button', { name: '收到了' }));
    expect((await screen.findByRole('alert')).textContent).toBe('已解绑，记录只读');
    fireEvent.click(screen.getByRole('button', { name: '收到了' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toBe(bodies[0]);
  });

  it('[adr:anniversaries#6] filters the gift wall by who gave it and by occasion, a deleted anniversary by the name the gift kept', async () => {
    const MET = '0d0d0d0d-0000-4000-8000-000000000001';
    const GONE = '0d0d0d0d-0000-4000-8000-000000000002';
    stubApi({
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

  it('[adr:digital-paper-interface#2] adds a wish from its dialog, keeping what was typed when closed unsent, then shows my list', async () => {
    const created = vi.fn((init: RequestInit | undefined) => {
      void init;
      return Response.json({ wish: wish({ authorId: ME.id }) });
    });
    stubApi({
      'GET /api/wishes': () => Response.json(view()),
      'POST /api/wishes': created,
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
    });
    renderAt('/wishes', routes);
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
      name: '灰色围巾',
      want: 3,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('tab', { name: '我的心愿' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });

  it('[adr:digital-paper-interface#2] keeps a half-written card across tab switches', async () => {
    stubApi({
      'GET /api/wishes': () =>
        Response.json(
          view({ preparing: [gift({ status: 'preparing', revealed: null, giverId: ME.id })] }),
        ),
    });
    renderAt('/wishes', routes);
    openTab(await screen.findByRole('tab', { name: '悄悄准备' }));
    fireEvent.click(screen.getByRole('button', { name: '写卡片' }));
    fireEvent.paste(screen.getByRole('textbox', { name: '卡片' }), {
      clipboardData: { getData: () => '冬天**快乐**' },
    });
    openTab(screen.getByRole('tab', { name: '礼物墙' }));
    openTab(screen.getByRole('tab', { name: '悄悄准备' }));
    expect(screen.getByRole('textbox', { name: '卡片' }).textContent).toBe('冬天**快乐**');
  });

  it('marks the tabs holding something new, and jumps into the tab of the first one', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    stubApi({
      'GET /api/wishes': () => Response.json(view({ wall: [gift({ unread: 'new', mark: 1 })] })),
      'POST /api/space/seen': () => Response.json({ recorded: true }),
      'GET /api/space/unread': () => Response.json({ features: { wishes: 0 } }),
      ...anniversaries(),
    });
    renderAt('/wishes', routes);
    const wall = await screen.findByRole('tab', { name: /礼物墙/ });
    expect(within(wall).getByRole('img', { name: '有新内容' })).toBeDefined();
    expect(
      within(screen.getByRole('tab', { name: /的心愿/, selected: true })).queryByRole('img'),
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
    const mine = await screen.findByRole('tab', { name: /我的心愿/ });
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
    openTab(screen.getByRole('tab', { name: /我的心愿/ }));
    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0]![0]).toContain('TA 在这里留的言也会一起消失');
  });
});
