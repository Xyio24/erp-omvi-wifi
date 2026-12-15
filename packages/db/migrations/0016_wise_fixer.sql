CREATE TABLE "hotspot_action_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"router_id" uuid NOT NULL,
	"batch_id" uuid,
	"mode" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"commands" jsonb DEFAULT '[]'::jsonb NOT NULL,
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
CREATE TABLE "hotspot_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"router_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mikrotik_profile" text NOT NULL,
	"server_name" text,
	"uptime_limit" text,
	"quota_bytes" bigint,
	"shared_users" integer DEFAULT 1 NOT NULL,
	"rate_limit" text,
	"price" integer DEFAULT 0 NOT NULL,
	"validity_days" integer,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotspot_profiles_price_range" CHECK ("hotspot_profiles"."price" >= 0),
	CONSTRAINT "hotspot_profiles_shared_users_range" CHECK ("hotspot_profiles"."shared_users" between 1 and 100),
	CONSTRAINT "hotspot_profiles_validity_range" CHECK ("hotspot_profiles"."validity_days" is null or "hotspot_profiles"."validity_days" between 1 and 3650)
);
--> statement-breakpoint
CREATE TABLE "hotspot_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idempotency_key" text NOT NULL,
	"voucher_count" integer NOT NULL,
	"total" integer NOT NULL,
	"cash_account_id" uuid NOT NULL,
	"cash_transaction_id" uuid,
	"reseller_staff_id" uuid,
	"commission_percent" integer DEFAULT 0 NOT NULL,
	"commission_amount" integer DEFAULT 0 NOT NULL,
	"commission_id" uuid,
	"sold_by" text,
	"sold_by_label" text DEFAULT 'Sistem' NOT NULL,
	"notes" text,
	"sold_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hotspot_sales_idempotencyKey_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "hotspot_sales_total_nonneg" CHECK ("hotspot_sales"."total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "voucher_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"router_id" uuid NOT NULL,
	"count" integer NOT NULL,
	"prefix" text DEFAULT '' NOT NULL,
	"code_length" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_by" text,
	"created_by_label" text DEFAULT 'Sistem' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_batches_code_unique" UNIQUE("code"),
	CONSTRAINT "voucher_batches_count_range" CHECK ("voucher_batches"."count" between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"router_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"code_enc" text NOT NULL,
	"code_hash" text NOT NULL,
	"status" text DEFAULT 'generated' NOT NULL,
	"price" integer NOT NULL,
	"sale_id" uuid,
	"sold_at" timestamp with time zone,
	"sold_by" text,
	"synced_at" timestamp with time zone,
	"sync_error" text,
	"retire_requested_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"first_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"used_uptime_sec" integer DEFAULT 0 NOT NULL,
	"used_bytes" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vouchers_price_nonneg" CHECK ("vouchers"."price" >= 0)
);
--> statement-breakpoint
ALTER TABLE "hotspot_action_runs" ADD CONSTRAINT "hotspot_action_runs_router_id_network_devices_id_fk" FOREIGN KEY ("router_id") REFERENCES "public"."network_devices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_action_runs" ADD CONSTRAINT "hotspot_action_runs_batch_id_voucher_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."voucher_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_action_runs" ADD CONSTRAINT "hotspot_action_runs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_profiles" ADD CONSTRAINT "hotspot_profiles_router_id_network_devices_id_fk" FOREIGN KEY ("router_id") REFERENCES "public"."network_devices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_cash_account_id_cash_accounts_id_fk" FOREIGN KEY ("cash_account_id") REFERENCES "public"."cash_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_cash_transaction_id_cash_transactions_id_fk" FOREIGN KEY ("cash_transaction_id") REFERENCES "public"."cash_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_reseller_staff_id_staff_id_fk" FOREIGN KEY ("reseller_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_commission_id_commissions_id_fk" FOREIGN KEY ("commission_id") REFERENCES "public"."commissions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_sold_by_user_id_fk" FOREIGN KEY ("sold_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hotspot_sales" ADD CONSTRAINT "hotspot_sales_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_profile_id_hotspot_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."hotspot_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_router_id_network_devices_id_fk" FOREIGN KEY ("router_id") REFERENCES "public"."network_devices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_batches" ADD CONSTRAINT "voucher_batches_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_batch_id_voucher_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."voucher_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_profile_id_hotspot_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."hotspot_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_router_id_network_devices_id_fk" FOREIGN KEY ("router_id") REFERENCES "public"."network_devices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_sale_id_hotspot_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."hotspot_sales"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_sold_by_user_id_fk" FOREIGN KEY ("sold_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hotspot_action_runs_batch_id_created_at_index" ON "hotspot_action_runs" USING btree ("batch_id","created_at");--> statement-breakpoint
CREATE INDEX "hotspot_action_runs_router_id_action_created_at_index" ON "hotspot_action_runs" USING btree ("router_id","action","created_at");--> statement-breakpoint
CREATE INDEX "hotspot_action_runs_status_index" ON "hotspot_action_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "hotspot_profiles_router_name_unique" ON "hotspot_profiles" USING btree ("router_id","name");--> statement-breakpoint
CREATE INDEX "hotspot_sales_sold_at_index" ON "hotspot_sales" USING btree ("sold_at");--> statement-breakpoint
CREATE INDEX "hotspot_sales_sold_by_index" ON "hotspot_sales" USING btree ("sold_by");--> statement-breakpoint
CREATE INDEX "voucher_batches_profile_id_index" ON "voucher_batches" USING btree ("profile_id");--> statement-breakpoint
CREATE INDEX "voucher_batches_created_at_index" ON "voucher_batches" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_code_hash_unique" ON "vouchers" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_batch_seq_unique" ON "vouchers" USING btree ("batch_id","seq");--> statement-breakpoint
CREATE INDEX "vouchers_batch_id_status_index" ON "vouchers" USING btree ("batch_id","status");--> statement-breakpoint
CREATE INDEX "vouchers_router_id_status_index" ON "vouchers" USING btree ("router_id","status");--> statement-breakpoint
CREATE INDEX "vouchers_sale_id_index" ON "vouchers" USING btree ("sale_id");