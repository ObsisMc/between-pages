import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiErrorBody, routes, type ResponseOf } from '@between-pages/contracts';
import { buildApp } from './app.ts';
import { createDb, type Database } from './db/client.ts';
import { query, testDatabaseUrl } from '../test/db.ts';
import { client, edit, testSessions, textOf } from '../test/diary.ts';
import { connectSocket } from '../test/socket.ts';

// Threads under wishes (wish-threads ADR) through the real router, the real sync socket
// and real PostgreSQL.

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

const path = (template: string, id: string) => template.replace(/:\w+/, id);
const get = (who: Person, url: string) =>
  app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
const send = (who: Person, method: 'POST' | 'PUT', url: string, payload: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie: who.cookie }, payload });
const codeOf = (res: { json: () => unknown }) => ApiErrorBody.parse(res.json()).error.code;
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

async function pair() {
  const a = await sessions.signIn('A');
  const b = await sessions.signIn('B');
  const invited = await send(a, 'POST', routes.createInvitation.path, {
    requestId: randomUUID(),
    sharingSelection: null,
  });
  const { token } = routes.createInvitation.response.parse(invited.json());
  const accepted = await send(b, 'POST', routes.acceptInvitation.path, {
    token,
    sharingSelection: null,
  });
  const binding = routes.acceptInvitation.response.parse(accepted.json()).binding;
  return { a, b, binding };
}

const view = async (who: Person): Promise<Wishes> => {
  const res = await get(who, routes.wishes.path);
  expect(res.statusCode, res.body).toBe(200);
  return routes.wishes.response.parse(res.json());
};
const unreadOf = async (who: Person) =>
  routes.spaceUnread.response.parse((await get(who, routes.spaceUnread.path)).json()).features
    .wishes;
const createWish = async (who: Person, name = '灰色围巾') => {
  const res = await send(who, 'POST', routes.createWish.path, {
    requestId: randomUUID(),
    name,
    link: null,
    note: null,
    want: 3,
  });
  expect(res.statusCode, res.body).toBe(200);
  return routes.createWish.response.parse(res.json()).wish;
};
const openThread = (who: Person, wishId: string) =>
  send(who, 'POST', path(routes.openWishThread.path, wishId), {});
const threadOf = async (who: Person, wishId: string) => {
  const res = await openThread(who, wishId);
  expect(res.statusCode, res.body).toBe(200);
  return routes.openWishThread.response.parse(res.json()).thread;
};
const openView = async (who: Person, threadId: string) => {
  const res = await get(who, path(routes.wishThread.path, threadId));
  expect(res.statusCode, res.body).toBe(200);
  return routes.wishThread.response.parse(res.json());
};
const receive = (who: Person, wishId: string) =>
  send(who, 'POST', path(routes.receiveWish.path, wishId), { requestId: randomUUID() });
const give = (who: Person, wishId: string) =>
  send(who, 'POST', path(routes.giveWish.path, wishId), { requestId: randomUUID() });
const deleteWish = (who: Person, wishId: string) =>
  send(who, 'POST', path(routes.deleteWish.path, wishId), { requestId: randomUUID() });
const deleteGift = (who: Person, giftId: string) =>
  send(who, 'POST', path(routes.deleteGift.path, giftId), { requestId: randomUUID() });
const seen = (who: Person, records: { type: string; id: string; mark: number }[]) =>
  send(who, 'POST', routes.reportSeen.path, { records });
const wroteRows = async (threadId: string) => {
  const [row] = await query<{ n: number }>(
    `select count(*)::int n from space_actions
     where record_type = 'wish_thread' and record_id = $1 and kind = 'wrote'`,
    [threadId],
  );
  return row!.n;
};
const wishIn = (wishes: Wishes, wishId: string) =>
  [...wishes.mine, ...wishes.theirs].find((w) => w.id === wishId);

/** One writer of a thread on the real socket, with their own Yjs client. */
async function writer(who: Person, threadId: string, seedClient: number) {
  const opened = await openView(who, threadId);
  const socket = await connectSocket(app, who.cookie, ORIGIN);
  socket.send({
    v: 1,
    type: 'subscribe',
    diaryId: threadId,
    generationId: opened.generationId,
    knownSeq: opened.seq,
  });
  const first = await socket.next();
  const doc = client(seedClient, Buffer.from(opened.state, 'base64'));
  const answer = async () => {
    for (;;) {
      const message = await socket.next();
      if (message.type !== 'commit') return message;
    }
  };
  return {
    socket,
    first,
    submit(change: Parameters<typeof edit>[1], batchId: string = randomUUID()) {
      const update = edit(doc, change);
      socket.send({
        v: 1,
        type: 'submit',
        diaryId: threadId,
        batchId,
        generationId: opened.generationId,
        operations: [
          {
            operationId: randomUUID(),
            update: base64(update),
            writtenAt: '2026-12-18T09:00:00+08:00',
          },
        ],
      });
      return answer();
    },
  };
}

