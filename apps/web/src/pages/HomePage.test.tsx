import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { noRelationship, renderAt, signedIn, stubApi } from '../../test/render.tsx';
import { ME, PARTNER, SPACE, space } from '../../test/relationship.ts';

const today = new Intl.DateTimeFormat('en-CA').format(new Date());
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const DIARY = '7c1d2b8e-3f4a-4b5c-8d6e-9f0a1b2c3d4e';
const EPOCH = '8d2e3c9f-4a5b-4c6d-9e7f-0a1b2c3d4e5f';

const bound = {
  'GET /api/binding': () =>
    Response.json({
      binding: { space: space(), periodId: SPACE },
      invitation: null,
      invitationsForMe: [],
    }),
  'GET /api/spaces': () => Response.json({ spaces: [space()] }),
  'GET /api/pokes': () => Response.json({ received: null }),
  'GET /api/clocks': () =>
    Response.json({
      me: { timezone: zone, sleep: null },
      partner: { user: { id: PARTNER, displayName: 'bob' }, timezone: zone, sleep: null },
    }),
};

/** The day list and the unread search as the home asks for them: nothing written yet. */
const lists = {
  'GET /api/days': () => Response.json({ days: [], nextBefore: null, nextAfter: null }),
  'GET /api/days/next-unread': () => Response.json({ date: null }),
};

