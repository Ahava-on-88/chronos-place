CREATE SCHEMA "messaging";
--> statement-breakpoint
CREATE TABLE "messaging"."devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"identity_key" text NOT NULL,
	"signing_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messaging"."envelopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sender_account_id" uuid NOT NULL,
	"sender_device_id" uuid NOT NULL,
	"recipient_account_id" uuid NOT NULL,
	"recipient_device_id" uuid NOT NULL,
	"match_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"client_message_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "envelopes_kind_check" CHECK ("messaging"."envelopes"."kind" in ('pre_key', 'message')),
	CONSTRAINT "envelopes_not_self" CHECK ("messaging"."envelopes"."sender_account_id" <> "messaging"."envelopes"."recipient_account_id"),
	CONSTRAINT "envelopes_size_check" CHECK (octet_length("messaging"."envelopes"."ciphertext") between 1 and 65536)
);
--> statement-breakpoint
CREATE TABLE "messaging"."fallback_keys" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL,
	"public_key" text NOT NULL,
	"signature" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messaging"."one_time_keys" (
	"device_id" uuid NOT NULL,
	"key_id" text NOT NULL,
	"public_key" text NOT NULL,
	"signature" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "one_time_keys_device_id_key_id_pk" PRIMARY KEY("device_id","key_id")
);
--> statement-breakpoint
CREATE TABLE "messaging"."outbox" (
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
ALTER TABLE "messaging"."envelopes" ADD CONSTRAINT "envelopes_recipient_device_id_devices_id_fk" FOREIGN KEY ("recipient_device_id") REFERENCES "messaging"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."fallback_keys" ADD CONSTRAINT "fallback_keys_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "messaging"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging"."one_time_keys" ADD CONSTRAINT "one_time_keys_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "messaging"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "devices_account_unique" ON "messaging"."devices" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "envelopes_client_message_unique" ON "messaging"."envelopes" USING btree ("sender_account_id","client_message_id");--> statement-breakpoint
CREATE INDEX "envelopes_inbox_idx" ON "messaging"."envelopes" USING btree ("recipient_device_id","sent_at","id");--> statement-breakpoint
CREATE INDEX "envelopes_match_idx" ON "messaging"."envelopes" USING btree ("match_id");--> statement-breakpoint
CREATE INDEX "envelopes_sender_idx" ON "messaging"."envelopes" USING btree ("sender_account_id");--> statement-breakpoint
CREATE INDEX "envelopes_recipient_idx" ON "messaging"."envelopes" USING btree ("recipient_account_id");--> statement-breakpoint
CREATE INDEX "envelopes_expiry_idx" ON "messaging"."envelopes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "one_time_keys_claim_idx" ON "messaging"."one_time_keys" USING btree ("device_id","created_at");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "messaging"."outbox" USING btree ("published_at","next_attempt_at");