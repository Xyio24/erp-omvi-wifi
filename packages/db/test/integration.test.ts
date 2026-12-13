/**
 * Uji integrasi skema terhadap PostgreSQL asli (PostGIS + Timescale).
 * Setiap tes berjalan di dalam transaksi yang di-rollback -> database tidak berubah.
 * Dilewati otomatis bila database tidak bisa dihubungi.
 */
import "../src/load-env";
import { legacyOdpPortStrategy } from "@omvi/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type DbOrTx } from "../src/index";
import * as s from "../src/schema";

const { db, pool } = createDb({ max: 2, applicationName: "omvi-test" });
const reachable = await pool.query("select 1").then(
  () => true,
  () => false,
);

afterAll(() => pool.end());

class Rollback extends Error {}

/** Jalankan fn di transaksi lalu batalkan. */
async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  await expect(
    db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

/** Kode error PostgreSQL (drizzle membungkus error pg di `cause`). */
async function pgErrorCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.code ?? err.cause?.code;
  }
}

/** OLT -> PON 9.9.9 -> area TST -> RK 1 -> port RK 3 -> ODP -> port ODP 7. */
async function buildTopology(tx: DbOrTx) {
  const [olt] = await tx
    .insert(s.olts)
    .values({ name: "TEST OLT", location: { lat: -6.175, lng: 106.827 } })
    .returning();
  const [pon] = await tx.insert(s.ponPorts).values({ oltId: olt!.id, shelf: 9, slot: 9, port: 9, code: "9.9.9" }).returning();
  const [area] = await tx.insert(s.areas).values({ name: "Area Uji", shortCode: "TST", ponPortId: pon!.id }).returning();
  const [rk] = await tx.insert(s.rks).values({ areaId: area!.id, rkNo: 1, code: "TST 9.9.9.1" }).returning();
  const [rkPort] = await tx.insert(s.rkPorts).values({ rkId: rk!.id, portNo: 3 }).returning();
  const [odp] = await tx
    .insert(s.odps)
    .values({ rkPortId: rkPort!.id, code: "TST 9.9.9.1.3", location: { lat: -6.1753, lng: 106.8274 } })
    .returning();
  const [odpPort] = await tx.insert(s.odpPorts).values({ odpId: odp!.id, portNo: 7 }).returning();
  const [pkg] = await tx
    .insert(s.packages)
    .values({ name: "TEST 1 Mbps", speedMbps: 1, price: 1, mikrotikProfile: "TEST" })
    .returning();
  return { olt: olt!, pon: pon!, area: area!, rk: rk!, rkPort: rkPort!, odp: odp!, odpPort: odpPort!, pkg: pkg! };
}

