CREATE TABLE "moderation"."actions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"report_id" uuid NOT NULL,
	"subject_id" uuid NOT NULL,
	"staff_id" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"until" timestamp with time zone,
	"photo_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "actions_until" CHECK (("moderation"."actions"."action" = 'suspend') = ("moderation"."actions"."until" is not null)),
	CONSTRAINT "actions_photo" CHECK (("moderation"."actions"."action" = 'remove_photo') = ("moderation"."actions"."photo_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "moderation"."reports" ADD COLUMN "reviewer_staff_id" text;--> statement-breakpoint
ALTER TABLE "moderation"."reports" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation"."reports" ADD COLUMN "resolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation"."actions" ADD CONSTRAINT "actions_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "moderation"."reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "actions_subject_idx" ON "moderation"."actions" USING btree ("subject_id","created_at");--> statement-breakpoint
CREATE INDEX "actions_report_idx" ON "moderation"."actions" USING btree ("report_id");--> statement-breakpoint
-- Enforcement records are append-only (TASKS M5.1): nobody, the service included, can change or
-- remove one once written.
CREATE FUNCTION "moderation"."actions_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'moderation.actions is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "actions_append_only" BEFORE UPDATE OR DELETE OR TRUNCATE ON "moderation"."actions" FOR EACH STATEMENT EXECUTE FUNCTION "moderation"."actions_append_only"();
