/**
 * Uji laporan lanjutan (GET /api/reports...) dengan data fiktif dan angka hitungan tangan.
 * Semua fixture bertanggal 2019 (periode 2019-01..2019-03, tanggal acuan 2019-03-31) supaya tidak bercampur
 * dengan data berkas uji lain; laporan berfilter area memakai area uji sendiri. Fixture dihapus di akhir.
 *
 * Peta fixture (area uji "RPT", 1 ODP 8 port):
 *   s1 P1 aktif   PSB 2019-01-10  jatuh tempo 2019-03-05
 *   s2 P2 aktif   PSB 2019-01-20  jatuh tempo 2019-02-10
 *   s3 P1 isolir  PSB 2018-12-15  jatuh tempo 2018-11-01, isolir sejak 2018-11-02
 *   s4 P2 berhenti PSB 2019-01-05 berhenti 2019-03-01 00:30 WIB (= 2019-02-28 17:30 UTC)
 *   s5 P1 aktif   PSB 2019-02-28  jatuh tempo 2019-04-01
 *   s6 P1 FASUM   PSB 2019-01-02
 *   s7 P1 menunggu pasang PSB 2019-03-31
 */
import { REPORT_CATALOG } from "@omvi/core";
import { and, eq, inArray, like, sql } from "@omvi/db";
import {
  advanceRepayments,
  alarms,
  areas,
  auditLogs,
  cashAccounts,
  cashCategories,
  cashTransactions,
  commissions,
  customers,
  items,
  odpPorts,
  odps,
  olts,
  onuDevices,
  ontModels,
  packages,
  payments,
  ponPorts,
  purchaseRequestLines,
  purchaseRequests,
  rkPorts,
  rks,
  staff,
  staffAdvances,
  stockMovements,
  subscriptions,
  tickets,
  workOrderAssignees,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../src/db";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const FROM = "from=2019-01&to=2019-03&asOf=2019-03-31";

let owner: Client, admin: Client, kasir: Client, noc: Client, sales: Client, teknisi: Client;
let areaId: string;
let p1: string;
let p2: string;
const ids = {
  customers: [] as string[],
  subs: [] as string[],
  wos: [] as string[],
  staff: [] as string[],
  accounts: [] as string[],
  categories: [] as string[],
  items: [] as string[],
};
const sub: Record<string, string> = {};
let w1: string, w2: string;
let t1Staff: string;

/** Data uji tidak boleh bocor ke berkas uji lain: laporan memakai area uji dan tanggal 2019. */
async function fixtureTopology() {
  const [olt] = await db.insert(olts).values({ name: "OLT Uji RPT" }).returning();
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: "Area Uji RPT", shortCode: "RPTX", ponPortId: pon!.id }).returning();
  areaId = area!.id;
  const [rk] = await db.insert(rks).values({ areaId, rkNo: 1, code: "RPTX 1.1.1.1" }).returning();
  const [rkPort] = await db.insert(rkPorts).values({ rkId: rk!.id, portNo: 1 }).returning();
  const [odp] = await db.insert(odps).values({ rkPortId: rkPort!.id, code: "RPTX 1.1.1.1.1" }).returning();
  const ports = await db.insert(odpPorts).values(Array.from({ length: 8 }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 }))).returning();
  return ports.sort((a, b) => a.portNo - b.portNo).map((p) => p.id);
}

async function makeSub(key: string, over: Partial<typeof subscriptions.$inferInsert> & { packageId: string }) {
  const n = ids.subs.length + 1;
  const [c] = await db.insert(customers).values({ code: `RPT${n}`, name: `Pelanggan Contoh RPT ${n}`, phone: `0812-0000-90${String(n).padStart(2, "0")}` }).returning();
  ids.customers.push(c!.id);
  const [s] = await db.insert(subscriptions).values({ customerId: c!.id, pppoeUsername: `rpt-uji-${n}`, ...over }).returning();
  ids.subs.push(s!.id);
  sub[key] = s!.id;
  return { customerId: c!.id, id: s!.id };
}

type PayOver = Partial<typeof payments.$inferInsert>;
async function pay(key: string, subKey: string, amount: number, method: "cash" | "transfer" | "gateway", paidAt: string, over: PayOver = {}) {
  const [s] = await db.select({ customerId: subscriptions.customerId }).from(subscriptions).where(eq(subscriptions.id, sub[subKey]!));
  await db.insert(payments).values({
    code: `KW-RPT-${key}`,
    customerId: s!.customerId,
    subscriptionId: sub[subKey]!,
    amount,
    method,
    source: method === "gateway" ? "gateway" : "cashier",
    paidAt: new Date(paidAt),
    ...over,
  });
}

