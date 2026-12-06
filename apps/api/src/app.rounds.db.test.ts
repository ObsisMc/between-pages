import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import * as Y from 'yjs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BODY, numberRounds } from '@between-pages/collab';
import {
  routes,
  type DateSelection,
  type ClientBinding,
  type RoundRange,
} from '@between-pages/contracts';
import { buildApp } from './app.ts';
import { createReader } from './reader/reader.ts';
import { createStore } from './store/store.ts';
import { createDb, type Database } from './db/client.ts';
import { query, testDatabaseUrl } from '../test/db.ts';
import { client, edit, testSessions } from '../test/diary.ts';
import { connectSocket, type Socket } from '../test/socket.ts';

// Writing rounds through the real router, socket and PostgreSQL (text-round-numbers D2,
// D4). Pauses are made by moving `diary_operations.received_at`, the only time rounds use.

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
const sockets: Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close();
});

const ALL: DateSelection = { include: [{ from: null, to: null }], exclude: [] };
const NOTHING: DateSelection = { include: [], exclude: [] };
const MINUTE = 60_000;
/** Well before now, so a write made now is in a round of its own. */
const T0 = Date.now() - 6 * 60 * MINUTE;

type Person = { id: string; cookie: string };
type Diary = { diaryId: string; generationId: string; state: string; seq: number };
const path = (template: string, params: Record<string, string | number>) =>
  Object.entries(params).reduce((p, [k, v]) => p.replace(`:${k}`, String(v)), template);
const get = (who: Person, url: string) =>
  app.inject({ method: 'GET', url, headers: { cookie: who.cookie } });
const send = (who: Person, method: 'POST' | 'PUT', url: string, payload: object) =>
  app.inject({ method, url, headers: { origin: ORIGIN, cookie: who.cookie }, payload });
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const bytesOf = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

/** A and B bound; A's range starts empty, so A's diaries are private until `saveRange`. */
async function pair() {
  const a = await sessions.signIn('A');
  const b = await sessions.signIn('B');
  const invited = routes.createInvitation.response.parse(
    (
      await send(a, 'POST', routes.createInvitation.path, {
        requestId: randomUUID(),
        sharingSelection: NOTHING,
      })
    ).json(),
  );
  const accepted = routes.acceptInvitation.response.parse(
    (
      await send(b, 'POST', routes.acceptInvitation.path, {
        token: invited.token,
        sharingSelection: NOTHING,
      })
    ).json(),
  );
  const { space, periodId } = accepted.binding;
  let revision = 1;
  const saveRange = async (selection: DateSelection) => {
    const res = await send(a, 'PUT', path(routes.saveMySharing.path, { spaceId: space.id }), {
      requestId: randomUUID(),
      expectedPeriodId: periodId,
      expectedRevision: revision,
      selection,
    });
    revision = routes.saveMySharing.response.parse(res.json()).revision;
  };
  return { a, b, spaceId: space.id, saveRange };
}

async function ownDiary(owner: Person) {
  const res = await send(owner, 'POST', routes.openDiary.path, {
    timezone: 'Asia/Shanghai',
    date: '2026-10-20',
  });
  return routes.openDiary.response.parse(res.json()).diary;
}

const ownerView = async (owner: Person, diaryId: string) =>
  routes.diary.response.parse((await get(owner, path(routes.diary.path, { diaryId }))).json())
    .diary;

async function partnerView(who: Person, spaceId: string, diaryId: string) {
  const list = routes.sharedDiaries.response.parse(
    (await get(who, path(routes.sharedDiaries.path, { spaceId }))).json(),
  ).diaries;
  const epochId = list.find((d) => d.diaryId === diaryId)!.epochId;
  return routes.sharedDiary.response.parse(
    (await get(who, path(routes.sharedDiary.path, { diaryId, epochId }))).json(),
  ).diary;
}

async function subscribe(who: Person, diary: Diary, epochId?: string) {
  const socket = await connectSocket(app, who.cookie, ORIGIN);
  sockets.push(socket);
  socket.send({
    v: 1,
    type: 'subscribe',
    diaryId: diary.diaryId,
    generationId: diary.generationId,
    ...(epochId ? { epochId } : {}),
    knownSeq: diary.seq,
  });
  const synced = await socket.next();
  if (synced.type !== 'synced') throw new Error(`not synced: ${synced.type}`);
  return { socket, synced };
}

