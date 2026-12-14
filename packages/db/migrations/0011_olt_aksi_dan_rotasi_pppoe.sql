CREATE TABLE "olt_action_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"olt_id" uuid NOT NULL,
	"subscription_id" uuid,
	"work_order_id" uuid,
	"rotation_id" uuid,
	"mode" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_payload_enc" text,
	"commands" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output" text,
	"result" jsonb,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"actor_user_id" text,
	"actor_label" text DEFAULT 'Sistem' NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pppoe_rotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"new_password_enc" text,
	"dry_run" boolean DEFAULT true NOT NULL,
	"error" text,
	"requested_by" text,
	"requested_by_label" text DEFAULT 'Sistem' NOT NULL,
	"onu_done_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "olts" ADD COLUMN "live_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "olt_action_runs" ADD CONSTRAINT "olt_action_runs_olt_id_olts_id_fk" FOREIGN KEY ("olt_id") REFERENCES "public"."olts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "olt_action_runs" ADD CONSTRAINT "olt_action_runs_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "olt_action_runs" ADD CONSTRAINT "olt_action_runs_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "olt_action_runs" ADD CONSTRAINT "olt_action_runs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pppoe_rotations" ADD CONSTRAINT "pppoe_rotations_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pppoe_rotations" ADD CONSTRAINT "pppoe_rotations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "olt_action_runs_olt_id_created_at_index" ON "olt_action_runs" USING btree ("olt_id","created_at");--> statement-breakpoint
CREATE INDEX "olt_action_runs_subscription_id_created_at_index" ON "olt_action_runs" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE INDEX "olt_action_runs_work_order_id_index" ON "olt_action_runs" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "olt_action_runs_status_index" ON "olt_action_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pppoe_rotations_subscription_id_created_at_index" ON "pppoe_rotations" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pppoe_rotations_open_per_subscription" ON "pppoe_rotations" USING btree ("subscription_id") WHERE "pppoe_rotations"."status" in ('pending', 'onu_done', 'failed');