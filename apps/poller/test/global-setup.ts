/** Siapkan database uji poller: buat bila belum ada, migrasi, kosongkan, lalu seed. */
import { createDb, runMigrations, seedDatabase, sql } from "@omvi/db";
import { waitOutWibMidnight } from "../../../tools/clock-guard.mjs";
import { baseDatabaseUrl, pollerTestDatabaseUrl } from "./test-db";

export default async function setup() {
  // Jangan mulai tes mendekati tengah malam WIB: tanggal acuan berkas tes bisa berbeda dari tanggal server
  await waitOutWibMidnight();
  const testUrl = pollerTestDatabaseUrl();
  const testName = new URL(testUrl).pathname.slice(1);
  // Pengaman: tabel hanya boleh dikosongkan di database uji.
  if (!/^[a-zA-Z0-9_]+_poller_test$/.test(testName)) throw new Error(`Nama database uji tidak aman: ${testName}`);

  const admin = createDb({ url: baseDatabaseUrl(), max: 1, applicationName: "omvi-poller-test-setup" });
  try {
    const { rowCount } = await admin.pool.query("select 1 from pg_database where datname = $1", [testName]);
    if (!rowCount) await admin.pool.query(`create database "${testName}"`);
  } finally {
    await admin.pool.end();
  }

  const { db, pool } = createDb({ url: testUrl, max: 1, applicationName: "omvi-poller-test-setup" });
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
    await seedDatabase(db);
  } finally {
    await pool.end();
  }
}
