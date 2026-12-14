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
 * Database terpisah untuk tes poller: <nama>_poller_test. Terpisah dari database uji API & worker
 * karena `pnpm -r test` bisa menjalankan semuanya bersamaan dan masing-masing mengosongkan tabel.
 */
export function pollerTestDatabaseUrl(): string {
  const u = new URL(baseDatabaseUrl());
  const name = (u.pathname.replace(/^\//, "") || "omvi").replace(/_poller_test$|_worker_test$|_test$/, "");
  u.pathname = `/${name}_poller_test`;
  return u.toString();
}
