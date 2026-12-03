import {
  ClientMessage,
  PROTOCOL_VERSION,
  closeCode,
  type CommitReceipt,
  type ServerMessage,
} from '@between-pages/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBase64 } from './base64.ts';
import { createSyncClient, type CommittedDelta, type SyncStatus } from './sync-client.ts';

const DIARY = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const GENERATION = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const USER = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';

/** The browser WebSocket at the network boundary: records what the client sends. */
class FakeSocket {
  static all: FakeSocket[] = [];
  sent: ClientMessage[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  // The server parses strictly, so so does the stand-in.
  send(data: string) {
    this.sent.push(ClientMessage.parse(JSON.parse(data)));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  receive(message: ServerMessage | Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}

const clients: { close(): void }[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  FakeSocket.all = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(knownSeq = 0) {
  vi.stubGlobal('WebSocket', FakeSocket);
  const statuses: SyncStatus[] = [];
  const delivered: CommittedDelta[] = [];
  const bindings: unknown[] = [];
  /** Each delivered seq and whether it came as a broadcast. */
  const arrivals: [number, boolean][] = [];
  const client = createSyncClient({
    diaryId: DIARY,
    generationId: GENERATION,
    knownSeq,
    onCommits: (commits, b, broadcast) => {
      delivered.push(...commits);
      bindings.push(...b);
      arrivals.push(...commits.map((c): [number, boolean] => [c.seq, broadcast]));
    },
    onStatus: (status) => statuses.push(status),
  });
  clients.push(client);
  return {
    client,
    statuses,
    delivered,
    bindings,
    arrivals,
    socket: () => FakeSocket.all.at(-1)!,
  };
}

const commit = (seq: number, bytes: number[]) => ({
  seq,
  publicId: crypto.randomUUID(),
  delta: toBase64(new Uint8Array(bytes)),
});

const synced = (seq: number, commits: ReturnType<typeof commit>[]) => ({
  v: PROTOCOL_VERSION,
  type: 'synced' as const,
  diaryId: DIARY,
  generationId: GENERATION,
  seq,
  commits,
  bindings: [{ clientId: 7, userId: USER }],
});

const broadcast = (c: ReturnType<typeof commit>) => ({
  v: PROTOCOL_VERSION,
  type: 'commit' as const,
  diaryId: DIARY,
  generationId: GENERATION,
  ...c,
  bindings: [],
});

const batch = () => ({
  diaryId: DIARY,
  batchId: crypto.randomUUID(),
  generationId: GENERATION,
  operations: [
    {
      operationId: crypto.randomUUID(),
      update: new Uint8Array([1, 2, 250]),
      writtenAt: new Date('2026-10-27T08:00:00Z'),
    },
  ],
});

const receiptOf = (b: ReturnType<typeof batch>, seq: number): CommitReceipt => ({
  batchId: b.batchId,
  operationIds: b.operations.map((op) => op.operationId),
  generationId: GENERATION,
  seq,
  publicId: crypto.randomUUID(),
  committedAt: '2026-10-27T08:00:01.000Z',
});

async function live(knownSeq = 0) {
  const harness = setup(knownSeq);
  harness.socket().open();
  harness.socket().receive(synced(knownSeq, []));
  return harness;
}

describe('sync client', () => {
  it('subscribes from the known seq and hands over the catch-up decoded and in order', () => {
    const { socket, delivered, bindings, statuses } = setup(3);
    expect(socket().url).toBe(`ws://${location.host}/api/sync`);
    socket().open();
    expect(socket().sent).toEqual([
      {
        v: PROTOCOL_VERSION,
        type: 'subscribe',
        diaryId: DIARY,
        generationId: GENERATION,
        knownSeq: 3,
      },
    ]);

    socket().receive(synced(5, [commit(5, [5]), commit(4, [4])]));
    expect(delivered.map((c) => [c.seq, [...c.delta]])).toEqual([
      [4, [4]],
      [5, [5]],
    ]);
    expect(bindings).toEqual([{ clientId: 7, userId: USER }]);
    expect(statuses.at(-1)).toBe('live');
  });

  it('ignores commits it already has and catches up after a gap', async () => {
    const { socket, delivered } = await live(1);
    socket().receive(broadcast(commit(2, [2])));
    socket().receive(broadcast(commit(2, [2])));
    socket().receive(broadcast(commit(4, [4])));
    expect(delivered.map((c) => c.seq)).toEqual([2]);
    expect(socket().sent.at(-1)).toMatchObject({ type: 'subscribe', knownSeq: 2 });

    socket().receive(synced(4, [commit(3, [3]), commit(4, [4])]));
    expect(delivered.map((c) => c.seq)).toEqual([2, 3, 4]);
  });

  it('[adr:text-round-numbers#11] passes on round keys: a catch-up’s before its commits, a commit’s with it', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const heard: string[] = [];
    const delivered: CommittedDelta[] = [];
    clients.push(
      createSyncClient({
        diaryId: DIARY,
        generationId: GENERATION,
        knownSeq: 0,
        onCommits: (commits) => {
          heard.push(`commits ${commits.map((c) => c.seq).join(',')}`);
          delivered.push(...commits);
        },
        onRounds: (rounds) => heard.push(`rounds ${rounds.length}`),
        onStatus: () => undefined,
      }),
    );
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    const range = { client: 7, clock: 0, length: 2, key: 3 };
    socket.receive({ ...synced(1, [commit(1, [1])]), rounds: [range] });
    socket.receive({ ...broadcast(commit(2, [2])), roundKey: 3 });
    socket.receive({ ...broadcast(commit(3, [3])), rounds: [range, range] });
    socket.receive(broadcast(commit(4, [4])));

    expect(heard).toEqual(['rounds 1', 'commits 1', 'commits 2', 'commits 3', 'commits 4']);
    expect(delivered.map((c) => [c.roundKey, c.rounds?.length])).toEqual([
      [undefined, undefined],
      [3, undefined],
      [undefined, 2],
      [undefined, undefined],
    ]);
  });

  it('[adr:read-marks-until-leaving#6] tells a broadcast commit from one a catch-up brings', async () => {
    const { socket, arrivals } = await live(1);
    socket().receive(broadcast(commit(2, [2])));
    // After a gap the broadcast waits for the catch-up, which brings it with the one missed.
    socket().receive(broadcast(commit(4, [4])));
    socket().receive(synced(4, [commit(3, [3]), commit(4, [4])]));
    expect(arrivals).toEqual([
      [2, true],
      [3, false],
      [4, false],
    ]);
  });

  it('submits a batch in the contract shape and resolves with its ACK', async () => {
    const { client, socket } = await live();
    const b = batch();
    const result = client.submit(b);
    expect(socket().sent.at(-1)).toEqual({
      v: PROTOCOL_VERSION,
      type: 'submit',
      diaryId: DIARY,
      batchId: b.batchId,
      generationId: GENERATION,
      operations: [
        {
          operationId: b.operations[0]!.operationId,
          update: toBase64(new Uint8Array([1, 2, 250])),
          writtenAt: '2026-10-27T08:00:00.000Z',
        },
      ],
    });
    const receipt = receiptOf(b, 1);
    // Clients parse leniently: a field a newer server adds changes nothing.
    socket().receive({
      v: PROTOCOL_VERSION,
      type: 'ack',
      diaryId: DIARY,
      receipt,
      replayed: false,
      extra: 1,
    });
    await expect(result).resolves.toEqual({ type: 'ack', receipt });
  });

  it("answers a submit with the server's error code", async () => {
    const { client, socket } = await live();
    const b = batch();
    const result = client.submit(b);
    socket().receive({
      v: PROTOCOL_VERSION,
      type: 'error',
      code: 'EDIT_REJECTED',
      message: 'Batch not committed',
      diaryId: DIARY,
      batchId: b.batchId,
      reason: 'foreign-delete',
      index: 0,
    });
    await expect(result).resolves.toEqual({ type: 'error', code: 'EDIT_REJECTED' });
  });

  it('reports a submit as offline when not connected or when the connection drops before the answer', async () => {
    const { client, socket } = setup();
    await expect(client.submit(batch())).resolves.toEqual({ type: 'offline' });

    socket().open();
    socket().receive(synced(0, []));
    const result = client.submit(batch());
    socket().drop();
    await expect(result).resolves.toEqual({ type: 'offline' });
  });

  it('reconnects with backoff and subscribes from the last delivered seq', async () => {
    vi.useFakeTimers();
    const { socket, statuses } = await live(0);
    socket().receive(broadcast(commit(1, [1])));
    socket().drop();
    expect(statuses.at(-1)).toBe('offline');
    expect(FakeSocket.all).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().open();
    expect(socket().sent).toEqual([expect.objectContaining({ type: 'subscribe', knownSeq: 1 })]);
  });

  it('stops on an ended session instead of reconnecting', async () => {
    vi.useFakeTimers();
    const { socket, statuses } = await live();
    socket().drop(closeCode.UNAUTHENTICATED);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(statuses.at(-1)).toBe('reauth');
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('stops for an outdated protocol, also answering the batch in flight', async () => {
    vi.useFakeTimers();
    const { client, socket, statuses } = await live();
    const result = client.submit(batch());
    socket().receive({
      v: PROTOCOL_VERSION,
      type: 'error',
      code: 'PROTOCOL_UNSUPPORTED',
      message: 'This server speaks protocol 2 only',
    });
    await expect(result).resolves.toEqual({ type: 'error', code: 'PROTOCOL_UNSUPPORTED' });
    expect(statuses.at(-1)).toBe('upgrade');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('reports a subscription the server refuses', async () => {
    const { socket, statuses } = setup();
    socket().open();
    socket().receive({
      v: PROTOCOL_VERSION,
      type: 'error',
      code: 'NOT_FOUND',
      message: 'No such diary',
      diaryId: DIARY,
    });
    expect(statuses.at(-1)).toBe('refused');
    expect(socket().closed).toBe(true);
  });

  it('looks up a receipt over HTTP through the contract route', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ receipt: null }));
    vi.stubGlobal('fetch', fetchImpl);
    const { client } = setup();
    const batchId = crypto.randomUUID();
    await expect(client.receipt(DIARY, batchId)).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(`/api/diaries/${DIARY}/receipt?batchId=${batchId}`, {
      method: 'GET',
    });
  });
});

describe('shared diaries', () => {
  const EPOCH = 'e1e1e1e1-0000-4000-8000-000000000001';

  it('subscribes and submits in the partner epoch, and hands over context changes', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const changes: unknown[] = [];
    const client = createSyncClient({
      diaryId: DIARY,
      generationId: GENERATION,
      epochId: EPOCH,
      knownSeq: 2,
      onCommits: () => undefined,
      onStatus: () => undefined,
      onContext: (change) => changes.push(change),
    });
    clients.push(client);
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: 'subscribe', epochId: EPOCH, knownSeq: 2 });
    socket.receive(synced(2, []));

    void client.submit({ ...batch(), epochId: EPOCH });
    expect(socket.sent[1]).toMatchObject({ type: 'submit', epochId: EPOCH });

    const next = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
    socket.receive({
      v: PROTOCOL_VERSION,
      type: 'context',
      diaryId: DIARY,
      change: 'opened',
      generationId: next,
      epochId: EPOCH,
    });
    expect(changes).toEqual([{ change: 'opened', generationId: next, epochId: EPOCH }]);
  });

  it('hands over whether the owner’s diary is shared at each catch-up, before it is live', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const heard: string[] = [];
    const client = createSyncClient({
      diaryId: DIARY,
      generationId: GENERATION,
      knownSeq: 0,
      onCommits: () => undefined,
      onStatus: (status) => heard.push(status),
      onShared: (shared) => heard.push(`shared ${shared}`),
    });
    clients.push(client);
    const socket = FakeSocket.all.at(-1)!;
    socket.open();
    socket.receive({ ...synced(0, []), shared: true });
    socket.receive({ ...synced(0, []), shared: false });
    socket.receive(synced(0, []));
    expect(heard).toEqual(['connecting', 'shared true', 'live', 'shared false', 'live', 'live']);
  });

