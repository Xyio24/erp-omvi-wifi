ALTER TABLE "message_outbox" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "message_outbox" ADD COLUMN "ack" smallint;--> statement-breakpoint
ALTER TABLE "message_outbox" ADD COLUMN "ack_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_outbox" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "message_outbox" ADD COLUMN "attempted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "message_outbox_provider_message_id_index" ON "message_outbox" USING btree ("provider_message_id");--> statement-breakpoint
CREATE INDEX "message_outbox_created_at_index" ON "message_outbox" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "message_outbox_sent_at_index" ON "message_outbox" USING btree ("sent_at");--> statement-breakpoint
ALTER TABLE "message_outbox" ADD CONSTRAINT "message_outbox_dedupeKey_unique" UNIQUE("dedupe_key");