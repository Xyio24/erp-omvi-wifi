ALTER TABLE "network_devices" ADD COLUMN "tls_fingerprint" text;--> statement-breakpoint
ALTER TABLE "network_devices" ADD COLUMN "live_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "network_devices" ADD COLUMN "notes" text;