beforeAll(async () => {
  [owner, admin, kasir, noc, sales, teknisi] = await Promise.all([
    loginAs("rpt-owner@test.local", ["owner"]),
    loginAs("rpt-admin@test.local", ["admin"]),
    loginAs("rpt-kasir@test.local", ["kasir"]),
    loginAs("rpt-noc@test.local", ["noc"]),
    loginAs("rpt-sales@test.local", ["sales"]),
    loginAs("rpt-teknisi@test.local", ["teknisi"]),
  ]);

  const odpPortIds = await fixtureTopology();
  const [a] = await db.insert(packages).values({ name: "Paket Uji RPT 1", speedMbps: 10, price: 100_000, mikrotikProfile: "UJI-RPT-1" }).returning();
  const [b] = await db.insert(packages).values({ name: "Paket Uji RPT 2", speedMbps: 20, price: 200_000, mikrotikProfile: "UJI-RPT-2" }).returning();
  p1 = a!.id;
  p2 = b!.id;

  await makeSub("s1", { packageId: p1, status: "active", psbDate: "2019-01-10", nextDueDate: "2019-03-05", odpPortId: odpPortIds[0]! });
  await makeSub("s2", { packageId: p2, status: "active", psbDate: "2019-01-20", nextDueDate: "2019-02-10", odpPortId: odpPortIds[1]! });
  await makeSub("s3", { packageId: p1, status: "isolated", psbDate: "2018-12-15", nextDueDate: "2018-11-01", isolatedSince: "2018-11-02", odpPortId: odpPortIds[2]! });
  await makeSub("s4", { packageId: p2, status: "terminated", psbDate: "2019-01-05", terminatedAt: new Date("2019-02-28T17:30:00Z"), odpPortId: odpPortIds[3]! });
  await makeSub("s5", { packageId: p1, status: "active", psbDate: "2019-02-28", nextDueDate: "2019-04-01", odpPortId: odpPortIds[4]! });
  await makeSub("s6", { packageId: p1, status: "active", isFasum: true, psbDate: "2019-01-02", odpPortId: odpPortIds[5]! });
  await makeSub("s7", { packageId: p1, status: "pending_install", psbDate: "2019-03-31", odpPortId: odpPortIds[6]! });

  // Pegawai: kasir, teknisi
  const [kasirStaff] = await db.insert(staff).values({ name: "Kasir Uji RPT A" }).returning();
  const [tech] = await db.insert(staff).values({ name: "Teknisi Uji RPT 1" }).returning();
  const [tech2] = await db.insert(staff).values({ name: "Teknisi Uji RPT 2" }).returning();
  t1Staff = tech!.id;
  ids.staff.push(kasirStaff!.id, tech!.id, tech2!.id);

  // Pembayaran (lihat perhitungan di tiap tes)
  await pay("p1", "s1", 100_000, "cash", "2019-01-31T17:30:00Z", { periodStart: "2019-02-05", periodEnd: "2019-03-05", cashierStaffId: kasirStaff!.id }); // 1 Feb 00:30 WIB
  await pay("p2", "s2", 200_000, "transfer", "2019-02-10T03:00:00Z", { periodStart: "2019-01-10", periodEnd: "2019-02-10", cashierLabel: "Kasir Uji RPT B", restoredFromIsolation: true });
  await pay("p3", "s5", 100_000, "gateway", "2019-03-31T16:59:00Z", { periodStart: "2019-03-01", periodEnd: "2019-04-01" }); // 31 Mar 23:59 WIB
  await pay("p4", "s1", 100_000, "cash", "2019-04-01T00:00:00Z", { periodStart: "2019-04-05", periodEnd: "2019-05-05" }); // April
  await pay("p5", "s1", 100_000, "cash", "2019-02-12T03:00:00Z", { periodStart: "2019-02-05", voidedAt: new Date("2019-02-13T00:00:00Z"), voidReason: "uji" }); // void
  await pay("p6", "s3", 100_000, "cash", "2018-12-31T16:59:00Z", { periodStart: "2018-12-01" }); // 31 Des 23:59 WIB
  await pay("p7", "s5", 50_000, "cash", "2019-03-31T17:30:00Z", { periodStart: "2019-04-01" }); // 1 Apr 00:30 WIB

  // Perubahan manual di audit log (ganti paket, isolir, buka isolir)
  const audit = (action: string, key: string, before: object, after: object, at: string) => ({ action, entityType: "subscription", entityId: sub[key]!, before, after, at: new Date(at) });
  await db.insert(auditLogs).values([
    audit("subscription.update", "s1", { packageId: p1, status: "active" }, { packageId: p2, status: "active" }, "2019-02-15T03:00:00Z"), // naik +100.000 (Feb)
    audit("subscription.update", "s2", { packageId: p2, status: "active" }, { packageId: p1, status: "active" }, "2019-03-10T03:00:00Z"), // turun 100.000 (Mar)
    audit("subscription.status", "s1", { packageId: p1, status: "active" }, { packageId: p1, status: "isolated" }, "2019-03-20T03:00:00Z"), // isolir (Mar)
    audit("subscription.status", "s3", { packageId: p1, status: "isolated" }, { packageId: p1, status: "active" }, "2019-01-15T03:00:00Z"), // buka isolir (Jan)
    audit("subscription.update", "s1", { packageId: p1 }, { packageId: p2 }, "2019-04-02T03:00:00Z"), // di luar periode
  ]);

  // Work order, event, penugasan
  const wo = async (code: string, over: Partial<typeof workOrders.$inferInsert>) => {
    const [w] = await db.insert(workOrders).values({ code, type: "psb", title: `WO uji ${code}`, areaId, ...over }).returning();
    ids.wos.push(w!.id);
    return w!.id;
  };
  w1 = await wo("RPT-WO-1", { status: "closed", createdAt: new Date("2019-01-10T03:00:00Z"), submittedAt: new Date("2019-01-12T03:00:00Z"), validatedAt: new Date("2019-01-13T03:00:00Z"), closedAt: new Date("2019-01-13T03:00:00Z") });
  w2 = await wo("RPT-WO-2", { status: "closed", createdAt: new Date("2019-02-01T00:00:00Z"), submittedAt: new Date("2019-02-02T00:00:00Z"), validatedAt: new Date("2019-02-02T12:00:00Z"), closedAt: new Date("2019-02-02T12:00:00Z") });
  const w3 = await wo("RPT-WO-3", { type: "gangguan", status: "in_progress", createdAt: new Date("2019-02-10T00:00:00Z") });
  await wo("RPT-WO-4", { type: "gangguan", status: "cancelled", createdAt: new Date("2019-03-05T00:00:00Z"), cancelReason: "uji" });
  await wo("RPT-WO-5", { status: "draft", createdAt: new Date("2019-04-02T00:00:00Z") }); // di luar periode
  await wo("RPT-WO-6", { status: "draft", areaId: null, createdAt: new Date("2019-01-15T00:00:00Z") }); // area lain
  await db.insert(workOrderAssignees).values([
    { workOrderId: w1, staffId: t1Staff, isLead: true },
    { workOrderId: w2, staffId: t1Staff, isLead: true },
    { workOrderId: w3, staffId: tech2!.id, isLead: true },
  ]);
  await db.insert(workOrderEvents).values([
    { workOrderId: w1, fromStatus: "draft", toStatus: "assigned", at: new Date("2019-01-10T04:00:00Z") },
    { workOrderId: w2, fromStatus: "draft", toStatus: "assigned", at: new Date("2019-02-01T02:00:00Z") },
    { workOrderId: w2, fromStatus: "submitted", toStatus: "in_progress", at: new Date("2019-02-01T10:00:00Z") }, // dikembalikan (revisi)
  ]);

  // Tiket (semua tertaut ke layanan s1 agar kena filter area)
  const ticket = (code: string, over: Partial<typeof tickets.$inferInsert>) => ({
    code,
    subscriptionId: sub.s1!,
    subject: `Tiket uji ${code}`,
    slaStartedAt: over.createdAt ?? new Date(),
    slaDueAt: new Date("2030-01-01T00:00:00Z"),
    ...over,
  });
  await db.insert(tickets).values([
    ticket("RPT-T-1", { category: "internet_mati", status: "closed", assigneeStaffId: t1Staff, createdAt: new Date("2019-01-20T00:00:00Z"), slaStartedAt: new Date("2019-01-20T00:00:00Z"), slaDueAt: new Date("2019-01-22T00:00:00Z"), resolvedAt: new Date("2019-01-21T00:00:00Z") }),
    ticket("RPT-T-2", { category: "internet_mati", status: "resolved", assigneeStaffId: t1Staff, createdAt: new Date("2019-02-05T00:00:00Z"), slaStartedAt: new Date("2019-02-05T00:00:00Z"), slaDueAt: new Date("2019-02-06T00:00:00Z"), resolvedAt: new Date("2019-02-08T00:00:00Z") }),
    ticket("RPT-T-3", { category: "lambat", status: "open", createdAt: new Date("2019-03-01T00:00:00Z"), slaStartedAt: new Date("2019-03-01T00:00:00Z"), slaDueAt: new Date("2019-03-02T00:00:00Z") }),
    ticket("RPT-T-4", { category: "tagihan", status: "cancelled", createdAt: new Date("2019-03-10T00:00:00Z"), slaStartedAt: new Date("2019-03-10T00:00:00Z"), slaDueAt: new Date("2019-03-11T00:00:00Z") }),
  ]);

  // Alarm
  await db.insert(alarms).values([
    { scopeType: "subscription", scopeId: sub.s1!, type: "offline", severity: "major", title: "uji 1", startedAt: new Date("2019-01-10T00:00:00Z"), clearedAt: new Date("2019-01-10T01:00:00Z") },
    { scopeType: "subscription", scopeId: sub.s2!, type: "offline", severity: "major", title: "uji 2", startedAt: new Date("2019-02-01T00:00:00Z"), clearedAt: new Date("2019-02-01T00:30:00Z"), ticketWorkOrderId: w1 },
    { scopeType: "subscription", scopeId: sub.s3!, type: "los", severity: "critical", title: "uji 3", startedAt: new Date("2019-03-01T00:00:00Z") },
  ]);

  // Keuangan
  const [acc1] = await db.insert(cashAccounts).values({ name: "Kas Uji RPT 1", type: "cash", openingBalance: 1_000_000 }).returning();
  const [acc2] = await db.insert(cashAccounts).values({ name: "Bank Uji RPT", type: "bank", openingBalance: 0 }).returning();
  ids.accounts.push(acc1!.id, acc2!.id);
  const [catIn] = await db.insert(cashCategories).values({ name: "Kategori Masuk RPT", direction: "in" }).returning();
  const [catOut] = await db.insert(cashCategories).values({ name: "Kategori Keluar RPT", direction: "out" }).returning();
  const [catEx] = await db.insert(cashCategories).values({ name: "Kategori Prive RPT", direction: "out", excludeFromPnl: true }).returning();
  ids.categories.push(catIn!.id, catOut!.id, catEx!.id);
  const tx = (accountId: string, direction: "in" | "out", amount: number, txDate: string, categoryId: string | null, over: Partial<typeof cashTransactions.$inferInsert> = {}) => ({
    accountId,
    direction,
    amount,
    txDate,
    categoryId,
    description: `Uji RPT ${txDate}`,
    ...over,
  });
  const group = crypto.randomUUID();
  await db.insert(cashTransactions).values([
    tx(acc1!.id, "in", 500_000, "2018-12-31", catIn!.id),
    tx(acc1!.id, "in", 300_000, "2019-01-15", catIn!.id),
    tx(acc1!.id, "out", 100_000, "2019-01-20", catOut!.id),
    tx(acc1!.id, "out", 50_000, "2019-02-10", catEx!.id),
    tx(acc2!.id, "in", 200_000, "2019-03-31", catIn!.id),
    tx(acc1!.id, "out", 80_000, "2019-02-01", null, { transferGroupId: group }),
    tx(acc2!.id, "in", 80_000, "2019-02-01", null, { transferGroupId: group }),
    tx(acc2!.id, "out", 20_000, "2019-04-01", catOut!.id),
  ]);

  // Komisi dan kasbon
  const [c1] = await db.insert(commissions).values({ staffId: t1Staff, type: "psb_fee", amount: 50_000, status: "paid", paidDate: "2019-02-15", deductedAmount: 10_000, createdAt: new Date("2019-01-20T03:00:00Z") }).returning();
  await db.insert(commissions).values([
    { staffId: t1Staff, type: "psb_fee", amount: 30_000, status: "accrued", createdAt: new Date("2019-03-01T03:00:00Z") },
    { staffId: t1Staff, type: "ae_fee", amount: 20_000, status: "cancelled", createdAt: new Date("2019-02-01T03:00:00Z"), updatedAt: new Date("2019-02-02T03:00:00Z"), cancelReason: "uji" },
  ]);
  const [adv] = await db.insert(staffAdvances).values({ staffId: t1Staff, amount: 200_000, advanceDate: "2019-01-05", description: "Kasbon uji", status: "open" }).returning();
  await db.insert(advanceRepayments).values([
    { advanceId: adv!.id, amount: 10_000, repaymentDate: "2019-02-15", method: "commission_deduction", commissionId: c1!.id },
    { advanceId: adv!.id, amount: 5_000, repaymentDate: "2019-02-16", method: "commission_deduction", commissionId: c1!.id, voidedAt: new Date("2019-02-17T00:00:00Z"), voidReason: "uji" },
  ]);

  // Inventaris
  const [kabel] = await db.insert(items).values({ name: "Kabel Uji RPT", category: "Kabel Uji", unit: "m" }).returning();
  const [konektor] = await db.insert(items).values({ name: "Konektor Uji RPT", category: "Kabel Uji", unit: "pcs" }).returning();
  ids.items.push(kabel!.id, konektor!.id);
  const mv = (itemId: string, type: "in" | "out" | "return" | "adjust", qty: number, at: string, ref?: string) => ({
    itemId,
    type,
    qty,
    movedAt: new Date(at),
    ...(ref ? { refType: "work_order" as const, refId: ref } : {}),
  });
  await db.insert(stockMovements).values([
    mv(kabel!.id, "in", 1000, "2018-12-20T03:00:00Z"),
    mv(kabel!.id, "out", 100, "2019-01-10T03:00:00Z", w1),
    mv(kabel!.id, "return", 20, "2019-01-12T03:00:00Z", w1),
    mv(kabel!.id, "out", 50, "2019-02-05T03:00:00Z", w2),
    mv(kabel!.id, "adjust", -10, "2019-03-01T03:00:00Z"),
    mv(konektor!.id, "in", 50, "2019-02-01T03:00:00Z"),
    mv(konektor!.id, "out", 5, "2019-02-05T03:00:00Z", w2),
  ]);
  const [pr] = await db.insert(purchaseRequests).values({ code: "RPT-PR-1", title: "RAB uji", status: "received", receivedAt: new Date("2018-12-20T03:00:00Z") }).returning();
  await db.insert(purchaseRequestLines).values({ purchaseRequestId: pr!.id, lineNo: 1, itemId: kabel!.id, itemName: "Kabel Uji RPT", qty: 1000, unitPrice: 1500, receivedQty: 1000 });
  const [model] = await db.insert(ontModels).values({ name: "ZTE UJI RPT", prefix: "RPTM" }).returning();
  await db.insert(onuDevices).values([
    { assetCode: "RPTM-001", modelId: model!.id, gponSn: "ZTEGRPT00001", status: "stock" },
    { assetCode: "RPTM-002", modelId: model!.id, gponSn: "ZTEGRPT00002", status: "stock" },
    { assetCode: "RPTM-003", modelId: model!.id, gponSn: "ZTEGRPT00003", status: "installed" },
    { assetCode: "RPTM-004", modelId: model!.id, gponSn: "ZTEGRPT00004", status: "faulty" },
  ]);
});

