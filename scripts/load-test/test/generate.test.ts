/**
 * Pengaman & hasil generator data uji beban. Penolakan database dinilai TANPA menyentuh koneksi; sisanya berjalan di
 * database sementara berakhiran _load yang dibuat & dihapus tes ini sendiri (database kerja & database uji tidak disentuh).
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDb, runMigrations, seedDatabase } from "@omvi/db";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDatabase } from "../src/db-url";
import { generate, GENERATED_TABLES } from "../src/generate";
import { makePlan } from "../src/plan";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL belum diisi di .env");

const dbName = `omvi_gentest_${Date.now().toString(36)}_load`;
const url = withDatabase(baseUrl, dbName);
const plan = makePlan({ customers: 30, sampleIntervalMin: 720, sampleDays: 2, seed: "uji-gen", anchor: "2026-12-15T03:00:00Z", paymentMonths: 3 });

/** Pool palsu: gagal keras bila ada yang mencoba terhubung (penolakan harus terjadi sebelum itu). */
const noConnectPool = { connect: () => Promise.reject(new Error("TIDAK BOLEH TERHUBUNG")) } as unknown as Pool;

describe("pengaman generator", () => {
  it.each(["omvi", "omvi_test"])("menolak database %s sebelum membuka koneksi", async (name) => {
    await expect(generate(noConnectPool, withDatabase(baseUrl, name), plan)).rejects.toThrow(/dilindungi/);
    await expect(generate(noConnectPool, withDatabase(baseUrl, name), plan, { guard: { allowDb: name }, reset: true })).rejects.toThrow(/dilindungi/);
  });

  it("menolak database tanpa akhiran _load dan database uji tes otomatis", async () => {
    await expect(generate(noConnectPool, withDatabase(baseUrl, "omvi_w5_ops"), plan)).rejects.toThrow(/tidak berakhiran _load/);
    await expect(generate(noConnectPool, withDatabase(baseUrl, "omvi_w5_ops_test"), plan, { guard: { allowDb: "omvi_w5_ops_test" } })).rejects.toThrow(/database uji/);
  });

  it("menolak server non-lokal", async () => {
    await expect(generate(noConnectPool, "postgres://u:p@db.example.com:5432/x_load", plan)).rejects.toThrow(/bukan lokal/);
  });
});

