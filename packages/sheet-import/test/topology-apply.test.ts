/**
 * Uji integrasi penulisan topologi ke PostgreSQL asli. Semua berjalan di transaksi yang
 * di-rollback, jadi database tidak berubah. Dilewati bila database tidak bisa dihubungi.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, count, createDb, eq, type DbOrTx } from "@omvi/db";
import { areas, attachments, odpPorts, odps, powerReadings, rkPorts, rks, staff } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { applyTopology, applyTopologyTx } from "../src/topology/apply";
import { extractTopology } from "../src/topology/extract";
import { syntheticWorkbooks, TEST_REFERENCE } from "../src/testing/fixtures";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const conn = process.env.DATABASE_URL ? createDb({ max: 2, applicationName: "omvi-migrate-test" }) : null;
const reachable = conn
  ? await conn.pool.query("select 1").then(
      () => true,
      () => false,
    )
  : false;
afterAll(() => conn?.pool.end());

class Rollback extends Error {}

async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  await expect(
    conn!.db.transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

function plan() {
  const { das, dbAll } = syntheticWorkbooks();
  const issues = new Issues();
  const p = extractTopology(das, dbAll, issues, { reference: TEST_REFERENCE });
  expect(issues.hasErrors).toBe(false);
  return p;
}

const OLT = "OLT Uji Migrasi";

describe.skipIf(!reachable)("penulisan topologi ke database", () => {
  it("dry-run tidak menyimpan apa pun", async () => {
    const result = await applyTopology(conn!.db, plan(), { oltName: OLT, dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.areas.created).toEqual(["TSTM"]);
    expect(result.rks.created).toEqual(["TSTM 1.2.3.1"]);
    expect(result.odps.created).toHaveLength(3);
    const [left] = await conn!.db.select({ n: count() }).from(areas).where(eq(areas.shortCode, "TSTM"));
    expect(left!.n).toBe(0);
  });

  it("membuat topologi lengkap, lalu idempoten saat diulang", async () => {
    await inRollback(async (tx) => {
      const p = plan();
      const first = await applyTopologyTx(tx, p, { oltName: OLT, dryRun: false });
      expect(first.olt).toEqual({ name: OLT, created: true });
      expect(first.staffCreated.sort()).toEqual(["Teknisi Dua", "Teknisi Uji"]);
      expect(first.photos).toBe(6);

      const [rk] = await tx.select().from(rks).where(eq(rks.code, "TSTM 1.2.3.1"));
      expect(rk!.location!.lat).toBeCloseTo(-6.17541, 6);
      expect(rk!.inputPowerDbm).toBeCloseTo(1.5);
      const rkPortRows = await tx.select().from(rkPorts).where(eq(rkPorts.rkId, rk!.id)).orderBy(rkPorts.portNo);
      expect(rkPortRows.map((r) => r.outputPowerDbm)).toEqual([-9.1, -9.2, -9.3, -9.4, -9.5, -9.6, -9.7, -9.8].map((v) => expect.closeTo(v, 5)));

      const odpRows = await tx.select().from(odps).where(eq(odps.code, "TSTM 1.2.3.1.2"));
      const [parent] = await tx.select({ id: odps.id }).from(odps).where(eq(odps.code, "TSTM 1.2.3.1.1"));
      expect(odpRows[0]!.parentOdpId).toBe(parent!.id);
      expect(odpRows[0]!.cableNote).toBe("pakai kabel patchcore");
      const [ports] = await tx.select({ n: count() }).from(odpPorts).where(eq(odpPorts.odpId, odpRows[0]!.id));
      expect(ports!.n).toBe(8);

      const [readings] = await tx
        .select({ n: count() })
        .from(powerReadings)
        .where(and(eq(powerReadings.nodeType, "rk"), eq(powerReadings.nodeId, rk!.id)));
      expect(readings!.n).toBe(9);

      // Diulang tanpa --update: semua dilewati, tidak ada duplikat
      const second = await applyTopologyTx(tx, p, { oltName: OLT, dryRun: false });
      expect(second.olt.created).toBe(false);
      expect(second.rks.skipped).toEqual(["TSTM 1.2.3.1"]);
      expect(second.odps.skipped).toHaveLength(3);
      expect(second.staffCreated).toEqual([]);
      const [teknisi] = await tx.select({ n: count() }).from(staff).where(eq(staff.name, "Teknisi Uji"));
      expect(teknisi!.n).toBe(1);

      // Dengan --update: nilai sheet menimpa, foto & redaman tidak dobel
      p.rks[0]!.inputPowerDbm = 2;
      const third = await applyTopologyTx(tx, p, { oltName: OLT, update: true, dryRun: false });
      expect(third.rks.updated).toEqual(["TSTM 1.2.3.1"]);
      expect(third.photos).toBe(0);
      const [updated] = await tx.select({ input: rks.inputPowerDbm }).from(rks).where(eq(rks.id, rk!.id));
      expect(updated!.input).toBe(2);
      const [rkPhotos] = await tx
        .select({ n: count() })
        .from(attachments)
        .where(and(eq(attachments.ownerType, "rk"), eq(attachments.ownerId, rk!.id)));
      expect(rkPhotos!.n).toBe(3);
      const [readingsAfter] = await tx
        .select({ n: count() })
        .from(powerReadings)
        .where(and(eq(powerReadings.nodeType, "rk"), eq(powerReadings.nodeId, rk!.id)));
      expect(readingsAfter!.n).toBe(9);
    });
  });
});