afterAll(async () => {
  // Hapus fixture (urutan mengikuti kunci asing); gagal membersihkan tidak boleh menutupi kegagalan tes
  const del = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      /* diabaikan */
    }
  };
  await del(() => db.delete(auditLogs).where(and(eq(auditLogs.entityType, "subscription"), inArray(auditLogs.entityId, ids.subs))));
  await del(() => db.delete(auditLogs).where(and(eq(auditLogs.entityType, "report"), eq(auditLogs.action, "report.export"))));
  await del(() => db.delete(alarms).where(like(alarms.title, "uji %")));
  await del(() => db.delete(stockMovements).where(inArray(stockMovements.itemId, ids.items)));
  await del(() => db.delete(purchaseRequests).where(eq(purchaseRequests.code, "RPT-PR-1")));
  await del(() => db.delete(items).where(inArray(items.id, ids.items)));
  await del(() => db.delete(onuDevices).where(like(onuDevices.assetCode, "RPTM-%")));
  await del(() => db.delete(ontModels).where(eq(ontModels.prefix, "RPTM")));
  await del(() => db.delete(advanceRepayments).where(sql`${advanceRepayments.advanceId} in (select id from staff_advances where description = 'Kasbon uji')`));
  await del(() => db.delete(staffAdvances).where(eq(staffAdvances.description, "Kasbon uji")));
  await del(() => db.delete(commissions).where(inArray(commissions.staffId, ids.staff)));
  await del(() => db.delete(cashTransactions).where(inArray(cashTransactions.accountId, ids.accounts)));
  await del(() => db.delete(cashCategories).where(inArray(cashCategories.id, ids.categories)));
  await del(() => db.delete(cashAccounts).where(inArray(cashAccounts.id, ids.accounts)));
  await del(() => db.delete(tickets).where(like(tickets.code, "RPT-T-%")));
  await del(() => db.delete(workOrders).where(inArray(workOrders.id, ids.wos)));
  await del(() => db.delete(payments).where(like(payments.code, "KW-RPT-%")));
  await del(() => db.delete(subscriptions).where(inArray(subscriptions.id, ids.subs)));
  await del(() => db.delete(customers).where(inArray(customers.id, ids.customers)));
  await del(() => db.delete(staff).where(inArray(staff.id, ids.staff)));
  await del(() => db.delete(packages).where(inArray(packages.id, [p1, p2])));
  await del(() => db.delete(areas).where(eq(areas.id, areaId)));
});