/** Submits one update and waits for its ACK and its own broadcast, which it returns. */
async function write(socket: Socket, diary: Diary, update: Uint8Array, epochId?: string) {
  const batchId = randomUUID();
  socket.send({
    v: 1,
    type: 'submit',
    diaryId: diary.diaryId,
    batchId,
    generationId: diary.generationId,
    ...(epochId ? { epochId } : {}),
    operations: [
      { operationId: randomUUID(), update: base64(update), writtenAt: new Date().toISOString() },
    ],
  });
  let publicId: string | undefined;
  for (;;) {
    const message = await socket.next();
    if (message.type === 'error') throw new Error(`refused: ${message.code}`);
    if (message.type === 'ack' && message.receipt.batchId === batchId)
      publicId = message.receipt.publicId;
    if (message.type === 'commit' && message.publicId === publicId) return message;
  }
}

/** Sets the server receipt time of the operations of the diary's `version`. */
const receivedAt = (diaryId: string, version: number, at: number) =>
  query('update diary_operations set received_at = $3 where diary_id = $1 and version = $2', [
    diaryId,
    version,
    new Date(at),
  ]);
const versionOf = async (diaryId: string) =>
  Number(
    (await query<{ version: string }>('select version from documents where id = $1', [diaryId]))[0]!
      .version,
  );

/** The numbers a reader shows for `state` with `rounds`, by the shared `numberRounds`. */
function numbers(view: {
  state: string;
  bindings: ClientBinding[];
  rounds?: RoundRange[] | undefined;
}) {
  const { state, rounds = [] } = view;
  const authors = new Map(view.bindings.map((b) => [b.clientId, b.userId]));
  const doc = new Y.Doc();
  Y.applyUpdate(doc, bytesOf(state));
  const keyOf = (clientId: number, clock: number) =>
    rounds.find((r) => r.client === clientId && r.clock <= clock && clock < r.clock + r.length)
      ?.key ?? null;
  const runs: { author: string; text: string; key: number | null }[] = [];
  for (let item = doc.getText(BODY)._start; item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue;
    const text = item.content.str;
    for (let i = 0; i < text.length; i++)
      runs.push({
        author: authors.get(item.id.client)!,
        text: text[i]!,
        key: keyOf(item.id.client, item.id.clock + i),
      });
  }
  const numbered = numberRounds(runs);
  return runs
    .map((r, i) => r.text + (numbered[i]!.mark === null ? '' : numbered[i]!.round))
    .join('');
}

const sorted = (rounds: readonly RoundRange[] | undefined) =>
  [...(rounds ?? [])].sort((x, y) => x.client - y.client || x.clock - y.clock);

