CREATE SCHEMA "moderation";
--> statement-breakpoint
CREATE TABLE "moderation"."evidence" (
	"report_id" uuid PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "evidence_size" CHECK (octet_length("moderation"."evidence"."ciphertext") between 33 and 262144)
);
--> statement-breakpoint
CREATE TABLE "moderation"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"partition_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation"."reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reporter_id" uuid,
	"subject_id" uuid NOT NULL,
	"match_id" uuid,
	"category" text NOT NULL,
	"severity" text NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_not_self" CHECK ("moderation"."reports"."reporter_id" is null or "moderation"."reports"."reporter_id" <> "moderation"."reports"."subject_id")
);
--> statement-breakpoint
ALTER TABLE "moderation"."evidence" ADD CONSTRAINT "evidence_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "moderation"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "moderation"."outbox" USING btree ("published_at","next_attempt_at");--> statement-breakpoint
CREATE INDEX "reports_reporter_idx" ON "moderation"."reports" USING btree ("reporter_id");--> statement-breakpoint
CREATE INDEX "reports_subject_idx" ON "moderation"."reports" USING btree ("subject_id","created_at");--> statement-breakpoint
CREATE INDEX "reports_queue_idx" ON "moderation"."reports" USING btree ("status","severity","created_at");