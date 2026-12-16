/**
 * Ukur penulisan hasil poll ke TimescaleDB pada skala uji beban: satu siklus status ONU, redaman dan traffic untuk
 * seluruh layanan (batch 1.000 baris seperti poller sungguhan). Hanya jalan di database berakhiran `_load`.
 *
 *   DATABASE_URL=postgres://.../omvi_x_load corepack pnpm --filter @omvi/poller bench:write [--rounds 3]
 */
import { assertLoadDatabase } from "@omvi/core";
import { createDb, sql } from "@omvi/db";
import { performance } from "node:perf_hooks";
import { insertOpticalRows, insertStateRows, insertTrafficRows, loadTrafficSubscriptions } from "../src/repo";

const url = process.env.DATABASE_URL ?? "";
assertLoadDatabase(url);
const args = process.argv.slice(2);
const i = args.indexOf("--rounds");
const rounds = i >= 0 ? Number(args[i + 1]) : 3;

const { db, pool } = createDb({ url, max: 4, applicationName: "omvi-bench-poller" });
const ms = (t0: number) => Math.round(performance.now() - t0);

try {
  const subs = await loadTrafficSubscriptions(db);
  console.log(`Layanan aktif: ${subs.length}`);
  const state: number[] = [];
  const optical: number[] = [];
  const traffic: number[] = [];
  // Waktu 2 jam ke depan (di chunk yang sama dengan data sintetis, tidak membuat chunk baru); dibersihkan di akhir
  const base = Date.now() + 2 * 3_600_000;
  for (let r = 0; r < rounds; r++) {
    const time = new Date(base + r * 60_000);
    let t0 = performance.now();
    await insertStateRows(
      db,
      subs.map((s) => ({ time, subscriptionId: s.id, state: "working" as const })),
    );
    state.push(ms(t0));
    t0 = performance.now();
    await insertOpticalRows(
      db,
      subs.map((s) => ({ time, subscriptionId: s.id, onuRxDbm: -22.5, onuTxDbm: 2.1, oltRxDbm: -23.4 })),
    );
    optical.push(ms(t0));
    t0 = performance.now();
    await insertTrafficRows(
      db,
      subs.map((s) => ({ time, subscriptionId: s.id, rxBps: 1_000_000, txBps: 250_000, online: true, ipAddress: "192.0.2.10" })),
    );
    traffic.push(ms(t0));
  }
  const fmt = (xs: number[]) => `${xs.join(", ")} ms`;
  console.log(`Tulis status ONU (${subs.length} baris/siklus, interval 60 dtk): ${fmt(state)}`);
  console.log(`Tulis redaman (${subs.length} baris/siklus, interval 300 dtk): ${fmt(optical)}`);
  console.log(`Tulis traffic (${subs.length} baris/siklus, interval 300 dtk): ${fmt(traffic)}`);
  const cutoff = new Date(base - 60_000);
  for (const t of ["onu_state_samples", "onu_optical", "traffic_samples"]) await db.execute(sql.raw(`delete from ${t} where time > '${cutoff.toISOString()}'`));
  console.log("Sampel uji dibersihkan");
} finally {
  await pool.end();
}
