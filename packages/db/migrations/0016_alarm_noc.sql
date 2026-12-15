CREATE TABLE "alarm_conditions" (
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"type" text NOT NULL,
	"bad_cycles" integer DEFAULT 0 NOT NULL,
	"good_cycles" integer DEFAULT 0 NOT NULL,
	"last_sample_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alarm_conditions_scope_type_scope_id_type_pk" PRIMARY KEY("scope_type","scope_id","type")
);

--> statement-breakpoint
CREATE TABLE "alarm_maintenance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text NOT NULL,
	"created_by" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
ALTER TABLE "alarms" ADD COLUMN "ticket_id" uuid;
--> statement-breakpoint
ALTER TABLE "alarms" ADD COLUMN "ack_note" text;
--> statement-breakpoint
ALTER TABLE "alarms" ADD COLUMN "notified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "alarms" ADD COLUMN "recovery_notified_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "alarm_maintenance" ADD CONSTRAINT "alarm_maintenance_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "alarm_maintenance" ADD CONSTRAINT "alarm_maintenance_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "alarm_maintenance_scope_type_scope_id_index" ON "alarm_maintenance" USING btree ("scope_type","scope_id");
--> statement-breakpoint
CREATE INDEX "alarm_maintenance_ends_at_index" ON "alarm_maintenance" USING btree ("ends_at");
--> statement-breakpoint
ALTER TABLE "alarms" ADD CONSTRAINT "alarms_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "alarms_parent_alarm_id_index" ON "alarms" USING btree ("parent_alarm_id");
--> statement-breakpoint
CREATE INDEX "alarms_ticket_id_index" ON "alarms" USING btree ("ticket_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "alarms_open_scope_type" ON "alarms" USING btree ("scope_type","scope_id","type") WHERE "alarms"."cleared_at" is null;
