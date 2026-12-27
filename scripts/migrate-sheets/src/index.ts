/**
 * Migrasi data dari export spreadsheet lama ke database OMVI ERP.
 *
 *   corepack pnpm migrate:sheets topology             # dry-run: periksa + simulasi, tidak menyimpan
 *   corepack pnpm migrate:sheets topology --apply     # simpan ke database
 *   corepack pnpm migrate:sheets customers            # pelanggan, layanan & ONU (butuh topologi)
 *   corepack pnpm migrate:sheets customers --apply
 *   corepack pnpm migrate:sheets leads                # lead dari form F. Pem Baru (setelah pelanggan, untuk menautkan)
 *   corepack pnpm migrate:sheets work-orders          # WO RK/ODP yang masih terbuka (butuh topologi)
 *   corepack pnpm migrate:sheets payments             # riwayat pembayaran LOG Payment (butuh pelanggan)
 *   corepack pnpm migrate:sheets cash                 # buku kas CASH & TRANSFER (setelah payments)
 *   corepack pnpm migrate:sheets stock                # model ONT, ONT, barang, saldo awal, barang keluar, RAB
 *   corepack pnpm migrate:sheets compare              # parallel run: bandingkan export terbaru dengan ERP (HANYA BACA)
 *
 * Urutan: topology -> customers -> leads -> work-orders -> payments -> cash -> stock (lihat docs/migrasi.md).
 * Semua perintah dry-run kecuali --apply.
 *
 * Opsi:
 *   --dir <folder>    folder berisi export .xlsx (default: data/sheets)
 *   --update          timpa data yang sudah ada di database dengan nilai dari sheet
 *   --olt "<nama>"    (topology) OLT tujuan (default: satu-satunya OLT, atau dibuat "OLT Utama")
 *   --from/--to <YYYY-MM-DD>  (compare) periode pembayaran & kas (default: 7 hari terakhir sampai hari ini)
 *   --today <YYYY-MM-DD>      (compare) tanggal acuan status pelanggan (default: hari ini WIB)
 *   --strict                  (compare) kode keluar 2 bila ada selisih (untuk skrip/CI)
 *
 * Environment:
 *   LEGACY_PPPOE_PASSWORD   (customers) password PPPoE lama untuk semua layanan (disimpan terenkripsi
 *                           dengan OMVI_ENCRYPTION_KEY). Kosong = password tidak diisi.
 *   OMVI_ENCRYPTION_KEY     (stock) kunci enkripsi kredensial superadmin ONT. Kosong = kredensial tidak disimpan.
 *
 * Export .xlsx berisi data pribadi: simpan hanya di data/ (di-ignore git).
 *
 * Berkas ini hanya menyambungkan CLI ke proses sungguhan (environment, konsol, disk, database). Logikanya ada di
 * cli.ts dan pustaka @omvi/sheet-import.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "@omvi/db";
import { loadWorkbooks } from "@omvi/sheet-import/node";
import { runCli } from "./cli";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ROOT_ENV = join(REPO_ROOT, ".env");
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

runCli(process.argv.slice(2), {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  env: process.env,
  cwd: process.env.INIT_CWD ?? process.cwd(),
  repoRoot: REPO_ROOT,
  reportsDir: join(REPO_ROOT, "data", "reports"),
  now: () => new Date(),
  dirExists: existsSync,
  loadWorkbooks,
  createDb: (applicationName) => {
    const { db, pool } = createDb({ max: 1, applicationName });
    return { db, end: () => pool.end() };
  },
  writeReport: async (path, content) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  },
}).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
