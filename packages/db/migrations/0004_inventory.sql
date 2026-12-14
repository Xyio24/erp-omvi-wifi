ALTER TABLE "onu_devices" ADD COLUMN "qc_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD COLUMN "line_no" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD COLUMN "received_qty" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD COLUMN "approved_by" text;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD COLUMN "received_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_request_lines_purchase_request_id_line_no_index" ON "purchase_request_lines" USING btree ("purchase_request_id","line_no");--> statement-breakpoint
CREATE INDEX "stock_movements_staff_id_index" ON "stock_movements" USING btree ("staff_id");--> statement-breakpoint
CREATE INDEX "stock_movements_ref_type_ref_id_index" ON "stock_movements" USING btree ("ref_type","ref_id");--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_qty_positive" CHECK ("purchase_request_lines"."qty" > 0);--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_received_range" CHECK ("purchase_request_lines"."received_qty" >= 0 and "purchase_request_lines"."received_qty" <= "purchase_request_lines"."qty");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_valid" CHECK ("stock_movements"."type" in ('in', 'out', 'return', 'adjust'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_qty_sign" CHECK (("stock_movements"."type" = 'adjust' and "stock_movements"."qty" <> 0) or ("stock_movements"."type" <> 'adjust' and "stock_movements"."qty" > 0));