-- gift-ideas D6: delete every private record and its traces before private_to goes. Nothing
-- here writes a deletion change, so nobody gets a deletion note. The old api still runs: the
-- lock keeps a private row it commits now from slipping past the delete. Every table this
-- migration alters or deletes from is locked here, up front, so an old-api write holding a
-- row of one of them cannot deadlock the migration halfway.
LOCK TABLE "wishes", "gifts", "gift_cards", "wish_threads", "anniversaries", "shared_pages", "space_changes", "space_actions", "space_reads", "mail_marks", "space_copy_outbox" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
CREATE TEMPORARY TABLE "private_records" ON COMMIT DROP AS
SELECT 'gift' AS "record_type", "id" AS "record_id" FROM "gifts" WHERE "private_to" IS NOT NULL
UNION
SELECT 'gift_card', c."id" FROM "gift_cards" c JOIN "gifts" g ON g."id" = c."gift_id"
WHERE c."private_to" IS NOT NULL OR g."private_to" IS NOT NULL;--> statement-breakpoint
DELETE FROM "space_reads" r USING "private_records" p
WHERE r."record_type" = p."record_type" AND r."record_id" = p."record_id";--> statement-breakpoint
DELETE FROM "mail_marks" m USING "private_records" p
WHERE m."source" = p."record_type" AND m."source_id" = p."record_id"::text;--> statement-breakpoint
DELETE FROM "space_changes" WHERE "private_to" IS NOT NULL;--> statement-breakpoint
DELETE FROM "space_actions" WHERE "private_to" IS NOT NULL;--> statement-breakpoint
DELETE FROM "space_copy_outbox" WHERE "private_to" IS NOT NULL;--> statement-breakpoint
DELETE FROM "gift_cards" WHERE "id" IN (SELECT "record_id" FROM "private_records" WHERE "record_type" = 'gift_card');--> statement-breakpoint
DELETE FROM "gifts" WHERE "id" IN (SELECT "record_id" FROM "private_records" WHERE "record_type" = 'gift');--> statement-breakpoint
ALTER TABLE "anniversaries" DROP CONSTRAINT "anniversaries_not_private";--> statement-breakpoint
ALTER TABLE "gifts" DROP CONSTRAINT "gifts_status";--> statement-breakpoint
ALTER TABLE "space_actions" DROP CONSTRAINT "space_actions_kind";--> statement-breakpoint
ALTER TABLE "wish_threads" DROP CONSTRAINT "wish_threads_not_private";--> statement-breakpoint
ALTER TABLE "wishes" DROP CONSTRAINT "wishes_not_private";--> statement-breakpoint
DROP INDEX "gifts_preparing_wish";--> statement-breakpoint
ALTER TABLE "wishes" ADD COLUMN "kind" text DEFAULT 'wish' NOT NULL;--> statement-breakpoint
ALTER TABLE "wishes" ADD COLUMN "want_set_by" uuid;--> statement-breakpoint
ALTER TABLE "wishes" ADD COLUMN "want_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "anniversaries" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "gift_cards" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "gifts" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "shared_pages" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "space_actions" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "space_changes" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "space_copy_outbox" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "wish_threads" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "wishes" DROP COLUMN "private_to";--> statement-breakpoint
ALTER TABLE "gifts" ADD CONSTRAINT "gifts_status" CHECK ("gifts"."status" = 'revealed' and num_nulls("gifts"."revealed_at", "gifts"."revealed_by", "gifts"."gift_date") = 0);--> statement-breakpoint
ALTER TABLE "space_actions" ADD CONSTRAINT "space_actions_kind" CHECK ((record_type = 'wish' and kind in ('receive', 'give', 'set_want')) or (record_type = 'gift' and kind in ('reveal', 'set_date', 'set_occasion')) or (record_type = 'anniversary' and kind in ('set_date', 'set_count')) or (record_type = 'shared_page' and kind in ('renamed', 'wrote')) or (record_type = 'wish_thread' and kind in ('wrote')));--> statement-breakpoint
ALTER TABLE "wishes" ADD CONSTRAINT "wishes_kind" CHECK ("wishes"."kind" in ('wish', 'idea'));--> statement-breakpoint
ALTER TABLE "wishes" ADD CONSTRAINT "wishes_want_set" CHECK (num_nulls("wishes"."want_set_by", "wishes"."want_set_at") in (0, 2) and ("wishes"."kind" = 'idea' or "wishes"."want_set_by" is null));--> statement-breakpoint
-- gift-ideas D8: both Wishes and Gifts Docs are written again, the giver's without "准备中".
INSERT INTO "google_item_work" ("user_id", "item")
SELECT c."user_id", i."item" FROM "google_connections" c
JOIN "spaces" s ON c."user_id" IN (s."user_low", s."user_high")
CROSS JOIN (VALUES ('wishes'), ('gifts')) AS i("item")
WHERE c."status" <> 'revoking'
ON CONFLICT DO NOTHING;