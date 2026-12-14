-- Keputusan owner 14 Des 2026: pengaturan lama dipindah ke bentuk baru (idempoten, hanya baris yang sudah ada).

-- Isolir: flag autoIsolate -> mode "manual" | "auto" (bawaan manual) + toleransi hari.
UPDATE "settings"
SET "value" = (
  ("value" - 'autoIsolate')
  || jsonb_build_object('mode', CASE WHEN ("value"->>'autoIsolate')::boolean THEN 'auto' ELSE 'manual' END)
  || CASE WHEN "value" ? 'graceDays' THEN '{}'::jsonb ELSE jsonb_build_object('graceDays', 0) END
)
WHERE "key" = 'isolation' AND "value" ? 'autoIsolate';
--> statement-breakpoint
UPDATE "settings"
SET "value" = "value" || jsonb_build_object('mode', 'manual')
WHERE "key" = 'isolation' AND NOT ("value" ? 'mode');
--> statement-breakpoint
UPDATE "settings"
SET "value" = "value" || jsonb_build_object('graceDays', 0)
WHERE "key" = 'isolation' AND NOT ("value" ? 'graceDays');
--> statement-breakpoint

-- Provisioning: awalan SSID per pelanggan -> template SSID "OMVI-{{nomor_admin}}".
UPDATE "settings"
SET "value" = ("value" - 'ssidPrefix') || jsonb_build_object('ssidTemplate', 'OMVI-{{nomor_admin}}')
WHERE "key" = 'provisioning' AND "value" ? 'ssidPrefix';
--> statement-breakpoint
UPDATE "settings"
SET "value" = "value" || jsonb_build_object('ssidTemplate', 'OMVI-{{nomor_admin}}')
WHERE "key" = 'provisioning' AND NOT ("value" ? 'ssidTemplate');
--> statement-breakpoint

-- Perusahaan: nomor WhatsApp admin (kosong sampai diisi di Pengaturan).
UPDATE "settings"
SET "value" = "value" || jsonb_build_object('adminWhatsapp', '')
WHERE "key" = 'company' AND NOT ("value" ? 'adminWhatsapp');