describe("generator pada database sementara", () => {
  let admin: ReturnType<typeof createDb>;
  let target: ReturnType<typeof createDb>;

  async function snapshot() {
    const { rows } = await target.pool.query<{ k: string; v: string }>(`
      select 'customers' k, md5(coalesce(string_agg(c::text, '|' order by c.code), '')) v from customers c
      union all select 'subscriptions', md5(coalesce(string_agg(s::text, '|' order by s.pppoe_username), '')) from subscriptions s
      union all select 'payments', md5(coalesce(string_agg(p::text, '|' order by p.code), '')) from payments p
      union all select 'tickets', md5(coalesce(string_agg(t::text, '|' order by t.code), '')) from tickets t
      union all select 'samples', md5(coalesce(string_agg(o::text, '|' order by o.time, o.subscription_id), '')) from onu_optical o`);
    return Object.fromEntries(rows.map((r) => [r.k, r.v]));
  }

  beforeAll(async () => {
    admin = createDb({ url: withDatabase(baseUrl, "postgres"), max: 1, applicationName: "omvi-gentest-admin" });
    await admin.pool.query(`create database "${dbName}"`);
    target = createDb({ url, max: 2, applicationName: "omvi-gentest" });
    await runMigrations(target.db);
    await seedDatabase(target.db);
  }, 120_000);

  afterAll(async () => {
    await target?.pool.end();
    await admin?.pool.query(`drop database if exists "${dbName}" with (force)`);
    await admin?.pool.end();
  });

  it("membangkitkan jumlah baris sesuai rencana dan menjaga relasi (tanpa baris yatim)", async () => {
    const result = await generate(target.pool, url, plan);
    expect(result.database).toBe(dbName);
    expect(result.rows.customers).toBe(30);
    expect(result.rows.subscriptions).toBe(30);
    expect(result.rows.areas).toBe(plan.areas);
    expect(result.rows.work_orders).toBe(plan.psbWorkOrders + plan.faultWorkOrders);
    expect(result.rows.tickets).toBe(plan.tickets);
    expect(result.rows.alarms).toBe(plan.openAlarms + plan.clearedAlarms);
    expect(result.rows.payments).toBeGreaterThan(0);
    expect(result.rows.onu_state_samples).toBeGreaterThan(result.rows.onu_optical ?? 0);
    for (const t of GENERATED_TABLES) expect(result.rows[t], t).toBeGreaterThan(0);

    // Semua data fiktif: kode berawalan LT, telepon 0812-0000-xxxx, IP dari 192.0.2.0/24, koordinat sekitar Monas
    const { rows } = await target.pool.query<{ bad: string }>(`
      select (select count(*) from customers where code not like 'LT%' or phone not like '0812-0000-%' or name not like 'Pelanggan Contoh %')::text ||
        '/' || (select count(*) from traffic_samples where ip_address not like '192.0.2.%')::text ||
        '/' || (select count(*) from customers where not (ST_Y(location) between -6.30 and -6.10 and ST_X(location) between 106.70 and 106.95))::text ||
        '/' || (select count(*) from subscriptions s left join customers c on c.id = s.customer_id where c.id is null)::text ||
        '/' || (select count(*) from onu_devices where gpon_sn not like 'ZTEG%')::text as bad`);
    expect(rows[0]!.bad).toBe("0/0/0/0/0");
    // Satu alarm terbuka per (lingkup, tipe): indeks unik parsial tidak dilanggar & jumlah terbuka sesuai
    const open = await target.pool.query("select count(*)::int as n from alarms where cleared_at is null");
    expect(open.rows[0].n).toBe(plan.openAlarms);
    // Agregat traffic per jam terisi
    const hourly = await target.pool.query("select count(*)::int as n from traffic_hourly");
    expect(hourly.rows[0].n).toBeGreaterThan(0);
  });

  it("deterministik: benih & jangkar sama (reset lalu bangkitkan ulang) = isi sama persis", async () => {
    const first = await snapshot();
    await generate(target.pool, url, plan, { reset: true });
    expect(await snapshot()).toEqual(first);
    // Benih lain = isi lain
    await generate(target.pool, url, makePlan({ ...plan, customers: 30, seed: "benih-lain", anchor: plan.anchor, sampleIntervalMin: 720, sampleDays: 2, paymentMonths: 3 }), { reset: true });
    expect(await snapshot()).not.toEqual(first);
  });

  it("menolak berjalan dua kali tanpa --reset", async () => {
    await expect(generate(target.pool, url, plan)).rejects.toThrow(/--reset/);
  });

  it("menolak database yang berisi pelanggan bukan buatan generator, juga dengan --reset", async () => {
    await target.pool.query("insert into customers (code, name) values ('REAL-1', 'Bukan Sintetis')");
    await expect(generate(target.pool, url, plan, { reset: true })).rejects.toThrow(/bukan buatan generator/);
    const n = await target.pool.query("select count(*)::int as n from customers");
    expect(n.rows[0].n).toBe(31);
    await target.pool.query("delete from customers where code = 'REAL-1'");
  });

  it("reset tidak menghapus pegawai asli (mis. akun owner uji) dan menghapus teknisi sintetis", async () => {
    await target.pool.query("insert into staff (name) values ('Pegawai Asli Uji')");
    await generate(target.pool, url, plan, { reset: true });
    const { rows } = await target.pool.query("select name from staff order by name");
    const names = rows.map((r: { name: string }) => r.name);
    expect(names).toContain("Pegawai Asli Uji");
    expect(names.filter((n: string) => n.startsWith("Teknisi Contoh "))).toHaveLength(plan.technicians);
  });
});
