CREATE TABLE "advance_repayments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"advance_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"repayment_date" date NOT NULL,
	"method" text NOT NULL,
	"cash_transaction_id" uuid,
	"commission_id" uuid,
	"notes" text,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "advance_repayments_amount_positive" CHECK ("advance_repayments"."amount" > 0),
	CONSTRAINT "advance_repayments_method_link" CHECK (("advance_repayments"."method" = 'cash' and "advance_repayments"."cash_transaction_id" is not null and "advance_repayments"."commission_id" is null)
        or ("advance_repayments"."method" = 'commission_deduction' and "advance_repayments"."commission_id" is not null and "advance_repayments"."cash_transaction_id" is null))
);
--> statement-breakpoint
CREATE TABLE "staff_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"advance_date" date NOT NULL,
	"description" text NOT NULL,
	"cash_transaction_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"cancel_reason" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_advances_amount_positive" CHECK ("staff_advances"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "cash_categories" ADD COLUMN "system_key" text;--> statement-breakpoint
ALTER TABLE "cash_categories" ADD COLUMN "exclude_from_pnl" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_categories" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD COLUMN "reversal_of_id" uuid;--> statement-breakpoint
ALTER TABLE "commissions" ADD COLUMN "payout_id" uuid;--> statement-breakpoint
ALTER TABLE "commissions" ADD COLUMN "paid_date" date;--> statement-breakpoint
ALTER TABLE "commissions" ADD COLUMN "deducted_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "commissions" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "commissions" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "advance_repayments" ADD CONSTRAINT "advance_repayments_advance_id_staff_advances_id_fk" FOREIGN KEY ("advance_id") REFERENCES "public"."staff_advances"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advance_repayments" ADD CONSTRAINT "advance_repayments_cash_transaction_id_cash_transactions_id_fk" FOREIGN KEY ("cash_transaction_id") REFERENCES "public"."cash_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advance_repayments" ADD CONSTRAINT "advance_repayments_commission_id_commissions_id_fk" FOREIGN KEY ("commission_id") REFERENCES "public"."commissions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advance_repayments" ADD CONSTRAINT "advance_repayments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_cash_transaction_id_cash_transactions_id_fk" FOREIGN KEY ("cash_transaction_id") REFERENCES "public"."cash_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "advance_repayments_advance_id_index" ON "advance_repayments" USING btree ("advance_id");--> statement-breakpoint
CREATE INDEX "advance_repayments_commission_id_index" ON "advance_repayments" USING btree ("commission_id");--> statement-breakpoint
CREATE INDEX "staff_advances_staff_id_status_index" ON "staff_advances" USING btree ("staff_id","status");--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_reversal_of_id_cash_transactions_id_fk" FOREIGN KEY ("reversal_of_id") REFERENCES "public"."cash_transactions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_transactions_tx_date_index" ON "cash_transactions" USING btree ("tx_date");--> statement-breakpoint
CREATE INDEX "cash_transactions_transfer_group_id_index" ON "cash_transactions" USING btree ("transfer_group_id");--> statement-breakpoint
CREATE INDEX "commissions_payout_id_index" ON "commissions" USING btree ("payout_id");--> statement-breakpoint
CREATE INDEX "commissions_work_order_id_index" ON "commissions" USING btree ("work_order_id");--> statement-breakpoint
ALTER TABLE "cash_categories" ADD CONSTRAINT "cash_categories_systemKey_unique" UNIQUE("system_key");--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_reversalOfId_unique" UNIQUE("reversal_of_id");--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_amount_positive" CHECK ("cash_transactions"."amount" > 0);--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_direction_valid" CHECK ("cash_transactions"."direction" in ('in', 'out'));--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_amount_positive" CHECK ("commissions"."amount" > 0);--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_deducted_range" CHECK ("commissions"."deducted_amount" >= 0 and "commissions"."deducted_amount" <= "commissions"."amount");