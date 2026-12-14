/**
 * Rotasi OMVI_ENCRYPTION_KEY: enkripsi ulang semua kredensial (*_enc) dengan kunci baru.
 * Langkah lengkap (hentikan api/worker, backup, ganti env): docs/deploy.md bagian "Rotasi kunci".
 *
 *   OMVI_ENCRYPTION_KEY_NEW=<kunci baru> node dist/rotate-encryption-key.mjs           # simulasi
 *   OMVI_ENCRYPTION_KEY_NEW=<kunci baru> node dist/rotate-encryption-key.mjs --apply   # terapkan
 *
 * Kunci lama = OMVI_ENCRYPTION_KEY yang sedang dipakai. Kunci baru sengaja lewat environment,
 * bukan argumen, supaya tidak tercatat di riwayat shell / daftar proses.
 */
import { parseArgs } from "node:util";
import { db, pool } from "../db";
import { env } from "../env";
import { KeyRotationError, rotateEncryptionKey } from "../lib/key-rotation";

const { values } = parseArgs({ options: { apply: { type: "boolean", default: false } } });
const newKey = process.env.OMVI_ENCRYPTION_KEY_NEW?.trim() ?? "";

if (Buffer.from(newKey, "base64").length !== 32) {
  console.error("OMVI_ENCRYPTION_KEY_NEW wajib diisi: 32 byte base64 (openssl rand -base64 32)");
  await pool.end();
  process.exit(1);
}

try {
  const report = await rotateEncryptionKey(db, { oldKey: env.OMVI_ENCRYPTION_KEY, newKey }, { apply: values.apply });
  for (const c of report.columns) {
    console.log(`  ${c.table}.${c.column}: ${c.rotated} dienkripsi ulang, ${c.alreadyNew} sudah memakai kunci baru`);
  }
  console.log(`Total: ${report.rotated} nilai dari ${report.columns.length} kolom.`);
  if (report.applied) {
    console.log("Rotasi DITERAPKAN. Sekarang ganti OMVI_ENCRYPTION_KEY di .env.production dengan kunci baru,");
    console.log("lalu jalankan ulang api/worker. Simpan kunci LAMA untuk membuka backup sebelum hari ini.");
  } else {
    console.log("Simulasi saja, tidak ada yang diubah. Jalankan dengan --apply untuk menerapkan.");
  }
} catch (e) {
  console.error(e instanceof KeyRotationError ? e.message : `Rotasi gagal: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