describe.runIf(testDatabaseUrl)('wish threads', () => {
  it("[adr:wish-threads#1] both write under a wish, and neither can delete the other's characters", async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const asker = await writer(b, thread.id, 401);
    expect(asker.first.type).toBe('synced');
    expect((await asker.submit((t) => t.insert(0, '哪个灰？'))).type).toBe('ack');

    const wisher = await writer(a, thread.id, 402);
    expect(wisher.first).toMatchObject({ type: 'synced', seq: 1 });
    expect((await wisher.submit((t) => t.insert(4, '深灰'))).type).toBe('ack');
    expect(await wisher.submit((t) => t.delete(0, 1))).toMatchObject({
      type: 'error',
      code: 'EDIT_REJECTED',
      reason: 'FOREIGN_DELETE',
    });
    expect(textOf(Buffer.from((await openView(b, thread.id)).state, 'base64'))).toBe(
      '哪个灰？深灰',
    );
    asker.socket.close();
    wisher.socket.close();
  });

  it('[adr:wish-threads#2] one thread per wish, made only on a listed wish, listed once written', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const both = await Promise.all([openThread(a, wish.id), openThread(b, wish.id)]);
    const ids = both.map((res) => {
      expect(res.statusCode, res.body).toBe(200);
      return routes.openWishThread.response.parse(res.json()).thread.id;
    });
    expect(ids[0]).toBe(ids[1]);
    const [threads] = await query<{ n: number }>(
      'select count(*)::int n from wish_threads where wish_id = $1',
      [wish.id],
    );
    expect(threads!.n).toBe(1);

    // Opened, nobody wrote: nobody's list shows it.
    expect(wishIn(await view(a), wish.id)?.thread).toBeNull();
    expect(wishIn(await view(b), wish.id)?.thread).toBeNull();
    const live = await writer(b, ids[0]!, 403);
    expect((await live.submit((t) => t.insert(0, '要几号？'))).type).toBe('ack');
    expect(wishIn(await view(a), wish.id)?.thread?.id).toBe(ids[0]);
    expect(wishIn(await view(b), wish.id)?.thread?.id).toBe(ids[0]);
    live.socket.close();

    const received = await createWish(a, '手套');
    expect((await receive(a, received.id)).statusCode).toBe(200);
    expect(codeOf(await openThread(b, received.id))).toBe('NOT_FOUND');
    const deleted = await createWish(a, '帽子');
    expect((await deleteWish(a, deleted.id)).statusCode).toBe(200);
    expect(codeOf(await openThread(a, deleted.id))).toBe('NOT_FOUND');
  });

  it('[adr:wish-threads#3] a commit waiting on a receipt, a deletion or unbinding is refused', async () => {
    const { a, b, binding } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const live = await writer(b, thread.id, 404);

    // A receipt in flight holds the thread's document lock, last in its order (D8).
    const receiving = new pg.Client({ connectionString: testDatabaseUrl });
    await receiving.connect();
    await receiving.query('begin');
    await receiving.query('select id from documents where id = $1 for update', [thread.id]);
    await receiving.query('update wishes set received_at = now(), received_by = $1 where id = $2', [
      a.id,
      wish.id,
    ]);
    const refused = live.submit((t) => t.insert(0, '晚了'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await receiving.query('commit');
    await receiving.end();
    expect(await refused).toMatchObject({ type: 'error', code: 'THREAD_CLOSED' });
    expect((await openView(a, thread.id)).seq).toBe(0);
    live.socket.close();

    const other = await createWish(a, '围巾二号');
    const otherThread = await threadOf(b, other.id);
    const deleting = await writer(b, otherThread.id, 405);
    expect((await deleteWish(a, other.id)).statusCode).toBe(200);
    expect(await deleting.submit((t) => t.insert(0, '还在吗'))).toMatchObject({
      type: 'error',
      code: 'NOT_FOUND',
    });
    deleting.socket.close();

    const last = await createWish(a, '围巾三号');
    const lastThread = await threadOf(a, last.id);
    const unbinding = await writer(a, lastThread.id, 406);
    const unbound = await send(b, 'POST', path(routes.unbind.path, binding.space.id), {
      expectedPeriodId: binding.periodId,
    });
    expect(unbound.statusCode).toBe(200);
    expect(await unbinding.submit((t) => t.insert(0, '解绑了'))).toMatchObject({
      type: 'error',
      code: 'SPACE_READ_ONLY',
    });
    expect(codeOf(await openThread(a, last.id))).toBe('SPACE_READ_ONLY');
    unbinding.socket.close();
  });

  it('[adr:wish-threads#4] [adr:gift-ideas#3] received, a thread is read-only on the wall; the gift deleted, it is back with its wish; the wish deleted, it is gone', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const live = await writer(b, thread.id, 407);
    const batchId = randomUUID();
    expect((await live.submit((t) => t.insert(0, '尺码？'), batchId)).type).toBe('ack');
    const received = await receive(a, wish.id);
    expect(received.statusCode).toBe(200);
    const { giftId } = routes.receiveWish.response.parse(received.json());

    for (const who of [a, b]) {
      const onWall = (await view(who)).wall.find((g) => g.id === giftId);
      expect(onWall?.thread?.id).toBe(thread.id);
      expect(await openView(who, thread.id)).toMatchObject({ closed: true, readOnly: false });
    }
    expect(await live.submit((t) => t.insert(0, '再问'))).toMatchObject({
      type: 'error',
      code: 'THREAD_CLOSED',
    });
    live.socket.close();

    // The receipt made the gift, so the wisher may delete it: the wish is listed again and
    // its thread takes text again (gift-ideas D3).
    expect((await deleteGift(a, giftId)).statusCode).toBe(200);
    for (const who of [a, b]) {
      expect(wishIn(await view(who), wish.id)?.thread?.id).toBe(thread.id);
      expect((await openView(who, thread.id)).closed).toBe(false);
    }
    expect((await deleteWish(a, wish.id)).statusCode).toBe(200);
    for (const who of [a, b])
      expect((await get(who, path(routes.wishThread.path, thread.id))).statusCode).toBe(404);
    const receipt = await get(b, `/api/diaries/${thread.id}/receipt?batchId=${batchId}`);
    expect(receipt.statusCode, receipt.body).toBe(200);

    const socket = await connectSocket(app, b.cookie, ORIGIN);
    socket.send({
      v: 1,
      type: 'subscribe',
      diaryId: thread.id,
      generationId: (
        await query<{ g: string }>('select generation_id g from documents where id = $1', [
          thread.id,
        ])
      )[0]!.g,
      knownSeq: 0,
    });
    expect(await socket.next()).toMatchObject({ type: 'error', code: 'NOT_FOUND' });
    socket.close();
  });

  it('[adr:gift-ideas#8] an idea has a thread as a wish does, read-only on the wall once given', async () => {
    const { a, b } = await pair();
    const created = await send(b, 'POST', routes.createWish.path, {
      requestId: randomUUID(),
      kind: 'idea',
      name: '拍立得相纸',
      link: null,
      note: null,
      want: null,
    });
    expect(created.statusCode, created.body).toBe(200);
    const idea = routes.createWish.response.parse(created.json()).wish;
    const thread = await threadOf(a, idea.id);
    const live = await writer(a, thread.id, 411);
    expect((await live.submit((t) => t.insert(0, '要彩色的'))).type).toBe('ack');
    live.socket.close();
    expect((await view(b)).ideasMine[0]!.thread).toMatchObject({ id: thread.id, unread: 'acted' });

    const given = await give(b, idea.id);
    expect(given.statusCode, given.body).toBe(200);
    const { giftId } = routes.giveWish.response.parse(given.json());
    expect((await view(a)).wall.find((g) => g.id === giftId)?.thread?.id).toBe(thread.id);
    expect((await openView(a, thread.id)).closed).toBe(true);
  });

  it('[adr:wish-threads#6] what the partner writes is unread once a round, cleared by opening, not by the wish', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const live = await writer(b, thread.id, 408);
    expect((await live.submit((t) => t.insert(0, '一'))).type).toBe('ack');
    expect((await live.submit((t) => t.insert(1, '二'))).type).toBe('ack');
    expect(await wroteRows(thread.id)).toBe(1);

    let mine = wishIn(await view(a), wish.id)!;
    expect(mine.thread).toMatchObject({ unread: 'acted', mark: 1 });
    expect(wishIn(await view(b), wish.id)!.thread?.unread).toBeNull();
    const counted = await unreadOf(a);
    expect(counted).toBeGreaterThan(0);

    // The wish on screen clears the wish, not its thread.
    await seen(a, [{ type: 'wish', id: wish.id, mark: mine.mark }]);
    mine = wishIn(await view(a), wish.id)!;
    expect(mine.thread?.unread).toBe('acted');

    const opened = await seen(a, [{ type: 'wish_thread', id: thread.id, mark: 1 }]);
    expect(opened.statusCode, opened.body).toBe(200);
    expect(wishIn(await view(a), wish.id)!.thread?.unread).toBeNull();
    expect(await unreadOf(a)).toBe(counted - 1);

    expect((await live.submit((t) => t.insert(2, '三'))).type).toBe('ack');
    expect(await wroteRows(thread.id)).toBe(2);
    expect(wishIn(await view(a), wish.id)!.thread).toMatchObject({ unread: 'acted', mark: 2 });
    live.socket.close();
  });

  it('[adr:wish-threads#7] [adr:gift-ideas#3] deleting a wish with a thread tells who wrote in it; deleting its wall gift deletes nothing', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const live = await writer(b, thread.id, 409);
    expect((await live.submit((t) => t.insert(0, '问一句'))).type).toBe('ack');
    live.socket.close();

    expect((await deleteWish(a, wish.id)).statusCode).toBe(200);
    const asker = await view(b);
    expect(asker.threadNotes).toEqual([
      expect.objectContaining({ id: thread.id, name: '灰色围巾', unread: 'acted' }),
    ]);
    expect(asker.threadNotes[0]!.deleted.by).toBe(a.id);
    expect((await view(a)).threadNotes).toEqual([]);
    const [row] = await query<{ deleted_by: string }>(
      'select deleted_by from wish_threads where id = $1',
      [thread.id],
    );
    expect(row!.deleted_by).toBe(a.id);

    // A wall gift: the giver deletes it after the wisher wrote; the thread goes back with
    // the wish, so nobody gets a note (gift-ideas D3).
    const second = await createWish(a, '杯子');
    const secondThread = await threadOf(a, second.id);
    const wisher = await writer(a, secondThread.id, 410);
    expect((await wisher.submit((t) => t.insert(0, '白色'))).type).toBe('ack');
    wisher.socket.close();
    const given = await give(b, second.id);
    const { giftId } = routes.giveWish.response.parse(given.json());
    expect((await deleteGift(b, giftId)).statusCode).toBe(200);
    expect((await view(a)).threadNotes).toEqual([]);
    expect(wishIn(await view(b), second.id)?.thread?.id).toBe(secondThread.id);
  });

  it('[adr:wish-threads#9] a thread stays out of diaries and pages, and queues only its Wishes copy', async () => {
    const { a, b } = await pair();
    const wish = await createWish(a);
    const thread = await threadOf(b, wish.id);
    const live = await writer(b, thread.id, 411);
    expect((await live.submit((t) => t.insert(0, '颜色'))).type).toBe('ack');
    live.socket.close();

    const pages = routes.sharedPages.response.parse((await get(b, routes.sharedPages.path)).json());
    expect(pages.pages).toEqual([]);
    const [backups] = await query<{ n: number }>(
      'select count(*)::int n from backup_outbox where diary_id = $1',
      [thread.id],
    );
    expect(backups!.n).toBe(0);
    const [diaries] = await query<{ n: number }>(
      'select count(*)::int n from diaries where id = $1',
      [thread.id],
    );
    expect(diaries!.n).toBe(0);
    const queued = await query<{ record_type: string }>(
      'select record_type from space_copy_outbox where record_id = $1',
      [thread.id],
    );
    expect(queued).toEqual([{ record_type: 'wish_thread' }]);
  });

  it('[adr:wish-threads#10] receipts, deletions and commits running at once all finish', async () => {
    const { a, b } = await pair();
    const runs = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const wish = await createWish(a, `心愿${i}`);
        const thread = await threadOf(b, wish.id);
        const live = await writer(b, thread.id, 420 + i);
        const results = await Promise.all([
          live.submit((t) => t.insert(0, '一')),
          i % 2 ? receive(a, wish.id) : deleteWish(a, wish.id),
          live.submit((t) => t.insert(0, '二')),
        ]);
        live.socket.close();
        return results;
      }),
    );
    for (const [first, flow, second] of runs) {
      expect(flow.statusCode, flow.body).toBe(200);
      for (const message of [first, second])
        expect(['ack', 'error']).toContain((message as { type: string }).type);
    }
  });
});