const table = (body: any, key: string) => body.tables.find((t: any) => t.key === key);
const getReport = async (client: Client, id: string, extra = "") => j(client(`/api/reports/${id}?${FROM}&areaId=${areaId}${extra}`));
const row = (t: any, key: string, value: string) => t.rows.find((r: any) => r[key] === value);

describe("katalog dan akses", () => {
  it("owner dan admin melihat semua laporan; filter area dan paket tersedia", async () => {
    for (const c of [owner, admin]) {
      const cat = await j(c("/api/reports"));
      expect(cat.reports.map((r: any) => r.id)).toEqual(["revenue", "receivables", "customers", "operations", "finance", "inventory"]);
      expect(cat.options.areas.some((x: any) => x.id === areaId)).toBe(true);
      expect(cat.options.packages.some((x: any) => x.id === p1)).toBe(true);
      expect(cat.defaultPeriod.months).toHaveLength(6);
    }
  });

  it("kasir: pendapatan, piutang, pelanggan dan inventaris tanpa nilai stok; tanpa operasional dan keuangan", async () => {
    const cat = await j(kasir("/api/reports"));
    expect(cat.reports.map((r: any) => r.id)).toEqual(["revenue", "receivables", "customers", "inventory"]);
    const inv = cat.reports.find((r: any) => r.id === "inventory");
    expect(inv.tables.map((t: any) => t.key)).not.toContain("stockValue");
    const cust = cat.reports.find((r: any) => r.id === "customers");
    expect(cust.tables.map((t: any) => t.key)).toEqual(["growth", "retention", "statusByArea", "statusByOdp"]);
    expect((await kasir("/api/reports/finance")).status).toBe(403);
    expect((await kasir("/api/reports/operations")).status).toBe(403);
  });

  it("NOC: pendapatan & piutang terbuka (keputusan owner #101), keuangan/laba ditolak; teknisi tidak terlihat", async () => {
    const cat = await j(noc("/api/reports"));
    expect(cat.reports.map((r: any) => r.id)).toEqual(["revenue", "receivables", "customers", "operations", "inventory"]);
    for (const id of ["revenue", "receivables"]) expect((await noc(`/api/reports/${id}`)).status, id).toBe(200);
    expect((await noc("/api/reports/finance")).status).toBe(403);
    expect((await noc("/api/reports/revenue?table=byCashier")).status).toBe(200);
    expect((await noc("/api/reports/receivables?table=overdue")).status).toBe(200);
    const ops = cat.reports.find((r: any) => r.id === "operations");
    expect(ops.tables.map((t: any) => t.key)).not.toContain("technicians");
    const inv = cat.reports.find((r: any) => r.id === "inventory");
    expect(inv.tables.map((t: any) => t.key)).not.toContain("stockValue");
  });

  it("sales dan teknisi tidak punya laporan; tanpa login 401", async () => {
    for (const c of [sales, teknisi]) {
      const cat = await j(c("/api/reports"));
      expect(cat.reports).toEqual([]);
      expect(cat.options).toEqual({ areas: [], packages: [] });
      for (const id of ["revenue", "customers", "inventory"]) expect((await c(`/api/reports/${id}`)).status).toBe(403);
      expect((await c("/api/reports/revenue/export?format=xlsx")).status).toBe(403);
    }
    const { app } = await import("../src/app");
    expect((await app.request("/api/reports")).status).toBe(401);
    expect((await app.request("/api/reports/revenue")).status).toBe(401);
  });

  it("laporan tidak dikenal 404, parameter salah 400", async () => {
    expect((await owner("/api/reports/unknown")).status).toBe(404);
    expect((await owner("/api/reports/revenue?from=2019-13")).status).toBe(400);
    expect((await owner("/api/reports/revenue?from=2019-05&to=2019-04")).status).toBe(400);
    expect((await owner("/api/reports/revenue?from=2015-01&to=2019-03")).status).toBe(400);
    expect((await owner("/api/reports/revenue?asOf=2019-02-30")).status).toBe(400);
    expect((await owner("/api/reports/revenue?areaId=bukan-uuid")).status).toBe(400);
    expect((await owner("/api/reports/revenue?table=tidakAda")).status).toBe(404);
    expect((await owner("/api/reports/revenue?table=a-b")).status).toBe(400);
    expect((await owner("/api/reports/revenue?pageSize=1000")).status).toBe(400);
  });

  it("tabel tertentu yang tidak boleh dilihat peran: 403", async () => {
    expect((await kasir("/api/reports/inventory?table=stockValue")).status).toBe(403);
    expect((await noc("/api/reports/operations?table=technicians")).status).toBe(403);
    expect((await admin("/api/reports/inventory?table=stockValue")).status).toBe(200);
  });
});

