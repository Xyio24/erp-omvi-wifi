/**
 * Uji integrasi penulisan WO RK/ODP terbuka ke PostgreSQL asli. Semua berjalan di transaksi yang di-rollback,
 * jadi database tidak berubah. Dilewati bila database tidak bisa dihubungi.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { woCounterKey, woYymm } from "@omvi/core";
import { asc, count, createDb, eq, seedDatabase, type Db, type DbOrTx } from "@omvi/db";
import { attachments, auditLogs, counters, messageOutbox, staff, workOrderAssignees, workOrderEvents, workOrders } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATION_ACTOR } from "../src/db-helpers";
import { Issues } from "../src/issues";
import { applyTopologyTx } from "../src/topology/apply";
import { extractTopology } from "../src/topology/extract";
import { applyNodeWorkOrders, applyNodeWorkOrdersTx } from "../src/work-orders/apply";
import { extractNodeWorkOrders } from "../src/work-orders/extract";
import * as woReport from "../src/work-orders/report";
import { row, sheetTime, syntheticWorkbooks, TEST_REFERENCE } from "../src/testing/fixtures";
import { woWorkbook, type WoFixtureOptions } from "../src/testing/wo-fixtures";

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
      await seedDatabase(tx as unknown as Db);
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const OLT = "OLT Uji Migrasi WO";

/** Topologi uji: area TSTM (PON 1.2.3), RK TSTM 1.2.3.1, ODP .1 s/d .3; PJ teknisi "Teknisi Uji" & "Teknisi Dua" dibuat sebagai pegawai. */
async function withTopology(tx: DbOrTx) {
  const { das, dbAll } = syntheticWorkbooks();
  const issues = new Issues();
  const topology = extractTopology(das, dbAll, issues, { reference: TEST_REFERENCE });
  expect(issues.hasErrors).toBe(false);
  await applyTopologyTx(tx, topology, { oltName: OLT, dryRun: false });
}

function plan(opts?: WoFixtureOptions) {
  const issues = new Issues();
  const p = extractNodeWorkOrders(woWorkbook(opts), issues, { reference: TEST_REFERENCE });
  expect(issues.hasErrors).toBe(false);
  return { plan: p, issues };
}

const byAt = <T extends { at: string }>(rows: T[], a: string): T => rows.find((r) => r.at === a)!;
const counterValue = async (tx: DbOrTx, key: string) => (await tx.select({ v: counters.value }).from(counters).where(eq(counters.key, key)))[0]?.v ?? 0;

