/**
 * Reset database E2E: hapus & buat ulang database "<nama>_e2e", migrasi, seed referensi, lalu fixture sintetis
 * (akun untuk setiap role, topologi OLT/PON/area/RK/ODP, pelanggan di berbagai status, stok, dsb.).
 *
 * Dijalankan sebagai proses terpisah (tsx) oleh global setup supaya kode API/DB tidak tercampur dengan
 * transpiler Playwright: `tsx src/reset-cli.ts`.
 */
import pg from "pg";
import { adminDatabaseUrl, applyServerEnv, assertE2eDatabase, type RunState } from "./env";

/** Hapus dan buat ulang database E2E. Menolak semua nama selain "*_e2e". */
export async function recreateDatabase(state: RunState): Promise<void> {
  const name = assertE2eDatabase(state.databaseUrl);
  const admin = new pg.Client({ connectionString: adminDatabaseUrl(state.databaseUrl) });
  await admin.connect();
  try {
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }
}

/** Reset penuh: database baru, migrasi, seed, fixture. Mengembalikan data fixture untuk spec. */
export async function resetAll(state: RunState): Promise<void> {
  await recreateDatabase(state);
  await flushE2eQueues();
  applyServerEnv(state);
  process.env.NODE_ENV = "test"; // tanpa log permintaan Hono yang berisik saat fixture dibuat
  // Modul API/DB dimuat SETELAH env terpasang (env.ts API membaca process.env saat dimuat)
  const { createDb, runMigrations, seedDatabase } = await import("@omvi/db");
  const { db, pool } = createDb({ url: state.databaseUrl, max: 1, applicationName: "omvi-e2e-reset" });
  try {
    await runMigrations(db);
    await seedDatabase(db);
  } finally {
    await pool.end();
  }
  const { buildFixtures } = await import("./fixtures");
  await buildFixtures(state);
}

/** Hapus kunci antrean BullMQ & status NOC milik E2E saja (prefix khusus) supaya job lama tidak terbawa. */
export async function flushE2eQueues(): Promise<number> {
  const { Redis } = await import("ioredis");
  const { QUEUE_PREFIX, NOC_PREFIX, loadRootEnv } = await import("./env");
  loadRootEnv();
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 3000 });
  redis.on("error", () => {});
  let removed = 0;
  try {
    await redis.connect();
    for (const prefix of [QUEUE_PREFIX, NOC_PREFIX]) {
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}:*`, "COUNT", 500);
        cursor = next;
        if (keys.length) removed += await redis.del(...keys);
      } while (cursor !== "0");
    }
  } finally {
    redis.disconnect();
  }
  return removed;
}
