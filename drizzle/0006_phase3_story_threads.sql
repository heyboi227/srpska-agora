ALTER TABLE "threads" ADD COLUMN "story_id" uuid;--> statement-breakpoint
ALTER TABLE "threads" ADD COLUMN "is_party_political" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "threads" ADD CONSTRAINT "threads_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "threads_story_idx" ON "threads" USING btree ("story_id");