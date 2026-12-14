ALTER TABLE "payments" ADD COLUMN "normal_amount" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "amount_override_reason" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "voided_by" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "previous_due_date" date;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "restored_from_isolation" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "previous_isolated_since" date;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_subscription_id_created_at_index" ON "payments" USING btree ("subscription_id","created_at");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_idempotencyKey_unique" UNIQUE("idempotency_key");