describe.runIf(testDatabaseUrl)('which writes form rounds', () => {
  it('[adr:text-round-numbers#2] [adr:text-round-numbers#1] ignores text written and deleted while private, for owner and partner alike', async () => {
    const { a, b, spaceId, saveRange } = await pair();
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6101, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, 'AAA。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(4, 'BBB。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(8, 'CCC。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.delete(4, 4)),
    );
    await receivedAt(diary.diaryId, 1, T0);
    await receivedAt(diary.diaryId, 2, T0 + 25 * MINUTE);
    await receivedAt(diary.diaryId, 3, T0 + 50 * MINUTE);
    await saveRange(ALL);

    const mine = await ownerView(a, diary.diaryId);
    const theirs = await partnerView(b, spaceId, diary.diaryId);
    expect(numbers(mine)).toBe('AAA。1CCC。2');
    expect(numbers(theirs)).toBe('AAA。1CCC。2');
    expect(sorted(theirs.rounds)).toEqual(sorted(mine.rounds));
    // [adr:text-round-numbers#12] keys only: no time or written-at field is sent.
    expect(Object.keys(mine.rounds![0]!).sort()).toEqual(['client', 'clock', 'key', 'length']);
  });

  it('[adr:text-round-numbers#4] keeps a round whole when text written in the share is deleted', async () => {
    const { a, b, spaceId, saveRange } = await pair();
    await saveRange(ALL);
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6201, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, 'AAA。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(4, 'BBB。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(8, 'CCC。')),
    );
    const first = await versionOf(diary.diaryId);
    await receivedAt(diary.diaryId, first - 2, T0);
    await receivedAt(diary.diaryId, first - 1, T0 + 25 * MINUTE);
    await receivedAt(diary.diaryId, first, T0 + 50 * MINUTE);
    const deleted = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.delete(4, 4)),
    );

    expect(deleted).not.toHaveProperty('roundKey');
    expect(deleted).not.toHaveProperty('rounds');
    const mine = await ownerView(a, diary.diaryId);
    const theirs = await partnerView(b, spaceId, diary.diaryId);
    expect(new Set(mine.rounds!.map((r) => r.key)).size).toBe(1);
    expect(sorted(theirs.rounds)).toEqual(sorted(mine.rounds));
  });

  it('[adr:text-round-numbers#1] sends both people the full list when deleting private text splits a round', async () => {
    const { a, b, spaceId, saveRange } = await pair();
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6301, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, 'AAA。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(4, 'BBB。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(8, 'CCC。')),
    );
    await receivedAt(diary.diaryId, 1, T0);
    await receivedAt(diary.diaryId, 2, T0 + 25 * MINUTE);
    await receivedAt(diary.diaryId, 3, T0 + 50 * MINUTE);
    await saveRange(ALL);
    const opened = await ownerView(a, diary.diaryId);
    const shown = await partnerView(b, spaceId, diary.diaryId);
    expect(numbers(shown)).toBe('AAA。BBB。CCC。');
    const ownerLive = await subscribe(a, opened);
    const partner = await subscribe(b, shown, shown.epochId);

    const tab = client(6302, bytesOf(opened.state));
    const deleted = await write(
      ownerLive.socket,
      opened,
      edit(tab, (t) => t.delete(4, 4)),
    );
    const heard = await partner.socket.next();

    expect(deleted.rounds).toBeDefined();
    expect(heard).toEqual(deleted);
    const after = await partnerView(b, spaceId, diary.diaryId);
    expect(sorted(deleted.rounds)).toEqual(sorted(after.rounds));
    expect(sorted((await ownerView(a, diary.diaryId)).rounds)).toEqual(sorted(after.rounds));
    expect(numbers(after)).toBe('AAA。1CCC。2');
  });

  it('[adr:text-round-numbers#2] computes a frozen version at the version it froze, untouched by later private writing', async () => {
    const { a, b, spaceId, saveRange } = await pair();
    await saveRange(ALL);
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6401, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, 'AAA。')),
    );
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(4, 'CCC。')),
    );
    const shared = await versionOf(diary.diaryId);
    await receivedAt(diary.diaryId, shared - 1, T0);
    await receivedAt(diary.diaryId, shared, T0 + 50 * MINUTE);
    await saveRange(NOTHING);
    const current = await ownerView(a, diary.diaryId);
    const own = await subscribe(a, current);
    const tab = client(6402, bytesOf(current.state));
    await write(
      own.socket,
      current,
      edit(tab, (t) => t.insert(4, 'BBB。')),
    );
    await receivedAt(diary.diaryId, await versionOf(diary.diaryId), T0 + 25 * MINUTE);

    const mine = await ownerView(a, diary.diaryId);
    const frozen = await partnerView(b, spaceId, diary.diaryId);
    expect(frozen.share).toBe('frozen');
    expect(numbers(mine)).toBe('AAA。BBB。CCC。');
    expect(numbers(frozen)).toBe('AAA。1CCC。2');
  });
});

describe.runIf(testDatabaseUrl)('one diary at a time', () => {
  it('[adr:text-round-numbers#7] groups a diary without the other diary of the same day', async () => {
    const { a, b, spaceId, saveRange } = await pair();
    await saveRange(ALL);
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6601, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, '早上写的。')),
    );
    await receivedAt(diary.diaryId, await versionOf(diary.diaryId), T0);

    // B writes in B's own diary of that day every half hour, which would join A's rounds
    // if it counted for A's diary.
    const other = await ownDiary(b);
    const partnerSide = await subscribe(b, other);
    const tab = client(6602, bytesOf(other.state));
    for (let i = 1; i <= 5; i++) {
      await write(
        partnerSide.socket,
        other,
        edit(tab, (t) => t.insert(0, '乙')),
      );
      await receivedAt(other.diaryId, await versionOf(other.diaryId), T0 + i * 30 * MINUTE);
    }
    const later = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(5, '晚上写的。')),
    );
    await receivedAt(diary.diaryId, await versionOf(diary.diaryId), T0 + 170 * MINUTE);

    const mine = await ownerView(a, diary.diaryId);
    expect(later).toMatchObject({ roundKey: 1 });
    expect(numbers(mine)).toBe('早上写的。1晚上写的。2');
    expect(numbers(await partnerView(b, spaceId, diary.diaryId))).toBe('早上写的。1晚上写的。2');
  });
});

