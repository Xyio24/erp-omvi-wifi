ALTER TABLE "subscriptions" ADD COLUMN "pppoe_password_rotated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pppoe_sync_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "isolation_deferred_until" date;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "isolation_defer_reason" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "isolation_deferred_by" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "isolation_deferred_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_isolation_deferred_by_user_id_fk" FOREIGN KEY ("isolation_deferred_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;