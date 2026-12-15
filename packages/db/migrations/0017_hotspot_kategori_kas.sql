-- Kategori kas sistem "Voucher hotspot" (lihat SYSTEM_CASH_CATEGORIES di @omvi/core) untuk database yang sudah
-- di-seed sebelum modul voucher hotspot. Database baru mendapat kategori yang sama dari seed (idempoten).
INSERT INTO "cash_categories" ("name", "direction", "system", "system_key", "exclude_from_pnl") VALUES
  ('Voucher hotspot', 'in', true, 'hotspot_voucher', false)
ON CONFLICT ("name") DO UPDATE SET
  "direction" = EXCLUDED."direction",
  "system" = true,
  "system_key" = EXCLUDED."system_key",
  "exclude_from_pnl" = EXCLUDED."exclude_from_pnl",
  "active" = true;
