CREATE TABLE "acs_action_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"device_id" uuid,
	"subscription_id" uuid,
	"mode" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_payload_enc" text,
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
CREATE TABLE "acs_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"acs_id" text NOT NULL,
	"manufacturer" text,
	"product_class" text,
	"serial_number" text,
	"software_version" text,
	"hardware_version" text,
	"last_inform_at" timestamp with time zone,
	"snapshot" jsonb,
	"subscription_id" uuid,
	"link_source" text,
	"link_conflict" text,
	"linked_at" timestamp with time zone,
	"refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "acs_devices_acsId_unique" UNIQUE("acs_id")
);
--> statement-breakpoint
ALTER TABLE "acs_action_runs" ADD CONSTRAINT "acs_action_runs_device_id_acs_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."acs_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acs_action_runs" ADD CONSTRAINT "acs_action_runs_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acs_action_runs" ADD CONSTRAINT "acs_action_runs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acs_devices" ADD CONSTRAINT "acs_devices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acs_action_runs_device_id_created_at_index" ON "acs_action_runs" USING btree ("device_id","created_at");--> statement-breakpoint
CREATE INDEX "acs_action_runs_subscription_id_created_at_index" ON "acs_action_runs" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE INDEX "acs_action_runs_status_index" ON "acs_action_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "acs_devices_subscription_unique" ON "acs_devices" USING btree ("subscription_id") WHERE "acs_devices"."subscription_id" is not null;--> statement-breakpoint
CREATE INDEX "acs_devices_serial_number_index" ON "acs_devices" USING btree ("serial_number");--> statement-breakpoint
CREATE INDEX "acs_devices_last_inform_at_index" ON "acs_devices" USING btree ("last_inform_at");