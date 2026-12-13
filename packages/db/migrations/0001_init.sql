CREATE TYPE "public"."staff_role" AS ENUM('owner', 'super_admin', 'admin', 'kasir', 'noc', 'teknisi', 'sales');--> statement-breakpoint
CREATE TYPE "public"."onu_status" AS ENUM('stock', 'installed', 'faulty', 'returned', 'lost');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('pending_install', 'active', 'isolated', 'suspended', 'terminated');--> statement-breakpoint
CREATE TYPE "public"."wo_status" AS ENUM('draft', 'assigned', 'in_progress', 'submitted', 'validated', 'closed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."wo_type" AS ENUM('open_area', 'build_rk', 'build_odp', 'psb', 'gangguan', 'dismantle', 'relocate', 'device_swap');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text,
	"external_url" text,
	"mime_type" text,
	"size_bytes" integer,
	"uploaded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_user_id" text,
	"actor_label" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "counters" (
	"key" text PRIMARY KEY NOT NULL,
	"value" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "staff" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"user_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_userId_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "staff_roles" (
	"staff_id" uuid NOT NULL,
	"role" "staff_role" NOT NULL,
	CONSTRAINT "staff_roles_staff_id_role_pk" PRIMARY KEY("staff_id","role")
);
--> statement-breakpoint
CREATE TABLE "areas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"short_code" text NOT NULL,
	"pon_port_id" uuid,
	"coverage" geometry(Polygon,4326),
	"opened_at" date,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "areas_name_unique" UNIQUE("name"),
	CONSTRAINT "areas_shortCode_unique" UNIQUE("short_code"),
	CONSTRAINT "areas_ponPortId_unique" UNIQUE("pon_port_id")
);
--> statement-breakpoint
CREATE TABLE "cable_segments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text,
	"cable_type" text,
	"core_count" smallint,
	"length_m" double precision,
	"path" geometry(LineString,4326) NOT NULL,
	"from_type" text,
	"from_id" uuid,
	"to_type" text,
	"to_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "odp_ports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"odp_id" uuid NOT NULL,
	"port_no" smallint NOT NULL,
	"output_power_dbm" real,
	CONSTRAINT "odp_ports_odpId_portNo_unique" UNIQUE("odp_id","port_no"),
	CONSTRAINT "odp_ports_port_range" CHECK ("odp_ports"."port_no" between 1 and 8)
);
--> statement-breakpoint
CREATE TABLE "odps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rk_port_id" uuid,
	"parent_odp_id" uuid,
	"code" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"location" geometry(Point,4326),
	"location_raw" text,
	"placement" text,
	"distance_m" double precision,
	"cable_type" text,
	"cable_used_m" double precision,
	"cable_note" text,
	"input_power_dbm" real,
	"built_at" date,
	"pic_staff_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "odps_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "olts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"vendor" text DEFAULT 'ZTE' NOT NULL,
	"model" text DEFAULT 'C320' NOT NULL,
	"mgmt_host" text,
	"snmp_version" text DEFAULT '2c',
	"snmp_community_enc" text,
	"cli_protocol" text DEFAULT 'telnet',
	"cli_port" integer,
	"cli_username" text,
	"cli_password_enc" text,
	"location" geometry(Point,4326),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "olts_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "pon_ports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"olt_id" uuid NOT NULL,
	"shelf" smallint NOT NULL,
	"slot" smallint NOT NULL,
	"port" smallint NOT NULL,
	"code" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pon_ports_oltId_shelf_slot_port_unique" UNIQUE("olt_id","shelf","slot","port"),
	CONSTRAINT "pon_ports_oltId_code_unique" UNIQUE("olt_id","code")
);
--> statement-breakpoint
CREATE TABLE "power_readings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"node_type" text NOT NULL,
	"node_id" uuid NOT NULL,
	"port_no" smallint,
	"kind" text NOT NULL,
	"value_dbm" real NOT NULL,
	"source" text NOT NULL,
	"work_order_id" uuid,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rk_ports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rk_id" uuid NOT NULL,
	"port_no" smallint NOT NULL,
	"output_power_dbm" real,
	CONSTRAINT "rk_ports_rkId_portNo_unique" UNIQUE("rk_id","port_no"),
	CONSTRAINT "rk_ports_port_range" CHECK ("rk_ports"."port_no" between 1 and 8)
);
--> statement-breakpoint
CREATE TABLE "rks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"area_id" uuid NOT NULL,
	"rk_no" smallint NOT NULL,
	"code" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"location" geometry(Point,4326),
	"location_raw" text,
	"placement" text,
	"distance_m" double precision,
	"cable_type" text,
	"cable_used_m" double precision,
	"input_power_dbm" real,
	"built_at" date,
	"pic_staff_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rks_code_unique" UNIQUE("code"),
	CONSTRAINT "rks_areaId_rkNo_unique" UNIQUE("area_id","rk_no"),
	CONSTRAINT "rks_rk_no_range" CHECK ("rks"."rk_no" between 1 and 2)
);
--> statement-breakpoint
CREATE TABLE "ont_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"brand" text,
	"category" text,
	"last_number" integer DEFAULT 0 NOT NULL,
	"provisioning_template" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ont_models_name_unique" UNIQUE("name"),
	CONSTRAINT "ont_models_prefix_unique" UNIQUE("prefix")
);
--> statement-breakpoint
CREATE TABLE "onu_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_code" text NOT NULL,
	"model_id" uuid NOT NULL,
	"gpon_sn" text NOT NULL,
	"superadmin_user_enc" text,
	"superadmin_pass_enc" text,
	"status" "onu_status" DEFAULT 'stock' NOT NULL,
	"received_at" date,
	"issued_at" date,
	"qc_staff_id" uuid,
	"qc_label" text,
	"qc_note" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onu_devices_assetCode_unique" UNIQUE("asset_code"),
	CONSTRAINT "onu_devices_gponSn_unique" UNIQUE("gpon_sn")
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"id_strategy" text DEFAULT 'legacy-odp-port' NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"address" text,
	"location" geometry(Point,4326),
	"location_raw" text,
	"nik" text,
	"closing_by_staff_id" uuid,
	"closing_by_label" text,
	"cashback_program" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"closing_by_staff_id" uuid,
	"closing_by_label" text,
	"name" text NOT NULL,
	"address" text,
	"phone" text,
	"location" geometry(Point,4326),
	"location_raw" text,
	"package_id" uuid,
	"package_interest" text,
	"requested_install_date" date,
	"cashback_info" text,
	"status" text DEFAULT 'new' NOT NULL,
	"converted_customer_id" uuid,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"speed_mbps" integer NOT NULL,
	"price" integer NOT NULL,
	"mikrotik_profile" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packages_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"package_id" uuid NOT NULL,
	"status" "subscription_status" DEFAULT 'pending_install' NOT NULL,
	"is_fasum" boolean DEFAULT false NOT NULL,
	"odp_port_id" uuid,
	"pon_port_id" uuid,
	"onu_index" smallint,
	"onu_device_id" uuid,
	"pppoe_username" text NOT NULL,
	"pppoe_password_enc" text,
	"psb_date" date,
	"activated_at" timestamp with time zone,
	"next_due_date" date,
	"isolated_since" date,
	"terminated_at" timestamp with time zone,
	"termination_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_order_assignees" (
	"work_order_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"is_lead" boolean DEFAULT false NOT NULL,
	CONSTRAINT "work_order_assignees_work_order_id_staff_id_pk" PRIMARY KEY("work_order_id","staff_id")
);
--> statement-breakpoint
CREATE TABLE "work_order_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"work_order_id" uuid NOT NULL,
	"from_status" "wo_status",
	"to_status" "wo_status" NOT NULL,
	"note" text,
	"actor_user_id" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"type" "wo_type" NOT NULL,
	"status" "wo_status" DEFAULT 'draft' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"title" text NOT NULL,
	"area_id" uuid,
	"rk_id" uuid,
	"odp_id" uuid,
	"customer_id" uuid,
	"subscription_id" uuid,
	"lead_id" uuid,
	"scheduled_date" date,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"submission" jsonb,
	"notes" text,
	"created_by" text,
	"submitted_at" timestamp with time zone,
	"validated_by" text,
	"validated_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "cash_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"account_number" text,
	"holder_name" text,
	"opening_balance" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_accounts_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "cash_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"direction" text NOT NULL,
	"system" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "cash_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount" integer NOT NULL,
	"tx_date" date NOT NULL,
	"category_id" uuid,
	"description" text NOT NULL,
	"transfer_group_id" uuid,
	"ref_type" text,
	"ref_id" uuid,
	"customer_id" uuid,
	"staff_id" uuid,
	"counterparty" text,
	"pic_label" text,
	"needs_review" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid,
	"customer_id" uuid,
	"work_order_id" uuid,
	"type" text NOT NULL,
	"amount" integer NOT NULL,
	"status" text DEFAULT 'accrued' NOT NULL,
	"paid_transaction_id" uuid,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "isolation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"result" text NOT NULL,
	"detail" text,
	"actor_user_id" text,
	"executed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"subscription_id" uuid,
	"amount" integer NOT NULL,
	"method" text NOT NULL,
	"cash_account_id" uuid,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"proof_date" date,
	"period_start" date,
	"period_end" date,
	"periods" smallint DEFAULT 1 NOT NULL,
	"source" text NOT NULL,
	"cashier_staff_id" uuid,
	"cashier_label" text,
	"notes" text,
	"created_by" text,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sku" text,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"brand" text,
	"unit" text NOT NULL,
	"min_stock" double precision DEFAULT 0 NOT NULL,
	"is_serialized" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_sku_unique" UNIQUE("sku"),
	CONSTRAINT "items_name_brand_unique" UNIQUE("name","brand")
);
--> statement-breakpoint
CREATE TABLE "purchase_request_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purchase_request_id" uuid NOT NULL,
	"item_id" uuid,
	"item_name" text NOT NULL,
	"category" text,
	"qty" double precision NOT NULL,
	"unit" text,
	"unit_price" integer DEFAULT 0 NOT NULL,
	"link" text,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "purchase_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"supplier_id" uuid,
	"requested_by" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requests_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"type" text NOT NULL,
	"qty" double precision NOT NULL,
	"ref_type" text,
	"ref_id" uuid,
	"customer_id" uuid,
	"staff_id" uuid,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	"created_by" text
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact" text,
	"url" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "message_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_key" text,
	"channel" text NOT NULL,
	"to_chat_id" text NOT NULL,
	"to_label" text,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"provider_message_id" text,
	"ref_type" text,
	"ref_id" uuid,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"audience" text NOT NULL,
	"send_mode" text DEFAULT 'both' NOT NULL,
	"body" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"updated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_templates_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "wa_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"chat_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_targets_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "alarms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"affected_count" integer DEFAULT 1 NOT NULL,
	"parent_alarm_id" uuid,
	"ticket_work_order_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	"ack_at" timestamp with time zone,
	"ack_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "network_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text DEFAULT 'mikrotik' NOT NULL,
	"role" text DEFAULT 'pppoe_server' NOT NULL,
	"name" text NOT NULL,
	"host" text NOT NULL,
	"api_port" integer DEFAULT 8729 NOT NULL,
	"api_tls" boolean DEFAULT true NOT NULL,
	"username" text,
	"password_enc" text,
	"snmp_community_enc" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_devices_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "onu_optical" (
	"time" timestamp with time zone NOT NULL,
	"subscription_id" uuid NOT NULL,
	"onu_rx_dbm" real,
	"onu_tx_dbm" real,
	"olt_rx_dbm" real,
	"temperature_c" real,
	"voltage_v" real
);
--> statement-breakpoint
CREATE TABLE "onu_state_samples" (
	"time" timestamp with time zone NOT NULL,
	"subscription_id" uuid NOT NULL,
	"state" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "traffic_samples" (
	"time" timestamp with time zone NOT NULL,
	"subscription_id" uuid NOT NULL,
	"rx_bps" bigint,
	"tx_bps" bigint,
	"online" boolean NOT NULL,
	"ip_address" text
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_uploaded_by_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff" ADD CONSTRAINT "staff_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_pon_port_id_pon_ports_id_fk" FOREIGN KEY ("pon_port_id") REFERENCES "public"."pon_ports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odp_ports" ADD CONSTRAINT "odp_ports_odp_id_odps_id_fk" FOREIGN KEY ("odp_id") REFERENCES "public"."odps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odps" ADD CONSTRAINT "odps_rk_port_id_rk_ports_id_fk" FOREIGN KEY ("rk_port_id") REFERENCES "public"."rk_ports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odps" ADD CONSTRAINT "odps_pic_staff_id_staff_id_fk" FOREIGN KEY ("pic_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pon_ports" ADD CONSTRAINT "pon_ports_olt_id_olts_id_fk" FOREIGN KEY ("olt_id") REFERENCES "public"."olts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rk_ports" ADD CONSTRAINT "rk_ports_rk_id_rks_id_fk" FOREIGN KEY ("rk_id") REFERENCES "public"."rks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rks" ADD CONSTRAINT "rks_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rks" ADD CONSTRAINT "rks_pic_staff_id_staff_id_fk" FOREIGN KEY ("pic_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onu_devices" ADD CONSTRAINT "onu_devices_model_id_ont_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ont_models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onu_devices" ADD CONSTRAINT "onu_devices_qc_staff_id_staff_id_fk" FOREIGN KEY ("qc_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_closing_by_staff_id_staff_id_fk" FOREIGN KEY ("closing_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_closing_by_staff_id_staff_id_fk" FOREIGN KEY ("closing_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_converted_customer_id_customers_id_fk" FOREIGN KEY ("converted_customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_odp_port_id_odp_ports_id_fk" FOREIGN KEY ("odp_port_id") REFERENCES "public"."odp_ports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pon_port_id_pon_ports_id_fk" FOREIGN KEY ("pon_port_id") REFERENCES "public"."pon_ports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_onu_device_id_onu_devices_id_fk" FOREIGN KEY ("onu_device_id") REFERENCES "public"."onu_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignees" ADD CONSTRAINT "work_order_assignees_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_assignees" ADD CONSTRAINT "work_order_assignees_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_events" ADD CONSTRAINT "work_order_events_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order_events" ADD CONSTRAINT "work_order_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_rk_id_rks_id_fk" FOREIGN KEY ("rk_id") REFERENCES "public"."rks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_odp_id_odps_id_fk" FOREIGN KEY ("odp_id") REFERENCES "public"."odps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_validated_by_user_id_fk" FOREIGN KEY ("validated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_account_id_cash_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."cash_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_category_id_cash_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."cash_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_transactions" ADD CONSTRAINT "cash_transactions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_paid_transaction_id_cash_transactions_id_fk" FOREIGN KEY ("paid_transaction_id") REFERENCES "public"."cash_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "isolation_events" ADD CONSTRAINT "isolation_events_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "isolation_events" ADD CONSTRAINT "isolation_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cash_account_id_cash_accounts_id_fk" FOREIGN KEY ("cash_account_id") REFERENCES "public"."cash_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cashier_staff_id_staff_id_fk" FOREIGN KEY ("cashier_staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_purchase_request_id_purchase_requests_id_fk" FOREIGN KEY ("purchase_request_id") REFERENCES "public"."purchase_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_request_lines" ADD CONSTRAINT "purchase_request_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_outbox" ADD CONSTRAINT "message_outbox_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alarms" ADD CONSTRAINT "alarms_ticket_work_order_id_work_orders_id_fk" FOREIGN KEY ("ticket_work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alarms" ADD CONSTRAINT "alarms_ack_by_user_id_fk" FOREIGN KEY ("ack_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_user_id_index" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_user_id_index" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_index" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "attachments_owner_type_owner_id_index" ON "attachments" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_type_entity_id_index" ON "audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_logs_at_index" ON "audit_logs" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "odps_rk_port_unique" ON "odps" USING btree ("rk_port_id") WHERE "odps"."rk_port_id" is not null;--> statement-breakpoint
CREATE INDEX "odps_location_index" ON "odps" USING gist ("location");--> statement-breakpoint
CREATE INDEX "power_readings_node_type_node_id_measured_at_index" ON "power_readings" USING btree ("node_type","node_id","measured_at");--> statement-breakpoint
CREATE INDEX "rks_location_index" ON "rks" USING gist ("location");--> statement-breakpoint
CREATE INDEX "customers_location_index" ON "customers" USING gist ("location");--> statement-breakpoint
CREATE INDEX "customers_name_index" ON "customers" USING btree ("name");--> statement-breakpoint
CREATE INDEX "leads_status_index" ON "leads" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_odp_port_live" ON "subscriptions" USING btree ("odp_port_id") WHERE "subscriptions"."status" <> 'terminated' and "subscriptions"."odp_port_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_onu_slot_live" ON "subscriptions" USING btree ("pon_port_id","onu_index") WHERE "subscriptions"."status" <> 'terminated' and "subscriptions"."onu_index" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_pppoe_live" ON "subscriptions" USING btree ("pppoe_username") WHERE "subscriptions"."status" <> 'terminated';--> statement-breakpoint
CREATE INDEX "subscriptions_customer_id_index" ON "subscriptions" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "subscriptions_status_next_due_date_index" ON "subscriptions" USING btree ("status","next_due_date");--> statement-breakpoint
CREATE INDEX "work_order_events_work_order_id_at_index" ON "work_order_events" USING btree ("work_order_id","at");--> statement-breakpoint
CREATE INDEX "work_orders_type_status_index" ON "work_orders" USING btree ("type","status");--> statement-breakpoint
CREATE INDEX "work_orders_customer_id_index" ON "work_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "cash_transactions_account_id_tx_date_index" ON "cash_transactions" USING btree ("account_id","tx_date");--> statement-breakpoint
CREATE INDEX "cash_transactions_ref_type_ref_id_index" ON "cash_transactions" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "commissions_staff_id_status_index" ON "commissions" USING btree ("staff_id","status");--> statement-breakpoint
CREATE INDEX "isolation_events_subscription_id_executed_at_index" ON "isolation_events" USING btree ("subscription_id","executed_at");--> statement-breakpoint
CREATE INDEX "payments_customer_id_paid_at_index" ON "payments" USING btree ("customer_id","paid_at");--> statement-breakpoint
CREATE INDEX "payments_paid_at_index" ON "payments" USING btree ("paid_at");--> statement-breakpoint
CREATE INDEX "stock_movements_item_id_moved_at_index" ON "stock_movements" USING btree ("item_id","moved_at");--> statement-breakpoint
CREATE INDEX "message_outbox_status_scheduled_at_index" ON "message_outbox" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "message_outbox_ref_type_ref_id_index" ON "message_outbox" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "alarms_scope_type_scope_id_index" ON "alarms" USING btree ("scope_type","scope_id");--> statement-breakpoint
CREATE INDEX "alarms_cleared_at_severity_index" ON "alarms" USING btree ("cleared_at","severity");--> statement-breakpoint
CREATE INDEX "onu_optical_subscription_id_time_index" ON "onu_optical" USING btree ("subscription_id","time");--> statement-breakpoint
CREATE INDEX "onu_state_samples_subscription_id_time_index" ON "onu_state_samples" USING btree ("subscription_id","time");--> statement-breakpoint
CREATE INDEX "traffic_samples_subscription_id_time_index" ON "traffic_samples" USING btree ("subscription_id","time");