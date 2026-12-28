CREATE TYPE "public"."feed_read_outcome" AS ENUM('read', 'unchanged', 'failed');--> statement-breakpoint
CREATE TYPE "public"."source_access_status" AS ENUM('cleared', 'permission_needed', 'unavailable');--> statement-breakpoint
CREATE TABLE "feed_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer NOT NULL,
	"outcome" "feed_read_outcome" NOT NULL,
	"http_status" integer,
	"bytes" integer,
	"items_seen" integer DEFAULT 0 NOT NULL,
	"items_new" integer DEFAULT 0 NOT NULL,
	"items_changed" integer DEFAULT 0 NOT NULL,
	"items_skipped" integer DEFAULT 0 NOT NULL,
	"items_rejected" integer DEFAULT 0 NOT NULL,
	"reasons" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"newest_item_at" timestamp with time zone,
	"error_code" varchar(60),
	"error" text
);
--> statement-breakpoint
ALTER TABLE "articles" ALTER COLUMN "summary" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "guid" text;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "excerpt" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "origin_credit" varchar(160);--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "categories" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "published_date_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "content_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "access_status" "source_access_status" DEFAULT 'unavailable' NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "terms_url" text;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "verified_at" date;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "permission_note" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "next_fetch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "consecutive_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "last_error_code" varchar(60);--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "feed_etag" text;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "feed_last_modified" text;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "robots_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "robots_allowed" boolean;--> statement-breakpoint
ALTER TABLE "feed_reads" ADD CONSTRAINT "feed_reads_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feed_reads_source_started_idx" ON "feed_reads" USING btree ("source_id","started_at");--> statement-breakpoint
CREATE INDEX "feed_reads_started_idx" ON "feed_reads" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "articles_source_guid_idx" ON "articles" USING btree ("source_id","guid");--> statement-breakpoint
CREATE INDEX "articles_source_hash_idx" ON "articles" USING btree ("source_id","content_hash");