describe.skipIf(!reachable)("skema database (integrasi)", () => {
  it("titik lokasi tersimpan sebagai geometry 4326 dan terbaca kembali sebagai {lat,lng}", async () => {
    await inRollback(async (tx) => {
      const { olt } = await buildTopology(tx);
      const [row] = await tx.select().from(s.olts).where(eq(s.olts.id, olt.id));
      expect(row!.location!.lat).toBeCloseTo(-6.175, 9);
      expect(row!.location!.lng).toBeCloseTo(106.827, 9);
      const [srid] = await tx.execute<{ srid: number }>(sql`select ST_SRID(location) as srid from olts where id = ${olt.id}`).then((r) => r.rows);
      expect(srid!.srid).toBe(4326);
    });
  });

  it("polygon cakupan & jalur kabel round-trip GeoJSON, dan query spasial jalan", async () => {
    await inRollback(async (tx) => {
      const { area, odp } = await buildTopology(tx);
      const ring: [number, number][] = [
        [106.826, -6.177],
        [106.836, -6.177],
        [106.836, -6.167],
        [106.826, -6.167],
        [106.826, -6.177],
      ];
      await tx.update(s.areas).set({ coverage: { type: "Polygon", coordinates: [ring] } }).where(eq(s.areas.id, area.id));
      const [a] = await tx.select({ coverage: s.areas.coverage }).from(s.areas).where(eq(s.areas.id, area.id));
      expect(a!.coverage).toEqual({ type: "Polygon", coordinates: [ring] });

      const [seg] = await tx
        .insert(s.cableSegments)
        .values({ path: { type: "LineString", coordinates: [[106.827, -6.175], [106.8274, -6.1753]] } })
        .returning();
      expect(seg!.path.coordinates).toHaveLength(2);

      // ODP berada di dalam cakupan area & berjarak < 100 m dari OLT uji
      const [hit] = await tx
        .execute<{ inside: boolean; meters: number }>(
          sql`select ST_Contains(a.coverage, o.location) as inside,
                     ST_Distance(o.location::geography, ST_SetSRID(ST_MakePoint(106.827, -6.175), 4326)::geography) as meters
              from areas a, odps o where a.id = ${area.id} and o.id = ${odp.id}`,
        )
        .then((r) => r.rows);
      expect(hit!.inside).toBe(true);
      expect(hit!.meters).toBeLessThan(100);
    });
  });

  it("RK hanya 1 atau 2 (output splitter 1:2)", async () => {
    await inRollback(async (tx) => {
      const { area } = await buildTopology(tx);
      const code = await pgErrorCode(
        tx.transaction((sp) => sp.insert(s.rks).values({ areaId: area.id, rkNo: 3, code: "TST 9.9.9.3" })),
      );
      expect(code).toBe("23514"); // check_violation
    });
  });

  it("1 port ODP hanya untuk 1 layanan aktif; bisa dipakai lagi setelah layanan lama berhenti", async () => {
    await inRollback(async (tx) => {
      const t = await buildTopology(tx);
      const code = legacyOdpPortStrategy.generate({ odpCode: t.odp.code, odpPort: t.odpPort.portNo });
      expect(code).toBe("999137");

      const [c1] = await tx.insert(s.customers).values({ code, name: "Pelanggan Uji A" }).returning();
      const [sub1] = await tx
        .insert(s.subscriptions)
        .values({ customerId: c1!.id, packageId: t.pkg.id, status: "active", odpPortId: t.odpPort.id, pppoeUsername: code })
        .returning();

      const [c2] = await tx.insert(s.customers).values({ code: "TEST-B", name: "Pelanggan Uji B" }).returning();
      const dup = await pgErrorCode(
        tx.transaction((sp) =>
          sp.insert(s.subscriptions).values({
            customerId: c2!.id,
            packageId: t.pkg.id,
            status: "pending_install",
            odpPortId: t.odpPort.id,
            pppoeUsername: "TEST-B",
          }),
        ),
      );
      expect(dup).toBe("23505"); // unique_violation

      await tx.update(s.subscriptions).set({ status: "terminated" }).where(eq(s.subscriptions.id, sub1!.id));
      await tx.insert(s.subscriptions).values({
        customerId: c2!.id,
        packageId: t.pkg.id,
        status: "pending_install",
        odpPortId: t.odpPort.id,
        pppoeUsername: "TEST-B",
      });

      // ID pelanggan tetap unik selamanya, termasuk pelanggan yang sudah berhenti
      const again = await pgErrorCode(tx.transaction((sp) => sp.insert(s.customers).values({ code, name: "Pelanggan Uji C" })));
      expect(again).toBe("23505");
    });
  });

  it("view saldo stok & kas dihitung dari mutasi", async () => {
    await inRollback(async (tx) => {
      const [item] = await tx.insert(s.items).values({ name: "TEST Barang", category: "Uji", unit: "pcs" }).returning();
      await tx.insert(s.stockMovements).values([
        { itemId: item!.id, type: "in", qty: 10 },
        { itemId: item!.id, type: "out", qty: 3 },
        { itemId: item!.id, type: "return", qty: 1 },
        { itemId: item!.id, type: "adjust", qty: -2 },
      ]);
      const [stock] = await tx
        .execute<{ qty: number }>(sql`select qty from stock_balances where item_id = ${item!.id}`)
        .then((r) => r.rows);
      expect(stock!.qty).toBe(6);

      const [acc] = await tx.insert(s.cashAccounts).values({ name: "TEST Kas", type: "cash", openingBalance: 50_000 }).returning();
      await tx.insert(s.cashTransactions).values([
        { accountId: acc!.id, direction: "in", amount: 120_000, txDate: "2026-12-01", description: "uji masuk" },
        { accountId: acc!.id, direction: "out", amount: 20_000, txDate: "2026-12-02", description: "uji keluar" },
      ]);
      const [bal] = await tx
        .execute<{ balance: string }>(sql`select balance from cash_account_balances where account_id = ${acc!.id}`)
        .then((r) => r.rows);
      expect(Number(bal!.balance)).toBe(150_000);
    });
  });

  it("hypertable time-series menerima data & agregat per jam terdefinisi", async () => {
    await inRollback(async (tx) => {
      const subId = "00000000-0000-4000-8000-000000000001";
      await tx.insert(s.trafficSamples).values([
        { time: new Date("2026-12-14T01:00:00Z"), subscriptionId: subId, rxBps: 1_000_000, txBps: 200_000, online: true },
        { time: new Date("2026-12-14T01:05:00Z"), subscriptionId: subId, rxBps: 3_000_000, txBps: 400_000, online: true },
      ]);
      await tx.insert(s.onuOptical).values({ time: new Date(), subscriptionId: subId, onuRxDbm: -21.5 });
      const [agg] = await tx
        .execute<{ rx_avg: string }>(
          sql`select avg(rx_bps)::bigint as rx_avg from traffic_samples where subscription_id = ${subId}`,
        )
        .then((r) => r.rows);
      expect(Number(agg!.rx_avg)).toBe(2_000_000);
    });
  });
});
