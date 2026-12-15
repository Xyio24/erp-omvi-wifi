CREATE TABLE "payment_gateway_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"external_id" text NOT NULL,
	"provider_ref" text,
	"subscription_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"periods" smallint DEFAULT 1 NOT NULL,
	"base_amount" integer NOT NULL,
	"admin_fee" integer DEFAULT 0 NOT NULL,
	"amount" integer NOT NULL,
	"provider_fee" integer DEFAULT 0 NOT NULL,
	"channel" text NOT NULL,
	"bank_code" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"review_reason" text,
	"qr_string" text,
	"va_number" text,
	"biller_code" text,
	"pay_url" text,
	"due_date_at_creation" date,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"payment_id" uuid,
	"request_source" text DEFAULT 'staff' NOT NULL,
	"requested_by" text,
	"failure_reason" text,
	"last_polled_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_gateway_charges_amount_positive" CHECK ("payment_gateway_charges"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_gateway_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"api_key_enc" text,
	"webhook_secret_enc" text,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_gateway_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"external_id" text,
	"charge_id" uuid,
	"payload_hash" text NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" text NOT NULL,
	"detail" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text
);
--> statement-breakpoint
CREATE TABLE "payment_gateway_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"trigger" text DEFAULT 'schedule' NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"requested_by" text
);
--> statement-breakpoint
ALTER TABLE "payment_gateway_charges" ADD CONSTRAINT "payment_gateway_charges_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_charges" ADD CONSTRAINT "payment_gateway_charges_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_charges" ADD CONSTRAINT "payment_gateway_charges_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_charges" ADD CONSTRAINT "payment_gateway_charges_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_charges" ADD CONSTRAINT "payment_gateway_charges_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_credentials" ADD CONSTRAINT "payment_gateway_credentials_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_events" ADD CONSTRAINT "payment_gateway_events_charge_id_payment_gateway_charges_id_fk" FOREIGN KEY ("charge_id") REFERENCES "public"."payment_gateway_charges"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_events" ADD CONSTRAINT "payment_gateway_events_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_reconciliations" ADD CONSTRAINT "payment_gateway_reconciliations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_gateway_charges_provider_external_unique" ON "payment_gateway_charges" USING btree ("provider","external_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_charges_subscription_id_status_index" ON "payment_gateway_charges" USING btree ("subscription_id","status");--> statement-breakpoint
CREATE INDEX "payment_gateway_charges_status_expires_at_index" ON "payment_gateway_charges" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "payment_gateway_charges_customer_id_index" ON "payment_gateway_charges" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_charges_created_at_index" ON "payment_gateway_charges" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_gateway_credentials_provider_env_unique" ON "payment_gateway_credentials" USING btree ("provider","environment");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_gateway_events_provider_event_unique" ON "payment_gateway_events" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_events_charge_id_index" ON "payment_gateway_events" USING btree ("charge_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_events_result_received_at_index" ON "payment_gateway_events" USING btree ("result","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_gateway_reconciliations_schedule_once" ON "payment_gateway_reconciliations" USING btree ("business_date") WHERE "payment_gateway_reconciliations"."trigger" = 'schedule';--> statement-breakpoint
CREATE INDEX "payment_gateway_reconciliations_started_at_index" ON "payment_gateway_reconciliations" USING btree ("started_at");