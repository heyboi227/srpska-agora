CREATE TYPE "public"."story_note_status" AS ENUM('published', 'headline_only', 'rejected');--> statement-breakpoint
ALTER TYPE "public"."action_type" ADD VALUE 'write_note';--> statement-breakpoint
ALTER TYPE "public"."scheduler_action_kind" ADD VALUE 'note';--> statement-breakpoint
CREATE TABLE "story_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"story_id" uuid NOT NULL,
	"status" "story_note_status" NOT NULL,
	"points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"unclear" text,
	"community_id" uuid,
	"is_party_political" boolean DEFAULT false NOT NULL,
	"sensitivity" text[] DEFAULT '{}' NOT NULL,
	"codes" text[] DEFAULT '{}' NOT NULL,
	"read_articles" jsonb NOT NULL,
	"action_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "note_removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "note_removed_by_account_id" uuid;--> statement-breakpoint
ALTER TABLE "story_notes" ADD CONSTRAINT "story_notes_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_notes" ADD CONSTRAINT "story_notes_community_id_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."communities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_notes_story_idx" ON "story_notes" USING btree ("story_id","created_at");--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_note_removed_by_account_id_accounts_id_fk" FOREIGN KEY ("note_removed_by_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;