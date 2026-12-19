import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiErrorBody, routes, type ResponseOf } from '@between-pages/contracts';
import { buildApp } from './app.ts';
import { createDb, type Database } from './db/client.ts';
import { query, testDatabaseUrl } from '../test/db.ts';
import { testSessions } from '../test/diary.ts';

// Space records (space-records ADR), wishes and gifts (wishes-and-gifts ADR) and gift ideas
// (gift-ideas ADR) through the real router and real PostgreSQL.

const ORIGIN = 'http://localhost:5173';
const sessions = testSessions();
let database: Database;
let app: FastifyInstance;
beforeAll(async () => {
  if (!testDatabaseUrl) return;
  database = createDb(testDatabaseUrl);
  app = await buildApp({
    publicOrigin: ORIGIN,
    currentUser: sessions.currentUser,
    db: database.db,
  });
});
afterAll(async () => {
  await app?.close();
  await database?.close();
});

type Person = { id: string; cookie: string };
type Wishes = ResponseOf<'wishes'>;
const person = (name: string): Promise<Person> => sessions.signIn(name);
const path = (template: string, id: string) => template.replace(/:\w+/, id);

const get = (who: Person, url: string) =>
  app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
const send = (who: Person, method: 'POST' | 'PUT', url: string, payload: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie: who.cookie }, payload });
const codeOf = (res: { json: () => unknown }) => ApiErrorBody.parse(res.json()).error.code;
const ok = <T>(
  res: { statusCode: number; json: () => unknown; body: string },
  parse: (v: unknown) => T,
) => {
  expect(res.statusCode, res.body).toBe(200);
  return parse(res.json());
};

const view = async (who: Person): Promise<Wishes> => {
  const res = await get(who, routes.wishes.path);
  expect(res.headers['cache-control']).toBe('no-store');
  return ok(res, (v) => routes.wishes.response.parse(v));
};
const unreadOf = async (who: Person) =>
  ok(await get(who, routes.spaceUnread.path), (v) => routes.spaceUnread.response.parse(v)).features
    .wishes;
const wishInput = { name: '灰色围巾', link: null, note: '要羊毛的', want: 4 };
const createWish = async (who: Person, input: object = wishInput) =>
  ok(await send(who, 'POST', routes.createWish.path, { requestId: randomUUID(), ...input }), (v) =>
    routes.createWish.response.parse(v),
  ).wish;
const ideaInput = { kind: 'idea', name: '拍立得相纸', link: null, note: '她说过想拍', want: null };
const createIdea = (who: Person, input: object = {}) => createWish(who, { ...ideaInput, ...input });
const writeCard = (
  who: Person,
  giftId: string,
  text: string,
  expectedRevision: number | null = null,
) => send(who, 'PUT', path(routes.saveGiftCard.path, giftId), { expectedRevision, text });
const receive = (who: Person, wishId: string, requestId = randomUUID()) =>
  send(who, 'POST', path(routes.receiveWish.path, wishId), { requestId });
const give = (who: Person, wishId: string, requestId = randomUUID()) =>
  send(who, 'POST', path(routes.giveWish.path, wishId), { requestId });
const setWant = (who: Person, wishId: string, want: number | null) =>
  send(who, 'POST', path(routes.setIdeaWant.path, wishId), { requestId: randomUUID(), want });
const giftIdOf = (res: Parameters<typeof ok>[0]) =>
  ok(res, (v) => routes.receiveWish.response.parse(v)).giftId;
const recordGift = (who: Person, body: object) =>
  send(who, 'POST', routes.recordGift.path, {
    requestId: randomUUID(),
    direction: 'given',
    name: '一束花',
    link: null,
    date: null,
    occasion: null,
    anniversaryId: null,
    ...body,
  });
const deleteGift = (who: Person, giftId: string) =>
  send(who, 'POST', path(routes.deleteGift.path, giftId), { requestId: randomUUID() });
/** Today in a zone, as the server dates a gift (gift-ideas D5). */
const todayIn = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format();
const seen = (who: Person, records: { type: string; id: string; mark: number }[]) =>
  send(who, 'POST', routes.reportSeen.path, { records });