describe("pendapatan", () => {
  it("pendapatan per bulan: batas bulan WIB, void dan di luar periode tidak dihitung", async () => {
    const body = await getReport(owner, "revenue");
    const m = table(body, "monthly");
    expect(m.rows.map((r: any) => [r.month, r.count, r.cash, r.transfer, r.gateway, r.total])).toEqual([
      ["Jan 2019", 0, 0, 0, 0, 0],
      ["Feb 2019", 2, 100_000, 200_000, 0, 300_000],
      ["Mar 2019", 1, 0, 0, 100_000, 100_000],
    ]);
    expect(m.totals).toMatchObject({ count: 3, total: 400_000 });
    expect(body.period).toMatchObject({ fromMonth: "2019-01", toMonth: "2019-03", from: "2019-01-01", to: "2019-03-31" });
    expect(body.kpis.find((k: any) => k.key === "revenueTotal").value).toBe(400_000);
    expect(body.kpis.find((k: any) => k.key === "collectionRate").value).toBe(57.1);
  });

  it("tingkat tertagih: dibayar vs jatuh tempo per bulan", async () => {
    const t = table(await getReport(owner, "revenue"), "collection");
    expect(t.rows.map((r: any) => [r.month, r.dueCount, r.due, r.paid, r.unpaid, r.rate])).toEqual([
      ["Jan 2019", 1, 200_000, 200_000, 0, 100],
      ["Feb 2019", 2, 300_000, 100_000, 200_000, 33.3],
      ["Mar 2019", 2, 200_000, 100_000, 100_000, 50],
    ]);
    expect(t.totals).toMatchObject({ dueCount: 5, due: 700_000, paid: 400_000, unpaid: 300_000, rate: 57.1 });
  });

  it("per paket, area, kasir dan filter paket", async () => {
    const body = await getReport(owner, "revenue");
    const pk = table(body, "byPackage");
    expect(pk.rows.map((r: any) => [r.name, r.count, r.total, r.share])).toEqual([
      ["Paket Uji RPT 1", 2, 200_000, 50],
      ["Paket Uji RPT 2", 1, 200_000, 50],
    ]);
    expect(row(pk, "name", "Paket Uji RPT 1")).toMatchObject({ cash: 100_000, gateway: 100_000, transfer: 0 });
    const ar = table(body, "byArea");
    expect(ar.rows).toHaveLength(1);
    expect(ar.rows[0]).toMatchObject({ name: "Area Uji RPT", count: 3, total: 400_000, share: 100 });
    const ca = table(body, "byCashier");
    expect(ca.rows.map((r: any) => [r.name, r.total])).toEqual([
      ["Kasir Uji RPT B", 200_000],
      ["Gateway (otomatis)", 100_000],
      ["Kasir Uji RPT A", 100_000],
    ]);
    const filtered = await getReport(owner, "revenue", `&packageId=${p1}`);
    expect(table(filtered, "monthly").totals.total).toBe(200_000);
    expect(table(filtered, "byPackage").rows.map((r: any) => r.name)).toEqual(["Paket Uji RPT 1"]);
  });

  it("pergerakan MRR: baru, churn, naik/turun paket, aktif kembali, isolir", async () => {
    const t = table(await getReport(owner, "revenue"), "mrrMovement");
    const pick = (r: any) => [r.newN, r.newAmount, r.churnN, r.churnAmount, r.upgradeN, r.upgradeAmount, r.downgradeN, r.downgradeAmount, r.reactivationN, r.reactivationAmount, r.isolatedN, r.isolatedAmount, r.net];
    expect(pick(t.rows[0])).toEqual([3, 500_000, 0, 0, 0, 0, 0, 0, 1, 100_000, 0, 0, 600_000]);
    expect(pick(t.rows[1])).toEqual([1, 100_000, 0, 0, 1, 100_000, 0, 0, 1, 200_000, 0, 0, 400_000]);
    expect(pick(t.rows[2])).toEqual([1, 100_000, 1, 200_000, 0, 0, 1, 100_000, 0, 0, 1, 100_000, -300_000]);
    expect(t.totals.net).toBe(700_000);
  });

  it("periode kosong tetap mengembalikan semua bulan dengan angka nol", async () => {
    const body = await j(owner(`/api/reports/revenue?from=2000-01&to=2000-02&areaId=${areaId}`));
    const m = table(body, "monthly");
    expect(m.rows).toHaveLength(2);
    expect(m.rows.every((r: any) => r.total === 0 && r.count === 0)).toBe(true);
    expect(table(body, "byPackage").rows).toEqual([]);
    expect(table(body, "collection").totals.rate).toBe(0);
  });
});

