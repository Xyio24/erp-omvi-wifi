import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./index";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));

export function runMigrations(db: Db): Promise<void> {
  return migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
