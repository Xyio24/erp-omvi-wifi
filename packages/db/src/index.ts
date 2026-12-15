import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

export interface CreateDbOptions {
  url?: string;
  /** Ukuran pool koneksi. API ~10, worker/poller lebih kecil. */
  max?: number;
  applicationName?: string;
}

export function createDb(options: CreateDbOptions = {}) {
  // Tanpa URL bawaan: kredensial DB wajib datang dari environment (.env), bukan dari kode.
  const connectionString = options.url ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL belum diatur. Salin .env.example ke .env lalu isi kredensial database.");
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? "omvi",
  });
  const db = drizzle({ client: pool, schema, casing: "snake_case" });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>["db"];
/** Db atau transaksi (keduanya punya API query yang sama). */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export { schema };
export * from "./schema";
export { seedDatabase } from "./seed-data";
export { purgeInboxBefore } from "./inbox-retention";
export {
  insertTicketEvent,
  insertTicketWithEvents,
  nextCounterValue,
  nextTicketCode,
  writeTicketStatusChange,
  type ApplyStatusInput,
  type InsertTicketInput,
  type TicketActor,
  type TicketEventRecord,
  type TicketRowShared,
} from "./tickets";
export { MIGRATIONS_FOLDER, runMigrations } from "./migrator";
export { restoreSettings, snapshotSettings, type SettingsSnapshot } from "./test-support";
export { createSecretBox, isSet, type SecretBox } from "./secrets";

// Operator query di-re-export supaya seluruh workspace memakai SATU instance drizzle-orm
// (pnpm bisa membuat varian berbeda bila peer dependency-nya berbeda, mis. kysely dari better-auth).
export {
  and,
  asc,
  between,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  not,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
