CREATE TABLE "messaging"."attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uploader_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"byte_length" integer NOT NULL,
	"object_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "attachments_kind_check" CHECK ("messaging"."attachments"."kind" in ('photo', 'voice')),
	CONSTRAINT "attachments_size_check" CHECK ("messaging"."attachments"."byte_length" between 1 and 10486784)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_object_unique" ON "messaging"."attachments" USING btree ("object_key");--> statement-breakpoint
CREATE INDEX "attachments_match_idx" ON "messaging"."attachments" USING btree ("match_id");--> statement-breakpoint
CREATE INDEX "attachments_uploader_idx" ON "messaging"."attachments" USING btree ("uploader_id");--> statement-breakpoint
CREATE INDEX "attachments_recipient_idx" ON "messaging"."attachments" USING btree ("recipient_id");--> statement-breakpoint
CREATE INDEX "attachments_expiry_idx" ON "messaging"."attachments" USING btree ("expires_at");