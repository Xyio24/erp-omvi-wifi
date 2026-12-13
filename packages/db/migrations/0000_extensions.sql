-- Ekstensi yang dibutuhkan skema (harus ada sebelum tabel bertipe geometry dibuat).
CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS timescaledb;
--> statement-breakpoint
-- Pencarian nama/alamat pelanggan yang toleran salah ketik & tanpa aksen
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;