describe.skipIf(!reachable)("penulisan WO RK/ODP terbuka ke database", () => {
  it("tanpa topologi di database: error area, tidak ada yang disimpan walau --apply", async () => {
    await inRollback(async (tx) => {
      const { plan: p, issues } = plan();
      const result = await applyNodeWorkOrders(tx, p, issues, { dryRun: false });
      expect(result.blocked).toBe(true);
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "Shet Wo RK!A5", message: expect.stringMatching(/Area TSTM belum ada/) }));
      const [n] = await tx.select({ n: count() }).from(workOrders);
      expect(n!.n).toBe(0);
    });
  });

  it("dry-run: semua dijalankan lalu di-rollback", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const { plan: p, issues } = plan();
      const result = await applyNodeWorkOrders(tx, p, issues, { dryRun: true });
      expect(result).toMatchObject({ dryRun: true, blocked: false });
      expect(result.workOrders.created).toEqual(["Shet Wo RK!A5", "Shet Wo ODP!B8", "Shet Wo ODP!B11"]);
      const [n] = await tx.select({ n: count() }).from(workOrders);
      expect(n!.n).toBe(0);
      expect(await counterValue(tx, woCounterKey("build_rk", woYymm()))).toBe(0);
    });
  });

  it("membuat WO build_rk/build_odp; yang sudah dibangun atau menunggu RK induk dilewati dengan info", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const { plan: p, issues } = plan();
      const result = await applyNodeWorkOrdersTx(tx, p, issues, { dryRun: false });
      expect(result.blocked).toBe(false);
      const yymm = woYymm();
      expect(result.workOrders.created).toEqual(["Shet Wo RK!A5", "Shet Wo ODP!B8", "Shet Wo ODP!B11"]);
      expect(result.statuses).toEqual({ draft: 1, assigned: 2 });
      expect(byAt(result.rows, "Shet Wo RK!A5")).toMatchObject({ action: "created", woCode: `WO-RK-${yymm}-0001`, status: "assigned", assignees: 1 });
      expect(byAt(result.rows, "Shet Wo RK!A6")).toMatchObject({ action: "built", woCode: null });
      expect(byAt(result.rows, "Shet Wo ODP!B8")).toMatchObject({ action: "created", woCode: `WO-ODP-${yymm}-0001`, status: "assigned", assignees: 1, unknownTechnicians: 1 });
      expect(byAt(result.rows, "Shet Wo ODP!B9").action).toBe("built");
      expect(byAt(result.rows, "Shet Wo ODP!B10").action).toBe("waiting_parent");
      expect(byAt(result.rows, "Shet Wo ODP!B11")).toMatchObject({ action: "created", woCode: `WO-ODP-${yymm}-0002`, status: "draft", assignees: 0, unknownTechnicians: 1 });
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "info", at: "Shet Wo RK!A6", message: expect.stringMatching(/sudah ada di topologi/) }));
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "Shet Wo ODP!B10", message: expect.stringMatching(/belum ada di topologi/) }));
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "Shet Wo ODP!B8", message: expect.stringMatching(/1 nama PJ teknisi tidak dikenal/) }));

      // Counter yang sama dengan API
      expect(await counterValue(tx, woCounterKey("build_rk", yymm))).toBe(1);
      expect(await counterValue(tx, woCounterKey("build_odp", yymm))).toBe(2);

      const all = await tx.select().from(workOrders).orderBy(asc(workOrders.code));
      expect(all.map((w) => [w.code, w.type, w.status])).toEqual([
        [`WO-ODP-${yymm}-0001`, "build_odp", "assigned"],
        [`WO-ODP-${yymm}-0002`, "build_odp", "draft"],
        [`WO-RK-${yymm}-0001`, "build_rk", "assigned"],
      ]);
      const rk = all.find((w) => w.type === "build_rk")!;
      expect(rk).toMatchObject({ title: "Bangun RK TSTM 1.2.3.2", createdBy: null, scheduledDate: null });
      expect(rk.areaId).not.toBeNull();
      expect(rk.payload).toMatchObject({
        rkNo: 2,
        plannedCode: "TSTM 1.2.3.2",
        areaPortCode: "TSTM 1.2.3",
        plannedLocation: { lat: -6.1759, lng: 106.8275 },
        placement: "Tiang Listrik",
        cableType: "2 Core",
        distanceM: 55,
      });
      expect(rk.createdAt.toISOString()).toBe("2026-05-31T17:00:00.000Z"); // Tanggal input WO 1 Juni, 00:00 WIB
      const odp4 = all.find((w) => w.code === `WO-ODP-${yymm}-0001`)!;
      expect(odp4.rkId).not.toBeNull();
      expect(odp4.payload).toMatchObject({ rkPort: 4, plannedCode: "TSTM 1.2.3.1.4", rkCode: "TSTM 1.2.3.1" });
      // Teknisi yang tidak dikenal & jarak berupa teks dicatat di catatan WO
      expect(odp4.notes).toContain("PJ teknisi di sheet: Teknisi Uji, Teknisi Tidak Dikenal");
      expect(odp4.notes).toContain("Jarak di sheet: pakai kabel sisa");

      // Penugasan, timeline, foto lokasi, audit
      const assignees = await tx.select({ staffId: workOrderAssignees.staffId, isLead: workOrderAssignees.isLead }).from(workOrderAssignees).where(eq(workOrderAssignees.workOrderId, rk.id));
      const [teknisi] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.name, "Teknisi Uji"));
      expect(assignees).toEqual([{ staffId: teknisi!.id, isLead: true }]);
      const events = await tx.select({ from: workOrderEvents.fromStatus, to: workOrderEvents.toStatus }).from(workOrderEvents).where(eq(workOrderEvents.workOrderId, rk.id)).orderBy(asc(workOrderEvents.id));
      expect(events).toEqual([
        { from: null, to: "draft" },
        { from: "draft", to: "assigned" },
      ]);
      const photos = await tx.select({ kind: attachments.kind, url: attachments.externalUrl }).from(attachments).where(eq(attachments.ownerType, "work_order"));
      expect(photos).toHaveLength(3);
      expect(new Set(photos.map((x) => x.kind))).toEqual(new Set(["wo_location"]));
      const audits = await tx.select({ actor: auditLogs.actorLabel }).from(auditLogs).where(eq(auditLogs.action, "work_order.create"));
      expect(audits).toHaveLength(3);
      expect(audits.every((a) => a.actor === MIGRATION_ACTOR)).toBe(true);

      // Migrasi tidak mengirim / mengantrekan pesan WhatsApp apa pun
      const [outbox] = await tx.select({ n: count() }).from(messageOutbox);
      expect(outbox!.n).toBe(0);
    });
  });

  it("idempoten: dijalankan ulang tidak membuat WO ganda dan tidak menaikkan counter; WO yang dibatalkan tidak dibuat ulang", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const first = plan();
      await applyNodeWorkOrdersTx(tx, first.plan, first.issues, { dryRun: false });
      await tx.update(workOrders).set({ status: "cancelled" }).where(eq(workOrders.type, "build_odp"));
      const second = plan();
      const again = await applyNodeWorkOrdersTx(tx, second.plan, second.issues, { dryRun: false });
      expect(again.workOrders.created).toEqual([]);
      expect(again.rows.map((r) => r.action)).toEqual(["exists", "built", "exists", "built", "waiting_parent", "exists"]);
      expect(second.issues.list).toContainEqual(expect.objectContaining({ severity: "info", at: "Shet Wo ODP!B8", message: expect.stringMatching(/Sudah ada work order .*cancelled/) }));
      const [n] = await tx.select({ n: count() }).from(workOrders);
      expect(n!.n).toBe(3);
      expect(await counterValue(tx, woCounterKey("build_odp", woYymm()))).toBe(2);
    });
  });

  it("PON area di sheet berbeda dari database = error", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const { plan: p, issues } = plan({ rk: [row({ A: sheetTime("2026-06-01T08:00:00"), D: "TSTM", E: 2, G: "TSTM 1.2.9.2" })], odp: [] });
      const result = await applyNodeWorkOrdersTx(tx, p, issues, { dryRun: false });
      expect(result.blocked).toBe(true);
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "Shet Wo RK!A4", message: expect.stringMatching(/PON area TSTM di database 1\.2\.3, kode di sheet 1\.2\.9/) }));
    });
  });

  it("sheet tanpa WO terbuka (hanya placeholder): tidak ada yang dibuat", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const { plan: p, issues } = plan({ rk: [], odp: [] });
      const result = await applyNodeWorkOrdersTx(tx, p, issues, { dryRun: false });
      expect(result).toMatchObject({ blocked: false, rows: [] });
      expect(result.workOrders.created).toEqual([]);
    });
  });

  it("laporan ringkas & markdown memuat hasil tanpa nama teknisi atau tautan", async () => {
    await inRollback(async (tx) => {
      await withTopology(tx);
      const { plan: p, issues } = plan();
      const result = await applyNodeWorkOrdersTx(tx, p, issues, { dryRun: true });
      const summary = woReport.consoleSummary(p, issues, result);
      expect(summary).toMatch(/Status\s+: 2 ditugaskan, 1 draft/);
      expect(summary).toMatch(/2 sudah dibangun, 0 WO sudah ada, 1 menunggu RK induk/);
      const md = woReport.markdownReport(p, issues, result, { generatedAt: new Date("2026-06-15T00:00:00Z") });
      expect(md).toContain("| Shet Wo ODP!B10 | ODP | TSTM 1.2.3.2.1 | menunggu RK induk |");
      for (const secret of ["Teknisi Uji", "Orang Asing", "drive.example"]) expect(md).not.toContain(secret);
    });
  });
});
