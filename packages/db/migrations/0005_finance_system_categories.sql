-- Kategori kas sistem (lihat SYSTEM_CASH_CATEGORIES di @omvi/core) untuk database yang sudah
-- di-seed sebelum modul Keuangan: ganti nama kategori bawaan lama, lalu tandai/isi kategori sistem.
-- Database baru mendapat kategori yang sama dari seed (idempoten).
UPDATE "cash_categories" SET "name" = 'Fee PSB Teknisi'
WHERE "name" = 'Fee Teknisi PSB' AND NOT EXISTS (SELECT 1 FROM "cash_categories" WHERE "name" = 'Fee PSB Teknisi');
--> statement-breakpoint
UPDATE "cash_categories" SET "name" = 'Pembelian Barang'
WHERE "name" = 'Pembelian Material' AND NOT EXISTS (SELECT 1 FROM "cash_categories" WHERE "name" = 'Pembelian Barang');
--> statement-breakpoint
INSERT INTO "cash_categories" ("name", "direction", "system", "system_key", "exclude_from_pnl") VALUES
  ('Pembayaran Pelanggan', 'in', true, 'customer_payment', false),
  ('Fee PSB Teknisi', 'out', true, 'psb_fee', false),
  ('Fee AE/Sales', 'out', true, 'ae_fee', false),
  ('Cashback Pelanggan', 'out', true, 'cashback', false),
  ('Kasbon', 'out', true, 'advance', true),
  ('Pengembalian Kasbon', 'in', true, 'advance_repayment', true),
  ('Pembelian Barang', 'out', true, 'purchase', false),
  ('Transfer Antar Akun', 'both', true, 'transfer', true),
  ('Operasional', 'out', true, 'operational', false)
ON CONFLICT ("name") DO UPDATE SET
  "direction" = EXCLUDED."direction",
  "system" = true,
  "system_key" = EXCLUDED."system_key",
  "exclude_from_pnl" = EXCLUDED."exclude_from_pnl",
  "active" = true;
