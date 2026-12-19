import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { describe, expect, it } from 'vitest';
import { createDb } from './client.ts';
import { migrationsFolder, runMigrations } from './migrate.ts';
import { query, testDatabaseUrl } from '../../test/db.ts';

/** The migrations folder cut after `lastTag`, standing in for an older release. */
function migrationsUpTo(lastTag: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'migrations-'));
  cpSync(migrationsFolder, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const end = journal.entries.findIndex((e) => e.tag === lastTag);
  if (end < 0) throw new Error(`no migration ${lastTag}`);
  journal.entries = journal.entries.slice(0, end + 1);
  writeFileSync(journalPath, JSON.stringify(journal));
  return folder;
}

/** A fresh database next to the test database, dropped by the returned function. */
async function scratchDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `upgrade_${randomUUID().replaceAll('-', '')}`;
  await query(`create database ${name}`);
  const url = new URL(testDatabaseUrl!);
  url.pathname = `/${name}`;
  return { url: url.toString(), drop: () => query(`drop database ${name} with (force)`).then() };
}

describe.runIf(testDatabaseUrl)('database schema', () => {
  it('re-applies migrations without error once they are applied', async () => {
    await expect(runMigrations(testDatabaseUrl!)).resolves.toBeUndefined();
  });

  it('moves every diary onto its document without changing its commit chain', async () => {
    const scratch = await scratchDatabase();
    const database = createDb(scratch.url);
    try {
      await migrate(database.db, { migrationsFolder: migrationsUpTo('0010_mascot_pokes') });
      const [userId, diaryId, generationId] = [randomUUID(), randomUUID(), randomUUID()];
      await database.pool.query(`insert into users (id, display_name) values ($1, 'writer')`, [
        userId,
      ]);
      await database.pool.query(
        `insert into diaries (id, owner_id, diary_date, created_timezone, version, generation_id, created_at)
         values ($1, $2, '2026-10-26', 'Asia/Shanghai', 7, $3, '2026-10-26T01:00:00Z')`,
        [diaryId, userId, generationId],
      );
      await database.pool.query(
        `insert into diary_generations (id, diary_id, source_version, baseline, baseline_sha256)
         values ($1, $2, 0, '\\x00', '\\x00')`,
        [generationId, diaryId],
      );

      await runMigrations(scratch.url);

      const moved = await database.pool.query(
        `select c.version, c.generation_id, c.created_at = d.created_at as same_time, g.id as generation
         from diaries d
         join documents c on c.id = d.id
         join diary_generations g on g.diary_id = c.id`,
      );
      expect(moved.rows).toEqual([
        { version: '7', generation_id: generationId, same_time: true, generation: generationId },
      ]);
      // A diary cannot exist without its document (shared-pages D6).
      await expect(
        database.pool.query(
          `insert into diaries (id, owner_id, diary_date, created_timezone)
           values ($1, $2, '2026-10-27', 'Asia/Shanghai')`,
          [randomUUID(), userId],
        ),
      ).rejects.toThrow(/diaries_id_documents_id_fk/);
    } finally {
      await database.close();
      await scratch.drop();
    }
  });

  it('[adr:gift-ideas#7] deletes every private record with its traces, and nothing the receiver could see', async () => {
    const scratch = await scratchDatabase();
    const database = createDb(scratch.url);
    const run = (text: string, values: unknown[] = []) => database.pool.query(text, values);
    try {
      await migrate(database.db, { migrationsFolder: migrationsUpTo('0016_wish_threads') });
      const [low, high] = [randomUUID(), randomUUID()].sort() as [string, string];
      const [space, period] = [randomUUID(), randomUUID()];
      const [wish, preparing, cancelled, revealed] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      const [privateCard, revealedCard] = [randomUUID(), randomUUID()];
      await run(`insert into users (id, display_name) values ($1, 'giver'), ($2, 'receiver')`, [
        low,
        high,
      ]);
      await run(`insert into spaces (id, user_low, user_high) values ($1, $2, $3)`, [
        space,
        low,
        high,
      ]);
      await run(`insert into binding_periods (id, space_id) values ($1, $2)`, [period, space]);
      await run(
        `insert into google_connections (user_id, google_user_id, email, refresh_token, token_nonce, key_id, status)
         values ($1, 'g-1', 'giver@example.com', '\\x00', '\\x00', 'k', 'active')`,
        [low],
      );
      const record = `space_id, author_id, created_period_id`;
      await run(`insert into wishes (id, ${record}, name) values ($1, $2, $3, $4, '围巾')`, [
        wish,
        space,
        high,
        period,
      ]);
      // The giver prepares a gift for the wish with a card, and cancels another; a third was revealed.
      await run(
        `insert into gifts (id, ${record}, private_to, giver_id, receiver_id, wish_id, name, status)
         values ($1, $2, $3, $4, $3, $3, $5, $6, '围巾', 'preparing')`,
        [preparing, space, low, period, high, wish],
      );
      await run(
        `insert into gifts (id, ${record}, private_to, giver_id, receiver_id, name, status, deleted_at, deleted_by)
         values ($1, $2, $3, $4, $3, $3, $5, '花', 'preparing', now(), $3)`,
        [cancelled, space, low, period, high],
      );
      await run(
        `insert into gifts (id, ${record}, giver_id, receiver_id, name, status, revealed_at, revealed_by, gift_date)
         values ($1, $2, $3, $4, $3, $5, '书', 'revealed', now(), $3, '2026-12-01')`,
        [revealed, space, low, period, high],
      );
      await run(
        `insert into gift_cards (id, ${record}, private_to, gift_id, body) values ($1, $2, $3, $4, $3, $5, '悄悄写的')`,
        [privateCard, space, low, period, preparing],
      );
      await run(
        `insert into gift_cards (id, ${record}, gift_id, body) values ($1, $2, $3, $4, $5, '看得见的')`,
        [revealedCard, space, low, period, revealed],
      );
      const history = (
        table: string,
        type: string,
        id: string,
        kind: string,
        privateTo: string | null,
      ) =>
        run(
          `insert into ${table} (space_id, record_type, record_id, kind, actor_id, private_to, request_id, request_digest)
           values ($1, $2, $3, $4, $5, $6, gen_random_uuid(), 'x')`,
          [space, type, id, kind, privateTo ?? high, privateTo],
        );
      await history('space_changes', 'wish', wish, 'create', null);
      await history('space_changes', 'gift', preparing, 'create', low);
      await history('space_changes', 'gift_card', privateCard, 'create', low);
      await history('space_actions', 'wish', wish, 'prepare', low);
      await history('space_actions', 'wish', wish, 'unprepare', low);
      await history('space_changes', 'gift', revealed, 'create', null);
      await run(
        `insert into space_reads (user_id, space_id, record_type, record_id, seq)
         values ($1, $2, 'gift', $3, 1), ($4, $2, 'wish', $5, 1)`,
        [low, space, preparing, low, wish],
      );
      await run(
        `insert into mail_marks (user_id, source, source_id) values ($1, 'gift_card', $2), ($3, 'wish', $4)`,
        [low, privateCard, high, wish],
      );
      await run(
        `insert into space_copy_outbox (space_id, record_type, record_id, private_to) values
         ($1, 'gift', $2, $3), ($1, 'wish', $4, null)`,
        [space, preparing, low, wish],
      );
      const counts = async () =>
        (
          await run(`select
            (select count(*) from space_changes where record_type = 'wish')::int as wish_changes,
            (select count(*) from space_changes where kind = 'delete')::int as deletions,
            (select count(*) from space_reads where record_type = 'wish')::int as wish_reads,
            (select count(*) from mail_marks where source = 'wish')::int as wish_marks`)
        ).rows[0];
      const before = await counts();

      await runMigrations(scratch.url);

      const left = await run(`select id, status from gifts order by name`);
      expect(left.rows).toEqual([{ id: revealed, status: 'revealed' }]);
      expect((await run(`select id, body from gift_cards`)).rows).toEqual([
        { id: revealedCard, body: '看得见的' },
      ]);
      const gone = [preparing, cancelled, privateCard];
      const traces = await run(
        `select
          (select count(*) from space_changes where record_id = any($1::uuid[]))::int as changes,
          (select count(*) from space_actions)::int as actions,
          (select count(*) from space_reads where record_id = any($1::uuid[]))::int as reads,
          (select count(*) from mail_marks where source_id = any($2::text[]))::int as marks,
          (select count(*) from space_copy_outbox where record_id = any($1::uuid[]))::int as outbox`,
        [gone, gone],
      );
      expect(traces.rows[0]).toEqual({ changes: 0, actions: 0, reads: 0, marks: 0, outbox: 0 });
      // What the receiver could see is as it was, and nobody gets a deletion note.
      expect(await counts()).toEqual(before);
      expect((await run(`select kind from wishes`)).rows).toEqual([{ kind: 'wish' }]);
      // The giver's Wishes and Gifts Docs are written again (gift-ideas D8).
      expect((await run(`select user_id, item from google_item_work order by item`)).rows).toEqual([
        { user_id: low, item: 'gifts' },
        { user_id: low, item: 'wishes' },
      ]);
    } finally {
      await database.close();
      await scratch.drop();
    }
  });

  it('adds the relationship tables to a database that already has users and diaries', async () => {
    const scratch = await scratchDatabase();
    const older = migrationsUpTo('0002_personal_diaries');
    const database = createDb(scratch.url);
    try {
      await migrate(database.db, { migrationsFolder: older });
      const [userId, diaryId, generationId] = [randomUUID(), randomUUID(), randomUUID()];
      await database.pool.query(`insert into users (id, display_name) values ($1, 'writer')`, [
        userId,
      ]);
      await database.pool.query(
        `insert into auth_user (id, name, email) values ($1, 'writer', 'writer@example.test')`,
        [userId],
      );
      await database.pool.query(
        `insert into diaries (id, owner_id, diary_date, created_timezone, generation_id)
         values ($1, $2, '2026-10-26', 'Asia/Shanghai', $3)`,
        [diaryId, userId, generationId],
      );

      await runMigrations(scratch.url);

      const kept = await database.pool.query(
        `select u.display_name, a.email, d.diary_date::text
         from users u join auth_user a on a.id = u.id join diaries d on d.owner_id = u.id`,
      );
      expect(kept.rows).toEqual([
        { display_name: 'writer', email: 'writer@example.test', diary_date: '2026-10-26' },
      ]);
      const tables = await database.pool.query(
        `select table_name from information_schema.tables
         where table_schema = 'public' and table_name = any($1) order by table_name`,
        [
          [
            'active_bindings',
            'binding_invitations',
            'binding_periods',
            'sharing_policies',
            'sharing_policy_changes',
            'spaces',
          ],
        ],
      );
      expect(tables.rowCount).toBe(6);
    } finally {
      await database.close();
      rmSync(older, { recursive: true, force: true });
      await scratch.drop();
    }
  });

  it('[adr:authentication-and-sessions#1] keeps domain users free of auth data', async () => {
    const columns = await query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'users' order by ordinal_position`,
    );
    expect(columns.map((c) => c.column_name)).toEqual([
      'id',
      'display_name',
      'created_at',
      'last_seen_at',
      // two-clocks D1, D2: the person's own zone and sleep schedule, not login data.
      'timezone',
      'timezone_updated_at',
      'sleep_start_minute',
      'sleep_end_minute',
    ]);
    const userForeignKeys = await query(
      `select conname from pg_constraint where conrelid = 'public.users'::regclass and contype = 'f'`,
    );
    expect(userForeignKeys).toEqual([]);
  });

  it('[adr:authentication-and-sessions#1] has no domain table referencing an auth table', async () => {
    const violations = await query<{ from_table: string; to_table: string }>(
      `select c.conrelid::regclass::text as from_table, c.confrelid::regclass::text as to_table
       from pg_constraint c
       where c.contype = 'f'
         and c.confrelid::regclass::text like 'auth\\_%'
         and c.conrelid::regclass::text not like 'auth\\_%'`,
    );
    expect(violations).toEqual([]);
  });
});
