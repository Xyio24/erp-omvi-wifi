import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./index";

/**
 * Folder migrasi SQL. Dari source: packages/db/migrations. Saat dibundel (tools/bundle.mjs),
 * import.meta.url menunjuk ke file bundle, jadi folder migrasi disalin ke sampingnya (dist/migrations).
 */
function resolveMigrationsFolder(): string {
  const candidates = ["./migrations", "../migrations"].map((p) => fileURLToPath(new URL(p, import.meta.url)));
  return candidates.find((dir) => existsSync(join(dir, "meta", "_journal.json"))) ?? candidates[1]!;
}

export const MIGRATIONS_FOLDER = resolveMigrationsFolder();

export function runMigrations(db: Db): Promise<void> {
  return migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
