import { createHash } from "node:crypto";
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

/** Database terpisah untuk tes API: <nama>_test. */
export function testDatabaseUrl(): string {
  const u = new URL(baseDatabaseUrl());
  const name = u.pathname.replace(/^\//, "") || "omvi";
  u.pathname = `/${name.endsWith("_test") ? name : `${name}_test`}`;
  return u.toString();
}

/**
 * Prefix kunci Valkey khusus tes. Valkey dipakai bersama semua proses di mesin yang sama (tes dari worktree lain, dev
 * server), jadi prefix tetap membuat dua proses tes saling membaca/menghapus kunci dan saluran pub/sub. Prefix diturunkan
 * dari nama database uji (satu per worktree/pengguna), jadi stabil untuk satu database dan terpisah antar database.
 */
export function testKeyPrefix(kind: string): string {
  const name = new URL(testDatabaseUrl()).pathname.slice(1);
  return `${kind}_${createHash("sha1").update(name).digest("hex").slice(0, 8)}`;
}