describe("piutang", () => {
  it("umur tunggakan satu periode per layanan", async () => {
    const body = await getReport(owner, "receivables");
    const t = table(body, "aging");
    expect(t.rows.map((r: any) => [r.bucket, r.count, r.active, r.isolated, r.amount])).toEqual([
      ["1–7 hari", 0, 0, 0, 0],
      ["8–30 hari", 1, 1, 0, 100_000],
      ["31–60 hari", 1, 1, 0, 200_000],
      ["61–90 hari", 0, 0, 0, 0],
      ["Lebih dari 90 hari", 1, 0, 1, 100_000],
    ]);
    expect(t.totals).toMatchObject({ count: 3, active: 2, isolated: 1, amount: 400_000 });
    expect(body.kpis.map((k: any) => [k.key, k.value])).toEqual([
      ["receivable", 400_000],
      ["overdueCount", 3],
      ["overdue30", 2],
      ["dismantleCandidates", 1],
    ]);
  });

  it("daftar tunggakan berhalaman dan filter paket", async () => {
    const p = await getReport(owner, "receivables", "&table=overdue&pageSize=2");
    const t = table(p, "overdue");
    expect(t.total).toBe(3);
    expect(t.page).toBe(1);
    expect(t.rows.map((r: any) => [r.code, r.days])).toEqual([["RPT3", 150], ["RPT2", 49]]);
    expect(t.rows[0]).toMatchObject({ status: "Isolir", bucket: "Lebih dari 90 hari", dueDate: "2018-11-01", amount: 100_000 });
    const p2page = table(await getReport(owner, "receivables", "&table=overdue&pageSize=2&page=2"), "overdue");
    expect(p2page.rows.map((r: any) => r.code)).toEqual(["RPT1"]);
    const onlyP2 = table(await getReport(owner, "receivables", `&table=overdue&packageId=${p2}`), "overdue");
    expect(onlyP2.rows.map((r: any) => r.code)).toEqual(["RPT2"]);
  });

  it("kandidat cabut: lewat batas masa isolir pada tanggal acuan", async () => {
    const t = table(await getReport(owner, "receivables", "&table=deadline"), "deadline");
    expect(t.total).toBe(1);
    expect(t.rows[0]).toMatchObject({ code: "RPT3", isolatedSince: "2018-11-02", deadline: "2019-02-02", daysOver: 57, dismantleWo: "Belum ada", amount: 100_000 });
    // tanggal acuan sebelum batas: belum jadi kandidat
    const early = await j(owner(`/api/reports/receivables?table=deadline&asOf=2019-02-02&areaId=${areaId}`));
    expect(table(early, "deadline").total).toBe(0);
  });

  it("kasir boleh melihat piutang; filter area tanpa data kosong", async () => {
    const body = await j(kasir(`/api/reports/receivables?asOf=2019-03-31&areaId=${areaId}`));
    expect(body.kpis[0].value).toBe(400_000);
    const empty = await j(owner(`/api/reports/receivables?asOf=2019-03-31&areaId=${crypto.randomUUID()}`));
    expect(table(empty, "aging").totals.count).toBe(0);
  });
});

describe("pelanggan", () => {
  it("pertumbuhan dan churn per bulan (WIB)", async () => {
    const t = table(await getReport(owner, "customers"), "growth");
    expect(t.rows.map((r: any) => [r.month, r.start, r.added, r.churned, r.net, r.end, r.churnRate])).toEqual([
      ["Jan 2019", 1, 3, 0, 3, 4, 0],
      ["Feb 2019", 4, 1, 0, 1, 5, 0],
      ["Mar 2019", 5, 1, 1, 0, 5, 20],
    ]);
  });

  it("retensi kohort PSB", async () => {
    const t = table(await getReport(owner, "customers"), "retention");
    expect(t.rows.map((r: any) => [r.cohort, r.size, r.stillActive, r.m1, r.m3, r.m6, r.m12])).toEqual([
      ["Jan 2019", 3, 2, 100, null, null, null],
      ["Feb 2019", 1, 1, 100, null, null, null],
      ["Mar 2019", 1, 1, null, null, null, null],
    ]);
  });

  it("status per area dan per ODP", async () => {
    const body = await getReport(owner, "customers");
    const a = table(body, "statusByArea");
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0]).toMatchObject({ area: "Area Uji RPT", active: 3, isolated: 1, pending: 1, suspended: 0, terminated: 1, fasum: 1, total: 7 });
    const o = table(body, "statusByOdp");
    expect(o.total).toBe(1);
    expect(o.rows[0]).toMatchObject({ code: "RPTX 1.1.1.1.1", active: 3, isolated: 1, pending: 1, terminated: 1, fasum: 1, total: 7 });
  });

  it("pemakaian PON dan port ODP", async () => {
    const body = await getReport(owner, "customers");
    const pon = table(body, "ponUtilization");
    expect(pon.rows).toHaveLength(1);
    expect(pon.rows[0]).toMatchObject({ area: "Area Uji RPT", pon: "1.1.1", used: 6 });
    expect(pon.rows[0].capacity).toBeGreaterThan(6);
    const odp = table(body, "odpUtilization");
    expect(odp.rows[0]).toMatchObject({ code: "RPTX 1.1.1.1.1", ports: 8, used: 6, free: 2, percent: 75 });
    // NOC melihat tabel jaringan, kasir tidak
    const kasirBody = await j(kasir(`/api/reports/customers?${FROM}&areaId=${areaId}`));
    expect(kasirBody.tables.map((t: any) => t.key)).toEqual(["growth", "retention", "statusByArea", "statusByOdp"]);
    const nocBody = await j(noc(`/api/reports/customers?${FROM}&areaId=${areaId}`));
    expect(nocBody.tables.map((t: any) => t.key)).toEqual(REPORT_CATALOG.customers.tables.map((t) => t.key));
  });
});

describe("operasional", () => {
  it("work order per jenis dan status", async () => {
    const t = table(await getReport(owner, "operations"), "woByType");
    expect(row(t, "type", "Pasang baru (PSB)")).toMatchObject({ closed: 2, draft: 0, total: 2 });
    expect(row(t, "type", "Gangguan")).toMatchObject({ in_progress: 1, cancelled: 1, total: 2 });
    expect(t.totals.total).toBe(4);
  });

  it("durasi rata-rata", async () => {
    const t = table(await getReport(owner, "operations"), "woDurations");
    expect(row(t, "type", "Pasang baru (PSB)")).toMatchObject({ closedN: 2, hoursToClose: 54, validatedN: 2, hoursToValidate: 18 });
    expect(row(t, "type", "Gangguan")).toMatchObject({ closedN: 0, hoursToClose: null });
    expect(t.totals).toMatchObject({ closedN: 2, hoursToClose: 54, hoursToValidate: 18 });
  });

  it("kinerja teknisi: WO selesai, revisi, kecepatan, tiket dan SLA (admin saja)", async () => {
    const t = table(await getReport(owner, "operations"), "technicians");
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]).toMatchObject({ name: "Teknisi Uji RPT 1", done: 2, revisions: 1, revisionRate: 33.3, hours: 34.5, resolved: 2, late: 1, slaMet: 50, ticketHours: 48 });
    const asNoc = await j(noc(`/api/reports/operations?${FROM}&areaId=${areaId}`));
    expect(asNoc.tables.map((x: any) => x.key)).not.toContain("technicians");
  });

  it("tiket per kategori dan pelanggaran SLA", async () => {
    const t = table(await getReport(owner, "operations"), "ticketsByCategory");
    expect(row(t, "category", "Internet mati")).toMatchObject({ total: 2, done: 2, breached: 1, slaMet: 50, hours: 48 });
    expect(row(t, "category", "Internet lambat")).toMatchObject({ total: 1, active: 1, breached: 1, slaMet: 0, hours: null });
    expect(row(t, "category", "Tagihan")).toMatchObject({ total: 1, cancelled: 1, breached: 0, slaMet: null });
    expect(t.totals).toMatchObject({ total: 4, active: 1, done: 2, cancelled: 1, breached: 2, slaMet: 33.3 });
  });

  it("MTTR alarm; tanpa data memberi catatan, bukan error", async () => {
    const t = table(await getReport(owner, "operations"), "alarmMttr");
    expect(row(t, "type", "offline")).toMatchObject({ total: 2, cleared: 2, open: 0, linked: 1, mttr: 45 });
    expect(row(t, "type", "los")).toMatchObject({ total: 1, cleared: 0, open: 1, mttr: null });
    const empty = table(await j(owner("/api/reports/operations?from=2000-01&to=2000-01")), "alarmMttr");
    expect(empty.rows).toEqual([]);
    expect(empty.note).toMatch(/Belum ada data alarm/);
  });
});

