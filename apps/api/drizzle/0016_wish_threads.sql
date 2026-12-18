CREATE TABLE "wish_threads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"space_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"created_period_id" uuid NOT NULL,
	"private_to" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"wish_id" uuid NOT NULL,
	CONSTRAINT "wish_threads_wish" UNIQUE("wish_id"),
	CONSTRAINT "wish_threads_not_private" CHECK ("wish_threads"."private_to" is null),
	CONSTRAINT "wish_threads_deleted" CHECK (num_nulls("wish_threads"."deleted_at", "wish_threads"."deleted_by") in (0, 2))
);
--> statement-breakpoint
ALTER TABLE "mail_marks" DROP CONSTRAINT "mail_marks_source";--> statement-breakpoint
ALTER TABLE "space_actions" DROP CONSTRAINT "space_actions_kind";--> statement-breakpoint
ALTER TABLE "space_changes" DROP CONSTRAINT "space_changes_record_type";--> statement-breakpoint
ALTER TABLE "space_reads" DROP CONSTRAINT "space_reads_record_type";--> statement-breakpoint
ALTER TABLE "wish_threads" ADD CONSTRAINT "wish_threads_id_documents_id_fk" FOREIGN KEY ("id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wish_threads" ADD CONSTRAINT "wish_threads_wish_id_wishes_id_fk" FOREIGN KEY ("wish_id") REFERENCES "public"."wishes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wish_threads_space" ON "wish_threads" USING btree ("space_id");--> statement-breakpoint
ALTER TABLE "mail_marks" ADD CONSTRAINT "mail_marks_source" CHECK ("mail_marks"."source" in ('diary', 'shared_page', 'wish', 'gift', 'gift_card', 'wish_thread', 'anniversary', 'backup'));--> statement-breakpoint
ALTER TABLE "space_actions" ADD CONSTRAINT "space_actions_kind" CHECK ((record_type = 'wish' and kind in ('prepare', 'unprepare', 'receive')) or (record_type = 'gift' and kind in ('reveal', 'set_date', 'set_occasion')) or (record_type = 'anniversary' and kind in ('set_date', 'set_count')) or (record_type = 'shared_page' and kind in ('renamed', 'wrote')) or (record_type = 'wish_thread' and kind in ('wrote')));--> statement-breakpoint
ALTER TABLE "space_changes" ADD CONSTRAINT "space_changes_record_type" CHECK ("space_changes"."record_type" in ('wish', 'gift', 'gift_card', 'anniversary', 'shared_page', 'wish_thread'));--> statement-breakpoint
ALTER TABLE "space_reads" ADD CONSTRAINT "space_reads_record_type" CHECK ("space_reads"."record_type" in ('wish', 'gift', 'gift_card', 'anniversary', 'shared_page', 'wish_thread'));