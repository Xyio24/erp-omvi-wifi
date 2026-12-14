import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));

/** URL database development dari .env (dipakai untuk membuat database uji). */
export function baseDatabaseUrl(): string {
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const url = process.env.OMVI_BASE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL belum diisi di .env");
  return url;
}

/**
 * Database terpisah untuk tes migrasi: <nama>_migrate_test. Berbeda dengan <nama>_test milik tes API supaya
 * keduanya bisa jalan bersamaan (pnpm -r test) tanpa saling mengosongkan, dan data asli tidak tersentuh.
 */
export function testDatabaseUrl(): string {
  const u = new URL(baseDatabaseUrl());
  const name = (u.pathname.replace(/^\//, "") || "omvi").replace(/_(migrate_)?test$/, "");
  u.pathname = `/${name}_migrate_test`;
  return u.toString();
}