describe.runIf(testDatabaseUrl)('rounds on the socket and in history', () => {
  it('[adr:text-round-numbers#3] keys what a commit wrote by server receipt time and keeps held keys', async () => {
    const { a } = await pair();
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    expect(owner.synced.rounds).toEqual([]);
    const pen = client(6501, bytesOf(diary.state));
    const first = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, '早上写的。')),
    );
    const same = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(5, '接着写。')),
    );
    expect(first).toMatchObject({ roundKey: 0 });
    expect(same).toMatchObject({ roundKey: 0 });
    expect(same).not.toHaveProperty('rounds');
    await receivedAt(diary.diaryId, 1, T0);
    await receivedAt(diary.diaryId, 2, T0 + 10 * MINUTE);

    const later = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(9, '晚上写的。')),
    );
    expect(later).toMatchObject({ roundKey: 1 });
    expect(later).not.toHaveProperty('rounds');

    const again = await subscribe(a, { ...diary, seq: 0 });
    const view = await ownerView(a, diary.diaryId);
    expect(sorted(again.synced.rounds)).toEqual(sorted(view.rounds));
    expect(numbers(view)).toBe('早上写的。接着写。1晚上写的。2');

    const version = routes.historyVersion.response.parse(
      (
        await get(
          a,
          path(routes.historyVersion.path, { diaryId: diary.diaryId, publicId: later.publicId }),
        )
      ).json(),
    );
    expect(version.runs).toEqual([
      { author: a.id, text: '早上写的。接着写。', round: 1 },
      { author: a.id, text: '晚上写的。', round: 2 },
    ]);
    // The Google copy reads the same version as one run per author stretch, as before, so
    // its rendered Doc does not change with the rounds.
    const copied = await createReader(createStore(database.db)).version(
      a.id,
      diary.diaryId,
      later.publicId,
    );
    expect(copied?.runs).toEqual([{ author: a.id, text: '早上写的。接着写。晚上写的。' }]);
  });

  it('[adr:markdown-formatting#7] numbers history as if effective markers were spaces: markers alone take no number', async () => {
    const { a } = await pair();
    const diary = await ownDiary(a);
    const owner = await subscribe(a, diary);
    const pen = client(6502, bytesOf(diary.state));
    await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(0, '早上写的')),
    );
    await receivedAt(diary.diaryId, 1, T0);
    // An hour later only `***` around the morning's words, three characters on each side, so
    // not a small edit as text; then new words an hour after that.
    await write(
      owner.socket,
      diary,
      edit(pen, (t) =>
        t.doc!.transact(() => {
          t.insert(4, '***');
          t.insert(0, '***');
        }),
      ),
    );
    await receivedAt(diary.diaryId, 2, T0 + 60 * MINUTE);
    const last = await write(
      owner.socket,
      diary,
      edit(pen, (t) => t.insert(10, '。晚上写的。')),
    );
    await receivedAt(diary.diaryId, 3, T0 + 120 * MINUTE);

    const version = routes.historyVersion.response.parse(
      (
        await get(
          a,
          path(routes.historyVersion.path, { diaryId: diary.diaryId, publicId: last.publicId }),
        )
      ).json(),
    );
    expect(version.runs.map((run) => run.text).join('')).toBe('***早上写的***。晚上写的。');
    // Two rounds of words, numbered 1 and 2; the markers' round shows no number of its own.
    expect(version.runs.filter((run) => run.round !== null)).toEqual([
      expect.objectContaining({ text: expect.stringContaining('早上写的'), round: 1 }),
      expect.objectContaining({ text: '。晚上写的。', round: 2 }),
    ]);
  });
});