  it('sends no epoch on the owner’s own diary', () => {
    const { socket } = setup();
    socket().open();
    expect(socket().sent[0]).not.toHaveProperty('epochId');
  });
});

describe('carets', () => {
  it('sends the own caret only while live and hands over others’', () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const heard: unknown[] = [];
    const client = createSyncClient({
      diaryId: DIARY,
      generationId: GENERATION,
      knownSeq: 0,
      onCommits: () => undefined,
      onStatus: () => undefined,
      onCaret: (user, caret) => heard.push([user, caret]),
    });
    clients.push(client);
    const socket = FakeSocket.all.at(-1)!;
    const caret = { anchor: new Uint8Array([1]), head: new Uint8Array([2]) };

    client.caret(caret);
    socket.open();
    expect(socket.sent.map((m) => m.type)).toEqual(['subscribe']);
    socket.receive(synced(0, []));
    client.caret(caret);
    client.caret(null);
    expect(socket.sent.slice(1)).toEqual([
      {
        v: 1,
        type: 'cursor',
        diaryId: DIARY,
        generationId: GENERATION,
        anchor: 'AQ==',
        head: 'Ag==',
      },
      { v: 1, type: 'cursor', diaryId: DIARY, generationId: GENERATION, anchor: null, head: null },
    ]);

    const remote = { v: 1, type: 'cursor', diaryId: DIARY, generationId: GENERATION, user: USER };
    socket.receive({ ...remote, anchor: 'AQ==', head: 'Ag==' });
    socket.receive({ ...remote, anchor: null, head: null });
    expect(heard).toEqual([
      [USER, { anchor: new Uint8Array([1]), head: new Uint8Array([2]) }],
      [USER, null],
    ]);
  });
});