const own = (excerpt: string, unread = false) => ({
  diaryId: DIARY,
  excerpt,
  updatedAt: '2026-10-27T08:00:00Z',
  hasText: true,
  unread,
  sharedWithPartner: true,
  writing: false,
  partnerWriting: false,
});
const theirs = (excerpt: string, unread: boolean) => ({
  diaryId: DIARY,
  epochId: EPOCH,
  share: 'live',
  excerpt,
  updatedAt: '2026-10-27T08:00:00Z',
  hasText: true,
  unread,
  writing: false,
  partnerWriting: false,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('HomePage', () => {
  it('[adr:digital-paper-interface#9] [adr:opening-book-home#1] lists the recent dates with who wrote and new content, never their text', async () => {
    stubApi({
      ...noRelationship,
      ...bound,
      ...lists,
      'GET /api/me': signedIn('alice'),
      'GET /api/days': () =>
        Response.json({
          days: [
            { diaryDate: today, mine: own('今天下雨'), partner: theirs('我这边天晴', true) },
            { diaryDate: '2026-10-20', mine: own('只给自己看的一句'), partner: null },
          ],
          nextBefore: null,
          nextAfter: null,
        }),
    });
    renderAt('/');
    const recent = await screen.findByRole('region', { name: '最近的几页' });
    const first = await within(recent).findByRole('link', { name: /今天/ });
    expect(first.getAttribute('href')).toBe(`/days/${today}`);
    expect(first.textContent).toContain('你和bob都写了');
    expect(first.textContent).toContain('bob有新内容');
    const second = within(recent).getByRole('link', { name: /10 月 20 日/ });
    expect(second.textContent).toContain('你写了');
    expect(second.textContent).not.toContain('新内容');
    expect(screen.queryByText(/今天下雨|我这边天晴|只给自己看的一句/)).toBeNull();
  });

  it("[adr:opening-book-home#3] leads to today's diary to write, and to all diaries", async () => {
    stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    const { router } = renderAt('/');
    const write = await screen.findByRole('link', { name: '继续写今天' });
    expect(write.getAttribute('href')).toBe(`/days/${today}`);
    expect(screen.getByRole('link', { name: '所有日记' }).getAttribute('href')).toBe('/days');

    fireEvent.click(write);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/days/${today}`));
    expect(router.state.location.state).toEqual({ edit: true });
  });

  it('fills the empty recent pages with a card that leads to writing today', async () => {
    stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    const { router } = renderAt('/');
    const recent = await screen.findByRole('region', { name: '最近的几页' });
    expect(await within(recent).findByText('还没有日记，从今天开始写吧')).toBeDefined();
    const write = within(recent).getByRole('link', { name: '写今天' });
    expect(write.getAttribute('href')).toBe(`/days/${today}`);

    fireEvent.click(write);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/days/${today}`));
    expect(router.state.location.state).toEqual({ edit: true });
  });

  it("opens all diaries at the partner's nearest unread date, only when there is one", async () => {
    stubApi({
      ...noRelationship,
      ...bound,
      ...lists,
      'GET /api/me': signedIn('alice'),
      'GET /api/days/next-unread': () => Response.json({ date: '2026-10-21' }),
    });
    const { router } = renderAt('/');
    fireEvent.click(await screen.findByRole('link', { name: '读bob的新内容' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/days'));
    expect(router.state.location.state).toEqual({ feed: { date: '2026-10-21', offset: 0 } });
  });

  it('offers nothing to read when nothing is unread', async () => {
    stubApi({ ...noRelationship, ...bound, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('TA 那边')).toBeDefined();
    await waitFor(() => expect(screen.getByText('还没有日记，从今天开始写吧')).toBeDefined());
    expect(screen.queryByRole('link', { name: /新内容/ })).toBeNull();
  });

  it('[adr:opening-book-home#5] offers the way to invite instead of the partner while unbound, without the invitation form', async () => {
    stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('还没有搭档')).toBeDefined();
    expect(screen.getByRole('link', { name: '邀请搭档' }).getAttribute('href')).toBe('/partner');
    expect(screen.queryByText('或者生成邀请链接')).toBeNull();
    expect(await screen.findByText('我这边')).toBeDefined();
    expect(screen.queryByText(/TA 那边|醒着/)).toBeNull();
  });

  it('[adr:opening-book-home#5] keeps the archived space and the way to invite after unbinding, without the partner', async () => {
    stubApi({
      ...noRelationship,
      ...lists,
      'GET /api/me': signedIn('alice'),
      'GET /api/spaces': () => Response.json({ spaces: [space('archived')] }),
    });
    renderAt('/');
    expect(
      (await screen.findByRole('link', { name: '与 bob 的空间（已解绑）' })).getAttribute('href'),
    ).toBe(`/spaces/${SPACE}`);
    expect(screen.getByRole('link', { name: '邀请搭档' }).getAttribute('href')).toBe('/partner');
    expect(screen.queryByText(/TA 那边|醒着/)).toBeNull();
  });

  it('shows the partner and no invitation while bound; the space is under 设置', async () => {
    stubApi({ ...noRelationship, ...bound, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('TA 那边')).toBeDefined();
    expect(screen.queryByText(/邀请/)).toBeNull();
  });

  it('[adr:home-anniversary-countdown#1] puts the countdown between the greeting and the buttons while bound, and reads no anniversaries unbound', async () => {
    const anniversaries = `GET /api/anniversaries?timezone=${encodeURIComponent(zone)}`;
    stubApi({
      ...noRelationship,
      ...bound,
      ...lists,
      'GET /api/me': signedIn('alice'),
      [anniversaries]: () =>
        Response.json({
          me: { id: '6f1c1d0e-0000-4000-8000-000000000001', displayName: 'alice' },
          partner: { id: PARTNER, displayName: 'bob' },
          readOnly: false,
          anniversaries: [],
          home: null,
          notes: [],
        }),
    });
    renderAt('/');
    const first = await screen.findByRole('link', { name: '记下第一天' });
    const greeting = screen.getByRole('heading', { level: 1 });
    const write = screen.getByRole('link', { name: '继续写今天' });
    const follows = (a: Node, b: Node) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(greeting, first) && follows(first, write)).toBe(true);
    cleanup();

    const fetchMock = stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('还没有搭档')).toBeDefined();
    expect(screen.getByText(/先写给自己，也可以邀请 TA 一起。/)).toBeDefined();
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContainEqual(
      expect.stringContaining('/api/anniversaries'),
    );
  });
  it("[adr:home-anniversary-countdown#8] dresses the giver's sill for the partner's birthday 5 days away", async () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const DAY = 86_400_000;
    const next = { startsAt: at(5 * DAY - 7_200_000), endsAt: at(6 * DAY - 7_200_000) };
    const date = next.startsAt.slice(0, 10);
    stubApi({
      ...noRelationship,
      ...bound,
      ...lists,
      'GET /api/me': signedIn('alice'),
      [`GET /api/anniversaries?timezone=${encodeURIComponent(zone)}`]: () =>
        Response.json({
          me: { id: ME, displayName: 'alice' },
          partner: { id: PARTNER, displayName: 'bob' },
          readOnly: false,
          anniversaries: [
            {
              id: '0d0d0d0d-0000-4000-8000-000000000001',
              authorId: ME,
              kind: 'birthday',
              birthdayOf: PARTNER,
              name: null,
              note: null,
              year: null,
              month: 1,
              day: 1,
              dateSet: null,
              showCount: false,
              countSet: null,
              reminder: 7,
              basis: 'partner',
              dayCount: null,
              next: { date, ...next, type: 'yearly', years: null, count: null, daysLeft: 5 },
              eitherSide: {
                date,
                type: 'yearly',
                years: null,
                count: null,
                own: next,
                partner: next,
              },
              due: true,
              revision: 1,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              unread: null,
              mark: 0,
            },
          ],
          home: null,
          notes: [],
        }),
    });
    renderAt('/');
    expect(await screen.findByText('5 天后')).toBeDefined();
    // One gift, on the viewer's window: the first of the two.
    const gift = screen.getByRole('button', { name: '看看礼物' });
    const [mine] = document.querySelectorAll('.mascot-window');
    expect(mine!.contains(gift)).toBe(true);
    expect(screen.getAllByRole('button', { name: '看看礼物' })).toHaveLength(1);
  });

  it('[adr:home-anniversary-countdown#8] leaves the sills bare while unbound', async () => {
    stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('还没有搭档')).toBeDefined();
    expect(
      screen.queryByRole('button', { name: /礼物|信封|台历|气球|蜡烛|花|小旗|派对帽|彩旗/ }),
    ).toBeNull();
  });

  it('[adr:home-anniversary-countdown#9] brings a drawn animal to one window only, the viewer’s own while unbound', async () => {
    // A constant draw of 0.6: an animal comes (< 3/4), a dog, on the partner's window (≥ 1/2).
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    stubApi({ ...noRelationship, ...bound, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('TA 那边')).toBeDefined();
    const windows = () => [...document.querySelectorAll('.mascot-window')];
    await waitFor(() =>
      expect(windows()[1]!.querySelector('button[aria-label="摸摸小狗"]')).not.toBeNull(),
    );
    expect(screen.getAllByRole('button', { name: /摸摸猫咪|摸摸小狗|逗逗小鸟/ })).toHaveLength(1);
    cleanup();

    stubApi({ ...noRelationship, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('还没有搭档')).toBeDefined();
    expect(screen.getAllByRole('button', { name: /摸摸猫咪|摸摸小狗|逗逗小鸟/ })).toHaveLength(1);
    expect(windows()[0]!.querySelector('button[aria-label="摸摸小狗"]')).not.toBeNull();
  });

  it('[adr:home-anniversary-countdown#9] brings the animal only once the binding has answered, straight to the window it drew', async () => {
    // A dog on the partner's window (see above); the binding answers only when released.
    vi.spyOn(Math, 'random').mockReturnValue(0.6);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    stubApi({
      ...noRelationship,
      ...bound,
      ...lists,
      'GET /api/me': signedIn('alice'),
      'GET /api/binding': async () => {
        await held;
        return bound['GET /api/binding']();
      },
    });
    renderAt('/');
    expect(await screen.findByRole('heading', { level: 1 })).toBeDefined();
    expect(document.querySelectorAll('.mascot-window')).toHaveLength(2);
    const animals = () => screen.queryAllByRole('button', { name: /摸摸猫咪|摸摸小狗|逗逗小鸟/ });
    expect(animals()).toEqual([]);

    release();
    expect(await screen.findByText('TA 那边')).toBeDefined();
    await waitFor(() => expect(animals()).toHaveLength(1));
    const [, theirs] = document.querySelectorAll('.mascot-window');
    expect(theirs!.contains(animals()[0]!)).toBe(true);
  });

  it('brings no animal on a draw of nobody', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    stubApi({ ...noRelationship, ...bound, ...lists, 'GET /api/me': signedIn('alice') });
    renderAt('/');
    expect(await screen.findByText('TA 那边')).toBeDefined();
    expect(screen.queryByRole('button', { name: /摸摸猫咪|摸摸小狗|逗逗小鸟/ })).toBeNull();
  });
});
