/**
 * Bangkitkan data sintetis uji beban.
 *
 *   corepack pnpm --filter @omvi/load-test generate --database-url postgres://omvi:...@localhost:5442/contoh_load --customers 2000
 *
 * Opsi:
 *   --customers <n>          jumlah pelanggan (bawaan 2000; 10000 untuk skala besar)
 *   --database-url <url>     bawaan: DATABASE_URL dari .env, dengan nama database diganti "<nama>_load" bila belum berakhiran _load
 *   --seed <teks>            benih deterministik (bawaan omvi-load)
 *   --anchor <ISO>           jangkar waktu (bawaan: jam sekarang); benih + jangkar sama = data sama persis
 *   --sample-interval <mnt>  jarak sampel time-series (bawaan 15; poller asli 1 menit status, 5 menit redaman/traffic)
 *   --sample-days <n>        hari sampel (bawaan 7)
 *   --reset                  hapus data sintetis lama dulu
 *   --refresh-samples        hanya tambah sampel segar 15 menit terakhir (jalankan sebelum mengukur NOC; tidak membangkitkan ulang)
 *   --allow-db <nama>        izinkan database yang tidak berakhiran _load (bukan "omvi"/"omvi_test"; selalu ditolak)
 *   --allow-remote           izinkan server non-lokal
 *
 * Database dibuat, dimigrasi, dan di-seed otomatis bila belum ada. Menolak database "omvi" dan "omvi_test".
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertLoadDatabase, parseDatabaseUrl } from "@omvi/core";
import { createDb, runMigrations, seedDatabase } from "@omvi/db";
import { withDatabase } from "./db-url";
import { intFlag, parseFlags, strFlag } from "./args";
import { generate, refreshFreshSamples } from "./generate";
import { makePlan } from "./plan";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

async function main() {
  const { flags } = parseFlags(process.argv.slice(2));
  const baseUrl = strFlag(flags, "database-url") ?? process.env.DATABASE_URL;
  if (!baseUrl) throw new Error("DATABASE_URL belum diisi (atau gunakan --database-url)");
  const parsedBase = parseDatabaseUrl(baseUrl);
  // Tanpa --database-url eksplisit, jangan pernah memakai database kerja apa adanya: turunkan "<nama>_load"
  const explicit = strFlag(flags, "database-url") !== undefined;
  const url = explicit || parsedBase.name.endsWith("_load") ? baseUrl : withDatabase(baseUrl, `${parsedBase.name}_load`);
  const guard = { allowDb: strFlag(flags, "allow-db"), allowRemote: flags.has("allow-remote") };
  const database = assertLoadDatabase(url, guard);

  const plan = makePlan({
    customers: intFlag(flags, "customers"),
    sampleIntervalMin: intFlag(flags, "sample-interval"),
    sampleDays: intFlag(flags, "sample-days"),
    seed: strFlag(flags, "seed"),
    anchor: strFlag(flags, "anchor"),
  });
  const log = (line: string) => console.log(`[load-test] ${line}`);

  // Buat database bila belum ada (lewat database pemeliharaan "postgres" di server yang sama)
  const admin = createDb({ url: withDatabase(url, "postgres"), max: 1, applicationName: "omvi-load-admin" });
  try {
    const { rowCount } = await admin.pool.query("select 1 from pg_database where datname = $1", [database]);
    if (!rowCount) {
      await admin.pool.query(`create database "${database}"`);
      log(`database ${database} dibuat`);
    }
  } finally {
    await admin.pool.end();
  }

  const { db, pool } = createDb({ url, max: 2, applicationName: "omvi-load-generate" });
  try {
    if (flags.has("refresh-samples")) {
      const n = await refreshFreshSamples(pool, url, plan, { guard });
      console.log(`Sampel segar ditambahkan (status ONU 16 menit terakhir: ${n.toLocaleString("id-ID")} baris)`);
      return;
    }
    await runMigrations(db);
    await seedDatabase(db);
    const result = await generate(pool, url, plan, { reset: flags.has("reset"), guard, log });
    console.log(`\nSelesai dalam ${result.seconds.toFixed(1)} detik di database ${result.database}:`);
    for (const [table, n] of Object.entries(result.rows)) console.log(`  ${table.padEnd(22)} ${n.toLocaleString("id-ID")}`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
