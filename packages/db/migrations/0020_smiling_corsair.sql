CREATE TABLE "inbox_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"msisdn" text NOT NULL,
	"display_name" text,
	"customer_id" uuid,
	"match_state" text DEFAULT 'none' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee_staff_id" uuid,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_conversations_msisdn_unique" UNIQUE("msisdn")
);
--> statement-breakpoint
CREATE TABLE "inbox_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"waha_id" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"has_media" boolean DEFAULT false NOT NULL,
	"media_meta" jsonb,
	"sent_at" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"read_by" text,
	"auto_action" text,
	"ticket_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_assignee_staff_id_staff_id_fk" FOREIGN KEY ("assignee_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_conversation_id_inbox_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."inbox_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_read_by_user_id_fk" FOREIGN KEY ("read_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_conversations_status_last_message_at_index" ON "inbox_conversations" USING btree ("status","last_message_at");--> statement-breakpoint
CREATE INDEX "inbox_conversations_customer_id_index" ON "inbox_conversations" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "inbox_conversations_assignee_staff_id_index" ON "inbox_conversations" USING btree ("assignee_staff_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_messages_wahaId_unique" ON "inbox_messages" USING btree ("waha_id");--> statement-breakpoint
CREATE INDEX "inbox_messages_conversation_id_received_at_index" ON "inbox_messages" USING btree ("conversation_id","received_at");--> statement-breakpoint
CREATE INDEX "inbox_messages_received_at_index" ON "inbox_messages" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "inbox_messages_unread" ON "inbox_messages" USING btree ("conversation_id") WHERE "inbox_messages"."read_at" is null;