describe("keuangan", () => {
  it("arus kas per akun dengan saldo awal dan transfer terpisah", async () => {
    const t = table(await getReport(owner, "finance"), "cashByAccount");
    expect(row(t, "name", "Kas Uji RPT 1")).toMatchObject({ opening: 1_500_000, income: 300_000, expense: 150_000, transferIn: 0, transferOut: 80_000, closing: 1_570_000 });
    expect(row(t, "name", "Bank Uji RPT")).toMatchObject({ opening: 0, income: 200_000, expense: 0, transferIn: 80_000, transferOut: 0, closing: 280_000 });
  });

  it("arus kas per kategori dan laba rugi (kategori di luar laba rugi dan transfer dikecualikan)", async () => {
    const body = await getReport(owner, "finance");
    const c = table(body, "cashByCategory");
    expect(row(c, "name", "Kategori Masuk RPT")).toMatchObject({ scope: "Laba rugi", count: 2, income: 500_000, expense: 0 });
    expect(row(c, "name", "Kategori Prive RPT")).toMatchObject({ scope: "Di luar laba rugi", expense: 50_000 });
    const pl = table(body, "profitLoss");
    expect(row(pl, "name", "Kategori Masuk RPT")).toMatchObject({ group: "Pemasukan", amount: 500_000, share: 100 });
    expect(row(pl, "name", "Kategori Keluar RPT")).toMatchObject({ group: "Pengeluaran", amount: 100_000 });
    expect(row(pl, "name", "Kategori Prive RPT")).toBeUndefined();
    expect(pl.totals.amount).toBe(pl.rows.filter((r: any) => r.name === "Total pemasukan")[0].amount - pl.rows.filter((r: any) => r.name === "Total pengeluaran")[0].amount);
    const m = table(body, "profitLossMonthly");
    expect(m.rows.map((r: any) => [r.month, r.income, r.expense, r.profit, r.margin])).toEqual([
      ["Jan 2019", 300_000, 100_000, 200_000, 66.7],
      ["Feb 2019", 0, 0, 0, null],
      ["Mar 2019", 200_000, 0, 200_000, 100],
    ]);
    expect(m.totals).toMatchObject({ income: 500_000, expense: 100_000, profit: 400_000 });
  });

  it("komisi per pegawai dan kasbon berjalan", async () => {
    const body = await getReport(owner, "finance");
    const c = table(body, "commissions");
    expect(row(c, "name", "Teknisi Uji RPT 1")).toMatchObject({ accrued: 80_000, paid: 50_000, deducted: 10_000, cancelled: 20_000, outstanding: 30_000 });
    const a = table(body, "advances");
    expect(row(a, "name", "Teknisi Uji RPT 1")).toMatchObject({ count: 1, given: 200_000, repaid: 10_000, outstanding: 190_000, oldest: "2019-01-05" });
    expect(body.kpis.map((k: any) => k.key)).toEqual(["income", "expense", "profit", "advances", "balance"]);
  });

  it("kasir dan NOC tidak boleh membuka keuangan", async () => {
    expect((await kasir(`/api/reports/finance?${FROM}`)).status).toBe(403);
    expect((await noc(`/api/reports/finance?${FROM}`)).status).toBe(403);
    expect((await kasir(`/api/reports/finance/export?format=xlsx&${FROM}`)).status).toBe(403);
  });
});

describe("inventaris", () => {
  it("mutasi per barang: saldo awal, masuk, keluar, kembali, penyesuaian", async () => {
    const t = table(await getReport(owner, "inventory"), "movements");
    expect(row(t, "name", "Kabel Uji RPT")).toMatchObject({ opening: 1000, qin: 0, qout: 150, qreturn: 20, adjust: -10, closing: 860, unit: "m" });
    expect(row(t, "name", "Konektor Uji RPT")).toMatchObject({ opening: 0, qin: 50, qout: 5, closing: 45 });
  });

  it("nilai stok memakai harga penerimaan RAB; barang tanpa harga diberi catatan", async () => {
    const t = table(await getReport(owner, "inventory"), "stockValue");
    expect(row(t, "name", "Kabel Uji RPT")).toMatchObject({ qty: 860, unitPrice: 1500, value: 1_290_000 });
    expect(row(t, "name", "Konektor Uji RPT")).toMatchObject({ qty: 45, unitPrice: null, value: null });
    expect(t.note).toMatch(/belum punya riwayat harga/);
  });

  it("ONT per model dan status", async () => {
    const t = table(await getReport(owner, "inventory"), "onuByStatus");
    expect(row(t, "model", "ZTE UJI RPT")).toMatchObject({ stock: 2, installed: 1, faulty: 1, returned: 0, lost: 0, total: 4 });
  });

  it("material per jenis WO dan per WO", async () => {
    const body = await getReport(owner, "inventory");
    const ty = table(body, "materialsByType");
    expect(ty.rows.map((r: any) => [r.type, r.item, r.qout, r.qreturn, r.net])).toEqual([
      ["Pasang baru (PSB)", "Kabel Uji RPT", 150, 20, 130],
      ["Pasang baru (PSB)", "Konektor Uji RPT", 5, 0, 5],
    ]);
    const wo = table(body, "materialsByWo");
    expect(wo.total).toBe(3);
    expect(wo.rows.map((r: any) => [r.code, r.item, r.net])).toEqual([
      ["RPT-WO-1", "Kabel Uji RPT", 80],
      ["RPT-WO-2", "Kabel Uji RPT", 50],
      ["RPT-WO-2", "Konektor Uji RPT", 5],
    ]);
    const paged = table(await getReport(owner, "inventory", "&table=materialsByWo&pageSize=2&page=2"), "materialsByWo");
    expect(paged.rows).toHaveLength(1);
  });

  it("kasir melihat inventaris tanpa nilai stok dan tanpa kartu nilai stok", async () => {
    const body = await j(kasir(`/api/reports/inventory?${FROM}`));
    expect(body.tables.map((t: any) => t.key)).toEqual(["movements", "onuByStatus", "materialsByType", "materialsByWo"]);
    expect(body.kpis.map((k: any) => k.key)).not.toContain("stockValue");
    const adminBody = await j(admin(`/api/reports/inventory?${FROM}`));
    expect(adminBody.kpis.map((k: any) => k.key)).toContain("stockValue");
  });
});