async function bind(a: Person, b: Person) {
  const invited = await send(a, 'POST', routes.createInvitation.path, {
    requestId: randomUUID(),
    sharingSelection: null,
  });
  const { token } = routes.createInvitation.response.parse(invited.json());
  const accepted = await send(b, 'POST', routes.acceptInvitation.path, {
    token,
    sharingSelection: null,
  });
  expect(accepted.statusCode).toBe(200);
  return routes.acceptInvitation.response.parse(accepted.json()).binding;
}
const unbind = async (who: Person, binding: { space: { id: string }; periodId: string }) =>
  expect(
    (
      await send(who, 'POST', path(routes.unbind.path, binding.space.id), {
        expectedPeriodId: binding.periodId,
      })
    ).statusCode,
  ).toBe(200);
async function pair() {
  const a = await person('A');
  const b = await person('B');
  return { a, b, binding: await bind(a, b) };
}

describe.runIf(testDatabaseUrl)('space records and wishes', () => {
  it('[adr:space-records#10] an account never bound gets no space feature', async () => {
    const loner = await person('C');
    expect(codeOf(await get(loner, routes.wishes.path))).toBe('NOT_FOUND');
    expect(codeOf(await get(loner, routes.spaceUnread.path))).toBe('NOT_FOUND');
    const created = await send(loner, 'POST', routes.createWish.path, {
      requestId: randomUUID(),
      ...wishInput,
    });
    expect(codeOf(created)).toBe('NOT_FOUND');
  });

  it('[adr:wishes-and-gifts#1] [adr:space-records#3] only the wisher changes or deletes a wish; want is 1–5', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    expect(wish).toMatchObject({ authorId: a.id, name: '灰色围巾', want: 4, revision: 1 });

    const edit = { expectedRevision: 1, ...wishInput, name: '蓝色围巾' };
    expect(codeOf(await send(b, 'PUT', path(routes.editWish.path, wish.id), edit))).toBe(
      'NOT_FOUND',
    );
    const removed = await send(b, 'POST', path(routes.deleteWish.path, wish.id), {
      requestId: randomUUID(),
    });
    expect(codeOf(removed)).toBe('NOT_FOUND');
    expect(codeOf(await receive(b, wish.id))).toBe('NOT_FOUND');

    for (const want of [0, 6, 2.5])
      expect(
        codeOf(await send(a, 'PUT', path(routes.editWish.path, wish.id), { ...edit, want })),
      ).toBe('VALIDATION_FAILED');
    const edited = ok(await send(a, 'PUT', path(routes.editWish.path, wish.id), edit), (v) =>
      routes.editWish.response.parse(v),
    ).wish;
    expect(edited).toMatchObject({ name: '蓝色围巾', revision: 2 });
    // [adr:space-records#3] an edit from an older revision does not overwrite the newer one.
    expect(codeOf(await send(a, 'PUT', path(routes.editWish.path, wish.id), edit))).toBe(
      'RECORD_STALE',
    );
    expect((await view(b)).theirs.map((w) => w.name)).toEqual(['蓝色围巾']);
  });

  it('[adr:space-records#2] the author comes from the session; a request naming one is refused', async () => {
    const { a, b } = await pair();
    const named = await send(a, 'POST', routes.createWish.path, {
      requestId: randomUUID(),
      ...wishInput,
      authorId: b.id,
    });
    expect(codeOf(named)).toBe('VALIDATION_FAILED');
    const wish = await createWish(a);
    const [row] = await query<{ author_id: string }>('select author_id from wishes where id = $1', [
      wish.id,
    ]);
    expect(row!.author_id).toBe(a.id);
  });

  it('a creation sent twice is stored once; the same request ID with other content is refused', async () => {
    const { a } = await pair();
    const body = { requestId: randomUUID(), ...wishInput };
    const first = await send(a, 'POST', routes.createWish.path, body);
    const again = await send(a, 'POST', routes.createWish.path, body);
    expect(again.json()).toEqual(first.json());
    const racing = { requestId: randomUUID(), ...wishInput };
    const both = await Promise.all(
      [1, 2].map(() => send(a, 'POST', routes.createWish.path, racing)),
    );
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect((await view(a)).mine).toHaveLength(2);
    const other = await send(a, 'POST', routes.createWish.path, { ...body, name: '别的' });
    expect(codeOf(other)).toBe('VALIDATION_FAILED');
  });

  it('[adr:gift-ideas#1] [adr:gift-ideas#8] an idea is seen by both on its own list; only its author changes or deletes it', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const idea = await createIdea(a);
    expect(idea).toMatchObject({ kind: 'idea', authorId: a.id, want: null, wantSet: null });
    expect(wish).toMatchObject({ kind: 'wish', wantSet: null, preparingGiftId: null });

    const mine = await view(a);
    expect([mine.mine, mine.ideasMine, mine.theirs, mine.ideasTheirs].map((l) => l.length)).toEqual(
      [1, 1, 0, 0],
    );
    const theirs = await view(b);
    expect(theirs.theirs.map((w) => w.id)).toEqual([wish.id]);
    expect(theirs.ideasTheirs).toEqual([
      expect.objectContaining({ id: idea.id, name: '拍立得相纸', unread: 'new' }),
    ]);
    expect(theirs.preparing).toEqual([]);
    // [adr:gift-ideas#8] unread like a wish: the receiver's dot counts the new idea.
    expect(await unreadOf(b)).toBe(2);

    const edit = { expectedRevision: 1, name: '相纸', link: null, note: null, want: null };
    expect(codeOf(await send(b, 'PUT', path(routes.editWish.path, idea.id), edit))).toBe(
      'NOT_FOUND',
    );
    expect(
      codeOf(
        await send(b, 'POST', path(routes.deleteWish.path, idea.id), { requestId: randomUUID() }),
      ),
    ).toBe('NOT_FOUND');
    const edited = ok(await send(a, 'PUT', path(routes.editWish.path, idea.id), edit), (v) =>
      routes.editWish.response.parse(v),
    ).wish;
    expect(edited).toMatchObject({ kind: 'idea', name: '相纸', revision: 2 });
    expect((await view(b)).ideasTheirs[0]).toMatchObject({ name: '相纸', unread: 'new' });
    const removed = await send(a, 'POST', path(routes.deleteWish.path, idea.id), {
      requestId: randomUUID(),
    });
    expect(removed.statusCode).toBe(200);
    expect((await view(b)).ideasTheirs).toEqual([]);
  });

  it('[adr:gift-ideas#2] only the receiver sets an idea’s hearts, each an action; its author’s edits leave them', async () => {
    const { a, b } = await pair();
    // An idea's author sends no hearts, on creating or editing.
    const hearted = await send(a, 'POST', routes.createWish.path, {
      requestId: randomUUID(),
      ...ideaInput,
      want: 3,
    });
    expect(codeOf(hearted)).toBe('VALIDATION_FAILED');
    const idea = await createIdea(a);
    const wish = await createWish(a);
    expect(codeOf(await setWant(a, idea.id, 3))).toBe('NOT_FOUND');
    expect(codeOf(await setWant(b, wish.id, 3))).toBe('NOT_FOUND');

    const set = ok(await setWant(b, idea.id, 3), (v) => routes.setIdeaWant.response.parse(v)).wish;
    expect(set).toMatchObject({ want: 3, wantSet: { by: b.id } });
    // Unread for the idea's author as an action.
    expect((await view(a)).ideasMine[0]).toMatchObject({ want: 3, unread: 'acted' });

    const edit = { expectedRevision: 1, name: '相纸', link: null, note: null };
    expect(
      codeOf(await send(a, 'PUT', path(routes.editWish.path, idea.id), { ...edit, want: 5 })),
    ).toBe('VALIDATION_FAILED');
    const edited = ok(
      await send(a, 'PUT', path(routes.editWish.path, idea.id), { ...edit, want: null }),
      (v) => routes.editWish.response.parse(v),
    ).wish;
    expect(edited).toMatchObject({ name: '相纸', want: 3, wantSet: { by: b.id } });

    expect((await setWant(b, idea.id, null)).statusCode).toBe(200);
    expect((await view(a)).ideasMine[0]).toMatchObject({ want: null, wantSet: { by: b.id } });
    const actions = await query<{ kind: string; actor_id: string }>(
      'select kind, actor_id from space_actions where record_id = $1 order by seq',
      [idea.id],
    );
    expect(actions).toEqual([
      { kind: 'set_want', actor_id: b.id },
      { kind: 'set_want', actor_id: b.id },
    ]);
  });

  it('[adr:gift-ideas#3] [adr:wishes-and-gifts#4] "收到了" by the receiver or "送出了" by the giver: whichever comes first makes the one gift', async () => {
    const { a, b } = await pair();
    // Only the receiver receives and only the giver gives, for a wish and for an idea.
    const wish = await createWish(a);
    const idea = await createIdea(b, { name: '耳机' });
    expect(codeOf(await receive(b, wish.id))).toBe('NOT_FOUND');
    expect(codeOf(await give(a, wish.id))).toBe('NOT_FOUND');
    expect(codeOf(await receive(b, idea.id))).toBe('NOT_FOUND');
    expect(codeOf(await give(a, idea.id))).toBe('NOT_FOUND');

    const [byGiver, byReceiver] = await Promise.all([give(b, wish.id), receive(a, wish.id)]);
    const giftId = giftIdOf(byGiver);
    expect(giftIdOf(byReceiver)).toBe(giftId);
    // Sent again, or by the other side later: the same gift, nothing new.
    expect(giftIdOf(await give(b, wish.id))).toBe(giftId);
    const ideaGift = giftIdOf(await receive(a, idea.id));
    expect(giftIdOf(await give(b, idea.id))).toBe(ideaGift);

    const wall = (await view(a)).wall;
    expect(wall.map((g) => g.id).sort()).toEqual([giftId, ideaGift].sort());
    for (const gift of wall)
      expect(gift).toMatchObject({ giverId: b.id, receiverId: a.id, status: 'revealed' });
    const fromWish = wall.find((g) => g.id === giftId)!;
    expect(fromWish.authorId).toBe(fromWish.revealed!.by);
    expect(wall.find((g) => g.id === ideaGift)).toMatchObject({ authorId: a.id, name: '耳机' });
    expect((await view(a)).mine).toEqual([]);
    expect((await view(a)).ideasTheirs).toEqual([]);
    const made = await query<{ n: number }>(
      'select count(*)::int as n from gifts where wish_id = any($1)',
      [[wish.id, idea.id]],
    );
    expect(made[0]!.n).toBe(2);
    const actions = await query<{ n: number }>(
      "select count(*)::int as n from space_actions where record_id = any($1) and kind in ('receive', 'give')",
      [[wish.id, idea.id]],
    );
    expect(actions[0]!.n).toBe(2);
  });

  it('[adr:gift-ideas#3] a gift deleted from the wall puts its item back on the list, by whoever put it there', async () => {
    const { a, b } = await pair();
    // B gives A's wish, then takes the gift off the wall: A's wish is back, nothing lost.
    const wish = await createWish(a);
    const giftId = giftIdOf(await give(b, wish.id));
    expect(codeOf(await deleteGift(a, giftId))).toBe('NOT_FOUND');
    expect((await deleteGift(b, giftId)).statusCode).toBe(200);
    const back = await view(a);
    expect(back.wall).toEqual([]);
    expect(back.mine).toEqual([expect.objectContaining({ id: wish.id, name: '灰色围巾' })]);
    // On the list again it goes to the wall again, as a new gift.
    const again = giftIdOf(await receive(a, wish.id));
    expect(again).not.toBe(giftId);
    expect((await view(b)).wall.map((g) => g.id)).toEqual([again]);
  });

  it('[adr:gift-ideas#4] [adr:wishes-and-gifts#5] either records a gift off the lists; the recorder is its author and only the giver writes its card', async () => {
    const { a, b } = await pair();
    const given = ok(await recordGift(a, { name: '一束花' }), (v) =>
      routes.recordGift.response.parse(v),
    ).gift;
    expect(given).toMatchObject({ authorId: a.id, giverId: a.id, receiverId: b.id, wishId: null });
    const received = ok(
      await recordGift(a, { direction: 'received', name: '围巾', date: '2026-02-14' }),
      (v) => routes.recordGift.response.parse(v),
    ).gift;
    expect(received).toMatchObject({
      authorId: a.id,
      giverId: b.id,
      receiverId: a.id,
      date: '2026-02-14',
      revealed: { by: a.id },
    });
    // The giver writes the card on a gift the receiver recorded; the receiver cannot.
    expect(codeOf(await writeCard(a, received.id, '我写的'))).toBe('NOT_FOUND');
    expect((await writeCard(b, received.id, '补一张卡片')).statusCode).toBe(200);
    expect(codeOf(await writeCard(b, given.id, '不是我送的'))).toBe('NOT_FOUND');
    const wall = (await view(a)).wall;
    expect(wall.find((g) => g.id === received.id)!.card).toMatchObject({
      text: '补一张卡片',
      unread: 'new',
    });
    // Only the recorder deletes it.
    expect(codeOf(await deleteGift(b, received.id))).toBe('NOT_FOUND');
    // At most one occasion, and the same request ID answers the same gift.
    expect(codeOf(await recordGift(a, { occasion: 'holiday', anniversaryId: randomUUID() }))).toBe(
      'VALIDATION_FAILED',
    );
    const requestId = randomUUID();
    const once = await recordGift(b, { requestId, occasion: 'meeting' });
    expect((await recordGift(b, { requestId, occasion: 'meeting' })).json()).toEqual(once.json());
  });

  it('[adr:gift-ideas#5] a gift is dated the receiver’s local day, else the actor’s, else UTC', async () => {
    const { a, b } = await pair();
    // Fourteen hours ahead of UTC and eleven behind: never the same day.
    await query(
      `update users set timezone = 'Pacific/Kiritimati', timezone_updated_at = now() where id = $1`,
      [a.id],
    );
    await query(
      `update users set timezone = 'Pacific/Pago_Pago', timezone_updated_at = now() where id = $1`,
      [b.id],
    );
    const wish = await createWish(a);
    const giftId = giftIdOf(await give(b, wish.id));
    const recorded = ok(await recordGift(a, {}), (v) => routes.recordGift.response.parse(v)).gift;
    const wall = (await view(a)).wall;
    expect(wall.find((g) => g.id === giftId)!.date).toBe(todayIn('Pacific/Kiritimati'));
    expect(recorded.date).toBe(todayIn('Pacific/Pago_Pago'));
    await query(`update users set timezone = null, timezone_updated_at = null where id = $1`, [
      a.id,
    ]);
    // The receiver never reported a zone: the giver's, who put it on the wall.
    const idea = await createIdea(b);
    const ideaGift = giftIdOf(await give(b, idea.id));
    expect((await view(a)).wall.find((g) => g.id === ideaGift)!.date).toBe(
      todayIn('Pacific/Pago_Pago'),
    );
  });

  it('[adr:gift-ideas#6] [adr:gift-ideas#10] [adr:wish-threads#5] nothing is private: no table keeps private_to, and the removed routes are gone', async () => {
    const columns = await query<{ table_name: string }>(
      "select table_name from information_schema.columns where column_name = 'private_to'",
    );
    expect(columns).toEqual([]);
    const { a } = await pair();
    const wish = await createWish(a);
    // An app still open from before asks to prepare a surprise or reveal: there is no such route.
    const surprise = await send(a, 'POST', '/api/gifts', {
      requestId: randomUUID(),
      wishId: null,
      name: '花',
      link: null,
    });
    expect([surprise.statusCode, codeOf(surprise)]).toEqual([404, 'NOT_FOUND']);
    const prepared = await send(a, 'POST', '/api/gifts', {
      requestId: randomUUID(),
      wishId: wish.id,
    });
    expect(codeOf(prepared)).toBe('NOT_FOUND');
    const revealed = await send(a, 'POST', `/api/gifts/${randomUUID()}/reveal`, {
      requestId: randomUUID(),
    });
    expect(codeOf(revealed)).toBe('NOT_FOUND');
    expect((await view(a)).wall).toEqual([]);
  });

  it('[adr:wishes-and-gifts#6] [adr:space-records#4] either person sets the wall date and occasion, each an action', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const { giftId } = ok(await receive(a, wish.id), (v) => routes.receiveWish.response.parse(v));
    const date = (who: Person, d: string) =>
      send(who, 'PUT', path(routes.setGiftDate.path, giftId), { requestId: randomUUID(), date: d });
    expect((await date(b, '2026-10-01')).statusCode).toBe(200);
    const occasion = await send(a, 'PUT', path(routes.setGiftOccasion.path, giftId), {
      requestId: randomUUID(),
      occasion: 'holiday',
      anniversaryId: null,
    });
    const gift = ok(occasion, (v) => routes.setGiftOccasion.response.parse(v)).gift;
    expect(gift).toMatchObject({ date: '2026-10-01', occasion: 'holiday' });
    expect(gift.dateSet!.by).toBe(b.id);
    expect(gift.occasionSet!.by).toBe(a.id);
    const actions = await query<{ kind: string; actor_id: string }>(
      'select kind, actor_id from space_actions where record_id = $1 order by seq',
      [giftId],
    );
    expect(actions).toEqual([
      { kind: 'set_date', actor_id: b.id },
      { kind: 'set_occasion', actor_id: a.id },
    ]);
    // Only registered action kinds are stored.
    await expect(
      query(
        `insert into space_actions (space_id, record_type, record_id, kind, actor_id, request_id, request_digest)
         select space_id, 'gift', id, 'repaint', author_id, gen_random_uuid(), 'x' from gifts where id = $1`,
        [giftId],
      ),
    ).rejects.toThrow(/space_actions_kind/);
  });

  it('[adr:space-records#4] an action whose history fails to append changes no state', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const { giftId } = ok(await receive(a, wish.id), (v) => routes.receiveWish.response.parse(v));
    const requestId = randomUUID();
    await query(`create function fail_history() returns trigger language plpgsql as $$
      begin raise exception 'injected'; end $$`);
    await query(`create trigger fail_history before insert on space_actions for each row
      when (new.request_id = '${requestId}') execute function fail_history()`);
    try {
      const failed = await send(b, 'PUT', path(routes.setGiftDate.path, giftId), {
        requestId,
        date: '2020-01-01',
      });
      expect(failed.statusCode).toBe(500);
    } finally {
      await query('drop trigger fail_history on space_actions');
      await query('drop function fail_history');
    }
    expect((await view(a)).wall[0]!.dateSet).toBeNull();
  });

  it('[adr:wishes-and-gifts#9] [adr:space-records#1] [adr:space-records#6] unbound: both read, nobody writes; rebinding restores it', async () => {
    const { a, b, binding } = await pair();
    const wish = await createWish(a);
    const idea = await createIdea(b);
    await unbind(a, binding);

    const archived = await view(a);
    expect(archived).toMatchObject({ readOnly: true });
    expect(archived.mine.map((w) => w.id)).toEqual([wish.id]);
    expect(archived.ideasTheirs.map((w) => w.id)).toEqual([idea.id]);
    expect(codeOf(await give(b, wish.id))).toBe('SPACE_READ_ONLY');
    expect(codeOf(await setWant(a, idea.id, 2))).toBe('SPACE_READ_ONLY');
    expect(
      codeOf(
        await send(a, 'POST', routes.createWish.path, { requestId: randomUUID(), ...wishInput }),
      ),
    ).toBe('SPACE_READ_ONLY');
    // Someone else never reaches these records.
    const c = await person('C');
    const d = await person('D');
    await bind(c, d);
    expect((await view(c)).theirs).toEqual([]);
    expect(codeOf(await give(c, wish.id))).toBe('NOT_FOUND');
    expect(codeOf(await receive(c, wish.id))).toBe('NOT_FOUND');
    expect(codeOf(await setWant(c, idea.id, 2))).toBe('NOT_FOUND');

    await bind(b, a);
    expect((await view(a)).readOnly).toBe(false);
    const giftId = giftIdOf(await give(b, wish.id));
    expect((await view(a)).wall.map((g) => g.id)).toEqual([giftId]);
  });

  it('[adr:space-records#5] a write and an unbinding wait for each other, so no write lands after the unbinding', async () => {
    const waitingOnLock = async () => {
      for (;;) {
        const [row] = await query<{ n: number }>(
          "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock'",
        );
        if (row!.n > 0) return;
      }
    };
    // An unbinding holds the period row: a write that started meanwhile is refused once it commits.
    {
      const { a, binding } = await pair();
      const unbinding = new pg.Client({ connectionString: testDatabaseUrl });
      await unbinding.connect();
      await unbinding.query('begin');
      await unbinding.query(
        'update binding_periods set ended_at = now(), ended_by = $1 where id = $2',
        [a.id, binding.periodId],
      );
      const write = send(a, 'POST', routes.createWish.path, {
        requestId: randomUUID(),
        ...wishInput,
      });
      await waitingOnLock();
      await unbinding.query('commit');
      await unbinding.end();
      expect(codeOf(await write)).toBe('SPACE_READ_ONLY');
    }
    // A write holds the period FOR SHARE: the unbinding waits until it has committed.
    {
      const { a, b, binding } = await pair();
      const writing = new pg.Client({ connectionString: testDatabaseUrl });
      await writing.connect();
      await writing.query('begin');
      await writing.query('select id from binding_periods where id = $1 for share', [
        binding.periodId,
      ]);
      let ended = false;
      const unbinding = send(b, 'POST', path(routes.unbind.path, binding.space.id), {
        expectedPeriodId: binding.periodId,
      }).then((res) => ((ended = true), res));
      await waitingOnLock();
      expect(ended).toBe(false);
      await writing.query('commit');
      await writing.end();
      expect((await unbinding).statusCode).toBe(200);
      expect(
        codeOf(
          await send(a, 'POST', routes.createWish.path, { requestId: randomUUID(), ...wishInput }),
        ),
      ).toBe('SPACE_READ_ONLY');
    }
  });

  it('[adr:space-records#7] deleting a record the partner acted on leaves them a note; one they never touched does not', async () => {
    const { a, b } = await pair();
    const hearted = await createIdea(a);
    const untouched = await createIdea(a, { name: '杯子' });
    expect((await setWant(b, hearted.id, 4)).statusCode).toBe(200);
    for (const idea of [hearted, untouched])
      await send(a, 'POST', path(routes.deleteWish.path, idea.id), { requestId: randomUUID() });
    expect((await view(b)).notes).toEqual([
      expect.objectContaining({
        type: 'wish',
        id: hearted.id,
        name: '拍立得相纸',
        acted: 'acted',
        unread: 'acted',
      }),
    ]);
    expect((await view(a)).notes).toEqual([]);

    // A wall gift whose date the partner set, then deleted by its author.
    const { giftId } = ok(await recordGift(a, { name: '杯子' }), (v) => ({
      giftId: routes.recordGift.response.parse(v).gift.id,
    }));
    await send(b, 'PUT', path(routes.setGiftDate.path, giftId), {
      requestId: randomUUID(),
      date: '2026-01-01',
    });
    await deleteGift(a, giftId);
    expect((await view(b)).notes.map((n) => [n.type, n.acted])).toEqual([
      ['gift', 'acted'],
      ['wish', 'acted'],
    ]);
  });

  it('[adr:space-records#9] unread is per record, read only up to what was on screen, and never shown to the other', async () => {
    const { a, b } = await pair();
    expect(await unreadOf(b)).toBe(0);
    const wish = await createWish(a);
    expect(await unreadOf(a)).toBe(0);
    expect(await unreadOf(b)).toBe(1);
    const loaded = (await view(b)).theirs[0]!;
    expect(loaded).toMatchObject({ unread: 'new', mark: 1 });

    // A edits after B's screen loaded; B's report covers only what B saw.
    await send(a, 'PUT', path(routes.editWish.path, wish.id), {
      expectedRevision: 1,
      ...wishInput,
      name: '红色围巾',
    });
    expect((await seen(b, [{ type: 'wish', id: wish.id, mark: loaded.mark }])).statusCode).toBe(
      200,
    );
    expect((await view(b)).theirs[0]).toMatchObject({ unread: 'edited', mark: 2 });
    expect(await unreadOf(b)).toBe(1);
    await seen(b, [{ type: 'wish', id: wish.id, mark: 2 }]);
    expect(await unreadOf(b)).toBe(0);
    // A lower mark from another device keeps the higher one.
    await seen(b, [{ type: 'wish', id: wish.id, mark: 1 }]);
    expect(await unreadOf(b)).toBe(0);
    // B's reading leaves A's answer as it was.
    expect((await view(a)).mine[0]).toMatchObject({ unread: null, mark: 0 });
  });
});
