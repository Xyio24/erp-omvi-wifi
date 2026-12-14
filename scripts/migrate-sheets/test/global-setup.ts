/**
 * Siapkan database uji migrasi: buat bila belum ada, migrasi, lalu kosongkan. Tes mengisi data referensi
 * (paket, model ONT, akun kas) sendiri di transaksi yang di-rollback, seperti database CI yang hanya dimigrasi.
 */
import { createDb, runMigrations, sql } from "@omvi/db";
import { baseDatabaseUrl, testDatabaseUrl } from "./test-db";

export default async function setup() {
  const testUrl = testDatabaseUrl();
  const testName = new URL(testUrl).pathname.slice(1);

  const admin = createDb({ url: baseDatabaseUrl(), max: 1, applicationName: "omvi-migrate-test-setup" });
  try {
    const { rowCount } = await admin.pool.query("select 1 from pg_database where datname = $1", [testName]);
    if (!rowCount) await admin.pool.query(`create database "${testName}"`);
  } finally {
    await admin.pool.end();
  }

  const { db, pool } = createDb({ url: testUrl, max: 1, applicationName: "omvi-migrate-test-setup" });
  try {
    await runMigrations(db);
    await db.execute(sql`
      do $$
      declare r record;
      begin
        for r in select tablename from pg_tables where schemaname = 'public' and tablename <> 'spatial_ref_sys' loop
          execute 'truncate table ' || quote_ident(r.tablename) || ' restart identity cascade';
        end loop;
      end $$;`);
  } finally {
    await pool.end();
  }
}
