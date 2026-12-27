/**
 * Uji integrasi penulisan lead ke PostgreSQL asli. Semua berjalan di transaksi yang di-rollback, jadi database
 * tidak berubah. Dilewati bila database tidak bisa dihubungi.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, count, createDb, eq, seedDatabase, type Db, type DbOrTx } from "@omvi/db";
import { attachments, auditLogs, customers, leads } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATION_ACTOR } from "../src/db-helpers";
import { Issues } from "../src/issues";
import { applyLeads, applyLeadsTx } from "../src/leads/apply";
import { extractLeads } from "../src/leads/extract";
import * as leadReport from "../src/leads/report";
import { TEST_REFERENCE } from "../src/testing/fixtures";
import { LEAD_TODAY, leadWorkbook } from "../src/testing/lead-fixtures";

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
      await seedDatabase(tx as unknown as Db); // paket & model ONT: database CI hanya dimigrasi
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

function plan(book = leadWorkbook()) {
  const issues = new Issues();
  const p = extractLeads(book, issues, { today: LEAD_TODAY, reference: TEST_REFERENCE });
  expect(issues.hasErrors).toBe(false);
  return { plan: p, issues };
}

/** Pelanggan hasil migrasi (sudah di database) untuk dicocokkan dengan lead. */
async function insertCustomers(tx: DbOrTx) {
  await tx.insert(customers).values([
    { code: "900001", name: "Budi Contoh Satu", phone: "6281200000001" },
    { code: "900002", name: "Dewi Contoh Dua", phone: "6281200009999" },
    { code: "900003", name: "Rani", phone: null },
  ]);
}

const byAt = <T extends { at: string }>(rows: T[], a: string): T => rows.find((r) => r.at === a)!;

