-- Kategori kas sistem untuk payment gateway (lihat SYSTEM_CASH_CATEGORIES di @omvi/core) pada database yang
-- sudah di-seed sebelumnya. Database baru mendapat kategori yang sama dari seed (idempoten).
INSERT INTO "cash_categories" ("name", "direction", "system", "system_key", "exclude_from_pnl") VALUES
  ('Biaya Payment Gateway', 'out', true, 'gateway_fee', false),
  ('Biaya Admin Pembayaran Online', 'in', true, 'gateway_admin_fee', false)
ON CONFLICT ("name") DO UPDATE SET
  "direction" = EXCLUDED."direction",
  "system" = true,
  "system_key" = EXCLUDED."system_key",
  "exclude_from_pnl" = EXCLUDED."exclude_from_pnl",
  "active" = true;
