CREATE TABLE "safety"."check_ins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"details" text,
	"state" text DEFAULT 'active' NOT NULL,
	"alerted_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "check_ins_one_open_idx" ON "safety"."check_ins" USING btree ("account_id") WHERE "safety"."check_ins"."state" in ('active', 'alerted');--> statement-breakpoint
CREATE INDEX "check_ins_due_idx" ON "safety"."check_ins" USING btree ("due_at") WHERE "safety"."check_ins"."state" = 'active';