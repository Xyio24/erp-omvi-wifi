/**
 * Database sekali pakai untuk tes golden CLI: <nama>_cli_golden, dibuat baru (migrasi + data referensi) dan
 * dihapus setelah tes, jadi tidak pernah menyentuh database development maupun database tes lain.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb, runMigrations, seedDatabase } from "@omvi/db";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));

function baseUrl(): string | null {
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  return process.env.OMVI_BASE_DATABASE_URL ?? process.env.DATABASE_URL ?? null;
}

export interface GoldenDb {
  url: string;
  name: string;
  drop(): Promise<void>;
}

/** Buat database golden baru; null bila server database tidak bisa dihubungi (tes dilewati). */
export async function createGoldenDb(): Promise<GoldenDb | null> {
  const base = baseUrl();
  if (!base) return null;
  const u = new URL(base);
  const stem = (u.pathname.replace(/^\//, "") || "omvi").replace(/_(migrate_|cli_golden_)?test$/, "").replace(/_cli_golden$/, "");
  const name = `${stem}_cli_golden`;
  const admin = new URL(base);
  admin.pathname = "/postgres";
  const target = new URL(base);
  target.pathname = `/${name}`;

  const adminDb = createDb({ url: admin.toString(), max: 1, applicationName: "omvi-cli-golden-setup" });
  try {
    await adminDb.pool.query(`drop database if exists "${name}" with (force)`);
    await adminDb.pool.query(`create database "${name}"`);
  } catch {
    await adminDb.pool.end().catch(() => undefined);
    return null;
  }
  await adminDb.pool.end();

  const { db, pool } = createDb({ url: target.toString(), max: 1, applicationName: "omvi-cli-golden-setup" });
  try {
    await runMigrations(db);
    await seedDatabase(db);
  } finally {
    await pool.end();
  }

  return {
    url: target.toString(),
    name,
    async drop() {
      const a = createDb({ url: admin.toString(), max: 1, applicationName: "omvi-cli-golden-teardown" });
      try {
        await a.pool.query(`drop database if exists "${name}" with (force)`);
      } finally {
        await a.pool.end();
      }
    },
  };
}