describe("semua laporan dan tabel dapat dibuka", () => {
  it("owner: setiap laporan dan tabel berjalan dengan dan tanpa filter", async () => {
    for (const id of Object.keys(REPORT_CATALOG)) {
      for (const qs of [`${FROM}`, `${FROM}&areaId=${areaId}&packageId=${p1}`, ""]) {
        const res = await owner(`/api/reports/${id}?${qs}`);
        expect(res.status, `${id} ?${qs}: ${await res.clone().text()}`).toBe(200);
        const body: any = await res.json();
        expect(body.tables.map((t: any) => t.key)).toEqual(REPORT_CATALOG[id as keyof typeof REPORT_CATALOG].tables.map((t) => t.key));
        for (const t of body.tables) {
          expect(t.columns.length).toBeGreaterThan(0);
          for (const r of t.rows) expect(Object.keys(r).every((k) => t.columns.some((c: any) => c.key === k))).toBe(true);
        }
      }
    }
  });
});

describe("ekspor", () => {
  it("CSV: satu tabel, BOM, pemisah titik koma, nama berkas dan header", async () => {
    const res = await owner(`/api/reports/revenue/export?format=csv&table=monthly&${FROM}&areaId=${areaId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="laporan-revenue-monthly-2019-01_2019-03.csv"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM UTF-8 supaya Excel membaca UTF-8
    const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).trimEnd().split("\r\n").map((l) => l.replace(/^\uFEFF/, ""));
    expect(lines[0]).toBe("Bulan;Jumlah pembayaran;Tunai;Transfer;Gateway;Total");
    expect(lines[2]).toBe("Feb 2019;2;100000;200000;0;300000");
    expect(lines.at(-1)).toBe("Total;3;100000;200000;100000;400000");
  });

  it("CSV tanpa parameter table ditolak; tabel di luar akses 403", async () => {
    expect((await owner(`/api/reports/revenue/export?format=csv&${FROM}`)).status).toBe(400);
    expect((await owner(`/api/reports/revenue/export?${FROM}`)).status).toBe(400);
    expect((await owner(`/api/reports/revenue/export?format=pdf&table=monthly`)).status).toBe(400);
    expect((await kasir(`/api/reports/inventory/export?format=csv&table=stockValue&${FROM}`)).status).toBe(403);
    // NOC boleh mengunduh laporan pendapatan/piutang (keputusan owner #101) tetapi tidak laporan keuangan
    expect((await noc(`/api/reports/revenue/export?format=csv&table=monthly&${FROM}`)).status).toBe(200);
    expect((await noc(`/api/reports/receivables/export?format=csv&table=aging`)).status).toBe(200);
    expect((await noc(`/api/reports/finance/export?format=csv&table=profitLoss&${FROM}`)).status).toBe(403);
  });

  it("CSV menetralkan sel berawalan rumus", async () => {
    // nama area diawali "=" dikirim sebagai teks di CSV; dipakai nama paket uji
    await db.update(packages).set({ name: "=Paket Uji RPT 2" }).where(eq(packages.id, p2));
    try {
      const text = await (await owner(`/api/reports/revenue/export?format=csv&table=byPackage&${FROM}&areaId=${areaId}`)).text();
      expect(text).toContain("'=Paket Uji RPT 2");
      expect(text).not.toMatch(/(^|;|\r\n)=Paket/);
    } finally {
      await db.update(packages).set({ name: "Paket Uji RPT 2" }).where(eq(packages.id, p2));
    }
  });

  it("XLSX semua tabel: satu sheet per tabel yang boleh dilihat peran, angka asli", async () => {
    const res = await owner(`/api/reports/revenue/export?format=xlsx&${FROM}&areaId=${areaId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="laporan-revenue-2019-01_2019-03.xlsx"');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe("PK");
    const files = unzipSync(bytes);
    const wb = strFromU8(files["xl/workbook.xml"]!);
    expect([...wb.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1])).toEqual([
      "Pendapatan per bulan",
      "Tingkat tertagih per bulan",
      "Per paket",
      "Per area",
      "Per kasir",
      "Pergerakan MRR",
    ]);
    expect(strFromU8(files["xl/worksheets/sheet1.xml"]!)).toContain("<v>400000</v>");
  });

  it("XLSX satu tabel dan pembatasan per peran (kasir tanpa tabel uang laba)", async () => {
    const one = await owner(`/api/reports/finance/export?format=xlsx&table=profitLoss&${FROM}`);
    expect(one.headers.get("content-disposition")).toBe('attachment; filename="laporan-finance-profitLoss-2019-01_2019-03.xlsx"');
    const inv = await kasir(`/api/reports/inventory/export?format=xlsx&${FROM}`);
    expect(inv.status).toBe(200);
    const wb = strFromU8(unzipSync(new Uint8Array(await inv.arrayBuffer()))["xl/workbook.xml"]!);
    expect(wb).not.toContain("Nilai stok");
    expect(wb).toContain("Mutasi per barang");
  });

  it("laporan per tanggal memakai tanggal acuan pada nama berkas", async () => {
    const res = await owner(`/api/reports/receivables/export?format=csv&table=aging&asOf=2019-03-31&areaId=${areaId}`);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="laporan-receivables-aging-2019-03-31_2019-03-31.csv"');
  });

  it("setiap ekspor tercatat di audit log dengan pelaku, format, tabel dan filter", async () => {
    const [before] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(eq(auditLogs.action, "report.export"));
    const res = await admin(`/api/reports/customers/export?format=csv&table=growth&${FROM}&areaId=${areaId}`);
    expect(res.status).toBe(200);
    const [after] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(eq(auditLogs.action, "report.export"));
    expect(after!.n).toBe(before!.n + 1);
    const [last] = await db.select().from(auditLogs).where(eq(auditLogs.action, "report.export")).orderBy(sql`id desc`).limit(1);
    expect(last).toMatchObject({ entityType: "report", entityId: "customers", actorLabel: expect.stringContaining("admin") });
    expect(last!.after).toMatchObject({ format: "csv", tables: [{ key: "growth", rows: 3, total: 3 }], period: { from: "2019-01", to: "2019-03" }, filters: { areaId, packageId: null } });
    // ekspor yang ditolak tidak tercatat
    const [denied] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(eq(auditLogs.action, "report.export"));
    await kasir(`/api/reports/finance/export?format=xlsx&${FROM}`);
    const [denied2] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLogs).where(eq(auditLogs.action, "report.export"));
    expect(denied2!.n).toBe(denied!.n);
  });

  it("ekspor periode kosong tetap berkas sah", async () => {
    const res = await owner(`/api/reports/revenue/export?format=csv&table=byPackage&from=2000-01&to=2000-01&areaId=${areaId}`);
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines).toHaveLength(2); // judul + total nol
    expect(lines[1]!.startsWith("Total;0;")).toBe(true);
  });
});