describe.skipIf(!reachable)("penulisan lead ke database", () => {
  it("dry-run: semua dijalankan lalu di-rollback", async () => {
    await inRollback(async (tx) => {
      const { plan: p, issues } = plan();
      const result = await applyLeads(tx, p, issues, { dryRun: true });
      expect(result).toMatchObject({ dryRun: true, blocked: false });
      expect(result.leads.created).toHaveLength(7);
      const [left] = await tx.select({ n: count() }).from(leads).where(eq(leads.source, "migration"));
      expect(left!.n).toBe(0);
    });
  });

  it("membuat lead dengan status dari data; converted bila telepon/nama pelanggan cocok", async () => {
    await inRollback(async (tx) => {
      await insertCustomers(tx);
      const { plan: p, issues } = plan();
      const result = await applyLeadsTx(tx, p, issues, { dryRun: false });
      expect(result.blocked).toBe(false);
      expect(result.leads.created).toHaveLength(7);
      expect(result.statuses).toEqual({ new: 4, scheduled: 1, converted: 2, rejected: 0, cancelled: 0 });

      // telepon sama + nama mirip -> converted; ditautkan ke pelanggan
      expect(byAt(result.rows, "F. Pem Baru!A4")).toMatchObject({ status: "converted", customerCode: "900001", matchedBy: "phone", packageMatched: true });
      // nama persis (tanpa kecocokan telepon) -> converted
      expect(byAt(result.rows, "F. Pem Baru!A7")).toMatchObject({ status: "converted", customerCode: "900002", matchedBy: "name" });
      // telepon sama tetapi nama berbeda: tidak ditautkan (status final tidak bisa dibatalkan manual)
      expect(byAt(result.rows, "F. Pem Baru!A6")).toMatchObject({ status: "new", customerCode: null, matchedBy: null });
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "F. Pem Baru!A6", message: expect.stringMatching(/namanya berbeda/) }));
      // nama satu kata tidak dipakai mencocokkan
      expect(byAt(result.rows, "F. Pem Baru!A8")).toMatchObject({ status: "new", customerCode: null });
      expect(byAt(result.rows, "F. Pem Baru!A5").status).toBe("scheduled");

      const [budi] = await tx.select().from(leads).where(and(eq(leads.source, "migration"), eq(leads.name, "Budi Contoh Satu")));
      expect(budi).toMatchObject({ status: "converted", phone: "6281200000001", packageInterest: "30 Mbps", closingByLabel: "Sales", closingByStaffId: null });
      expect(budi!.packageId).not.toBeNull();
      expect(budi!.convertedCustomerId).not.toBeNull();
      expect(budi!.submittedAt.toISOString()).toBe("2026-06-11T02:01:00.000Z"); // jam dinding sheet = WIB
      expect(budi!.location).toEqual({ lat: -6.1754, lng: 106.8271 });

      const [cashback] = await tx.select({ info: leads.cashbackInfo }).from(leads).where(eq(leads.name, "Orang Lain Sama"));
      expect(cashback!.info).toBe("Cashback 3 bulan");
    });
  });

  it("foto rumah & KTP menjadi lampiran lead; KTP berjenis ktp (isi hanya untuk role berhak)", async () => {
    await inRollback(async (tx) => {
      const { plan: p, issues } = plan();
      const result = await applyLeadsTx(tx, p, issues, { dryRun: false });
      // baris 4: 1+1, baris 5: 2+2, baris 6: 1+1, baris 7: 1+1, baris 8: 1+1, baris 10: 0+1, baris 12: 1+1
      expect(result.photos).toBe(2 + 4 + 2 + 2 + 2 + 1 + 2);
      const rows = await tx.select().from(attachments).where(eq(attachments.ownerType, "lead"));
      expect(rows).toHaveLength(result.photos);
      expect(rows.filter((r) => r.kind === "ktp")).toHaveLength(1 + 2 + 1 + 1 + 1 + 1 + 1);
      expect(rows.every((r) => r.externalUrl?.startsWith("https://") && r.storageKey === null)).toBe(true);
      expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["house", "ktp"]));
    });
  });

  it("idempoten: dijalankan ulang tidak menggandakan lead, lampiran maupun audit", async () => {
    await inRollback(async (tx) => {
      await insertCustomers(tx);
      const first = plan();
      await applyLeadsTx(tx, first.plan, first.issues, { dryRun: false });
      const second = plan();
      const again = await applyLeadsTx(tx, second.plan, second.issues, { dryRun: false });
      expect(again.leads.created).toEqual([]);
      expect(again.leads.skipped).toHaveLength(7);
      expect(again.photos).toBe(0);
      expect(again.rows.every((r) => r.action === "skipped")).toBe(true);
      const [n] = await tx.select({ n: count() }).from(leads).where(eq(leads.source, "migration"));
      expect(n!.n).toBe(7);
      const [att] = await tx.select({ n: count() }).from(attachments).where(eq(attachments.ownerType, "lead"));
      expect(att!.n).toBe(15);
      const audits = await tx.select({ actor: auditLogs.actorLabel, action: auditLogs.action }).from(auditLogs).where(eq(auditLogs.entityType, "lead"));
      expect(audits).toHaveLength(7);
      expect(audits.every((a) => a.actor === MIGRATION_ACTOR && a.action === "lead.create")).toBe(true);
      // status hasil tautan tetap terbaca di laporan re-run
      expect(again.rows.filter((r) => r.status === "converted").map((r) => r.customerCode).sort()).toEqual(["900001", "900002"]);
    });
  });

  it("--update memperbarui isi, tetapi status final (ditolak/dibatalkan/converted) tidak diturunkan", async () => {
    await inRollback(async (tx) => {
      await insertCustomers(tx);
      const first = plan();
      await applyLeadsTx(tx, first.plan, first.issues, { dryRun: false });
      // admin menolak satu lead di aplikasi, dan mengubah alamat lead lain
      await tx.update(leads).set({ status: "rejected" }).where(eq(leads.name, "Orang Lain Sama"));
      await tx.update(leads).set({ address: "Alamat diubah admin" }).where(eq(leads.name, "Calon Baru Satu"));
      const second = plan();
      const result = await applyLeadsTx(tx, second.plan, second.issues, { dryRun: false, update: true });
      expect(result.leads.updated).toHaveLength(7);
      expect(byAt(result.rows, "F. Pem Baru!A6").status).toBe("rejected");
      expect(byAt(result.rows, "F. Pem Baru!A4")).toMatchObject({ status: "converted", customerCode: "900001" });
      const [rejected] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.name, "Orang Lain Sama"));
      expect(rejected!.status).toBe("rejected");
      const [changed] = await tx.select({ address: leads.address }).from(leads).where(eq(leads.name, "Calon Baru Satu"));
      expect(changed!.address).toBe("Jl. Contoh No. 2");
      const [n] = await tx.select({ n: count() }).from(leads).where(eq(leads.source, "migration"));
      expect(n!.n).toBe(7);
    });
  });

  it("tanpa pelanggan di database: tidak ada yang converted dan tidak ada error", async () => {
    await inRollback(async (tx) => {
      const { plan: p, issues } = plan();
      const result = await applyLeadsTx(tx, p, issues, { dryRun: false });
      expect(result.statuses.converted).toBe(0);
      expect(result.statuses).toMatchObject({ new: 6, scheduled: 1 });
      expect(result.blocked).toBe(false);
    });
  });

  it("laporan ringkas & markdown menyertakan hasil tanpa data pribadi", async () => {
    await inRollback(async (tx) => {
      await insertCustomers(tx);
      const { plan: p, issues } = plan();
      const result = await applyLeadsTx(tx, p, issues, { dryRun: true });
      const summary = leadReport.consoleSummary(p, issues, result);
      expect(summary).toMatch(/Tertaut: 2 lead ke pelanggan hasil migrasi \(telepon 1, nama 1\)/);
      const md = leadReport.markdownReport(p, issues, result, { generatedAt: new Date("2026-06-15T00:00:00Z") });
      expect(md).toContain("| F. Pem Baru!A4 | Jadi pelanggan | 900001 | telepon |");
      for (const secret of ["Budi Contoh Satu", "6281200000001", "Jl. Contoh", "drive.example"]) expect(md).not.toContain(secret);
    });
  });
});
