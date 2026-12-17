/**
 * Uji dashboard (GET /api/dashboard): kebenaran agregat dengan data fiktif, batas bulan Asia/Jakarta
 * (deret dikunci ke 2026-01..2026-03 lewat ?until=2026-03), pembayaran void tidak dihitung, FASUM
 * tidak masuk MRR, dan RBAC per bagian. Tabel dibersihkan dari data uji di akhir; angka dibandingkan
 * sebagai selisih terhadap keadaan sebelum fixture supaya tidak bergantung pada data berkas uji lain.
 */
import { addDays, todayLocal } from "@omvi/core";
import { eq, inArray } from "@omvi/db";
import {
  areas,
  cashAccounts,
  cashTransactions,
  customers,
  odpPorts,
  odps,
  olts,
  packages,
  payments,
  ponPorts,
  rkPorts,
  rks,
  staff,
  subscriptions,
  workOrderAssignees,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const URL = "/api/dashboard?months=3&until=2026-03";

let owner: Client, admin: Client, kasir: Client, noc: Client, sales: Client, teknisi: Client;
let before: any;
let after: any;
let p1: string;
let p2: string;
let areaId: string;
let accountId: string;
let staffId: string;
const customerIds: string[] = [];
const subIds: string[] = [];
const woIds: string[] = [];
let oltId: string;
let rkId: string;
let odpId: string;
let n = 0;

async function makeSub(over: Partial<typeof subscriptions.$inferInsert> & { packageId: string }) {
  n++;
  const [c] = await db
    .insert(customers)
    .values({ code: `DSH${Date.now() % 100000}${n}`, name: `Pelanggan Contoh DSH ${n}`, phone: `0812-0000-70${String(n).padStart(2, "0")}` })
    .returning();
  customerIds.push(c!.id);
  const [s] = await db
    .insert(subscriptions)
    .values({ customerId: c!.id, pppoeUsername: `dsh-uji-${Date.now() % 100000}-${n}`, ...over })
    .returning();
  subIds.push(s!.id);
  return { customerId: c!.id, id: s!.id };
}

async function pay(customerId: string, subscriptionId: string, amount: number, method: "cash" | "transfer" | "gateway", paidAt: string, voided = false) {
  n++;
  await db.insert(payments).values({
    code: `KW-DSH-${Date.now() % 100000}-${n}`,
    customerId,
    subscriptionId,
    amount,
    method,
    source: "cashier",
    paidAt: new Date(paidAt),
    ...(voided ? { voidedAt: new Date("2026-03-20T00:00:00Z"), voidReason: "uji" } : {}),
  });
}

beforeAll(async () => {
  [owner, admin, kasir, noc, sales, teknisi] = await Promise.all([
    loginAs("dsh-owner@test.local", ["owner"]),
    loginAs("dsh-admin@test.local", ["admin"]),
    loginAs("dsh-kasir@test.local", ["kasir"]),
    loginAs("dsh-noc@test.local", ["noc"]),
    loginAs("dsh-sales@test.local", ["sales"]),
    loginAs("dsh-teknisi@test.local", ["teknisi"]),
  ]);
  before = await j(owner(URL));

  const [a] = await db.insert(packages).values({ name: "Paket Uji DSH 10", speedMbps: 10, price: 100_000, mikrotikProfile: "UJI-DSH-10" }).returning();
  const [b] = await db.insert(packages).values({ name: "Paket Uji DSH 20", speedMbps: 20, price: 200_000, mikrotikProfile: "UJI-DSH-20" }).returning();
  p1 = a!.id;
  p2 = b!.id;

  // Topologi minimal: 1 OLT, 1 PON, 1 area, 1 RK, 1 ODP (8 port)
  const [olt] = await db.insert(olts).values({ name: `OLT Uji DSH ${Date.now() % 100000}` }).returning();
  oltId = olt!.id;
  const [pon] = await db.insert(ponPorts).values({ oltId, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: `Area Uji DSH ${Date.now() % 100000}`, shortCode: `D${Date.now() % 10000}`, ponPortId: pon!.id }).returning();
  areaId = area!.id;
  const [rk] = await db.insert(rks).values({ areaId, rkNo: 1, code: `DSH-${Date.now() % 100000}.1` }).returning();
  rkId = rk!.id;
  const [rkPort] = await db.insert(rkPorts).values({ rkId: rk!.id, portNo: 1 }).returning();
  const [odp] = await db.insert(odps).values({ rkPortId: rkPort!.id, code: `DSH-${Date.now() % 100000}.1.1` }).returning();
  odpId = odp!.id;
  const ports = await db.insert(odpPorts).values(Array.from({ length: 8 }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 }))).returning();

  const today = todayLocal();
  // Aktif non-FASUM: s1 (P1, jatuh tempo 10 hari lalu), s8 (P1, belum jatuh tempo), s9 (P2, kemarin)
  const s1 = await makeSub({ packageId: p1, status: "active", psbDate: "2026-03-01", nextDueDate: addDays(today, -10), odpPortId: ports[0]!.id });
  await makeSub({ packageId: p1, status: "active", psbDate: "2025-06-01", nextDueDate: addDays(today, 5), odpPortId: ports[1]!.id });
  const s9 = await makeSub({ packageId: p2, status: "active", psbDate: "2025-06-02", nextDueDate: addDays(today, -1) });
  // FASUM aktif (tidak masuk MRR/PSB/tunggakan), isolir (tidak masuk MRR, masuk tunggakan 90+)
  await makeSub({ packageId: p1, status: "active", isFasum: true, psbDate: "2026-03-10", nextDueDate: addDays(today, -50) });
  await makeSub({ packageId: p2, status: "isolated", psbDate: "2025-01-01", nextDueDate: addDays(today, -100) });
  // Menunggu pasang, PSB akhir Februari (masuk Februari); PSB 1 April di luar deret
  await makeSub({ packageId: p1, status: "pending_install", psbDate: "2026-02-28" });
  await makeSub({ packageId: p1, status: "pending_install", psbDate: "2026-04-01" });
  // Berhenti: 1 Mar 00:30 WIB dan 31 Mar 23:59 WIB -> Maret; 1 Apr 00:01 WIB -> di luar deret
  await makeSub({ packageId: p1, status: "terminated", psbDate: "2025-01-01", terminatedAt: new Date("2026-02-28T17:30:00Z") });
  await makeSub({ packageId: p1, status: "terminated", psbDate: "2025-01-01", terminatedAt: new Date("2026-03-31T16:59:00Z") });
  await makeSub({ packageId: p1, status: "terminated", psbDate: "2025-01-01", terminatedAt: new Date("2026-03-31T17:01:00Z") });

  // Pembayaran: batas bulan WIB, void, dan bulan di luar deret
  await pay(s1.customerId, s1.id, 100_000, "cash", "2026-02-28T16:59:00Z"); // 28 Feb 23:59 WIB -> Februari
  await pay(s1.customerId, s1.id, 150_000, "transfer", "2026-02-28T17:00:00Z"); // 1 Mar 00:00 WIB -> Maret
  await pay(s9.customerId, s9.id, 50_000, "gateway", "2026-03-31T16:59:59Z"); // 31 Mar 23:59:59 WIB -> Maret
  await pay(s9.customerId, s9.id, 70_000, "cash", "2026-03-31T17:00:00Z"); // 1 Apr 00:00 WIB -> di luar deret
  await pay(s9.customerId, s9.id, 999_000, "cash", "2026-03-15T03:00:00Z", true); // void -> tidak dihitung

  // Kas: saldo & laba kas (transfer antar akun tidak dihitung)
  const [acc] = await db.insert(cashAccounts).values({ name: `Kas Uji DSH ${Date.now() % 100000}`, type: "cash", openingBalance: 1_000_000 }).returning();
  accountId = acc!.id;
  await db.insert(cashTransactions).values([
    { accountId, direction: "in", amount: 100_000, txDate: "2026-03-05", description: "Uji masuk" },
    { accountId, direction: "out", amount: 30_000, txDate: "2026-03-06", description: "Uji keluar" },
    { accountId, direction: "in", amount: 500_000, txDate: "2026-03-07", description: "Uji transfer", transferGroupId: crypto.randomUUID() },
  ]);

  // Teknisi: 1 WO validated (6 jam), 1 closed (4 jam), 1 draft (tidak dihitung)
  const [st] = await db.insert(staff).values({ name: "Teknisi Contoh DSH" }).returning();
  staffId = st!.id;
  const mkWo = async (status: "validated" | "closed" | "draft", fields: Partial<typeof workOrders.$inferInsert>, assignedAt?: string) => {
    n++;
    const [wo] = await db.insert(workOrders).values({ code: `WO-DSH-${Date.now() % 100000}-${n}`, type: "psb", title: "WO uji DSH", status, ...fields }).returning();
    woIds.push(wo!.id);
    await db.insert(workOrderAssignees).values({ workOrderId: wo!.id, staffId });
    if (assignedAt) await db.insert(workOrderEvents).values({ workOrderId: wo!.id, toStatus: "assigned", at: new Date(assignedAt) });
  };
  await mkWo("validated", { submittedAt: new Date("2026-03-09T09:00:00Z"), validatedAt: new Date("2026-03-10T03:00:00Z") }, "2026-03-09T03:00:00Z");
  await mkWo("closed", { submittedAt: new Date("2026-02-19T07:00:00Z"), closedAt: new Date("2026-02-20T03:00:00Z") }, "2026-02-19T03:00:00Z");
  await mkWo("draft", { submittedAt: new Date("2026-03-09T09:00:00Z") }, "2026-03-09T03:00:00Z");

  after = await j(owner(URL));
});

afterAll(async () => {
  try {
    await db.delete(workOrders).where(inArray(workOrders.id, woIds));
    await db.delete(staff).where(eq(staff.id, staffId));
    await db.delete(cashTransactions).where(eq(cashTransactions.accountId, accountId));
    await db.delete(cashAccounts).where(eq(cashAccounts.id, accountId));
    await db.delete(payments).where(inArray(payments.customerId, customerIds));
    await db.delete(subscriptions).where(inArray(subscriptions.id, subIds));
    await db.delete(customers).where(inArray(customers.id, customerIds));
    await db.delete(packages).where(inArray(packages.id, [p1, p2]));
    await db.delete(odps).where(eq(odps.id, odpId)); // port ODP ikut terhapus (cascade)
    await db.delete(rks).where(eq(rks.id, rkId)); // port RK ikut terhapus (cascade)
    await db.delete(areas).where(eq(areas.id, areaId));
    await db.delete(ponPorts).where(eq(ponPorts.oltId, oltId));
    await db.delete(olts).where(eq(olts.id, oltId));
  } finally {
    await pool.end();
  }
});

describe("deret & agregat (owner)", () => {
  it("deret bulan terkunci ke until", () => {
    expect(after.months).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(after.timezone).toBe("Asia/Jakarta");
    expect(Object.values(after.access).every(Boolean)).toBe(true);
  });

  it("pelanggan per status: FASUM terpisah dari status lain", () => {
    const d = (k: string) => after.business.subscriptions[k] - before.business.subscriptions[k];
    expect(d("active")).toBe(3); // FASUM aktif tidak dihitung sebagai aktif
    expect(d("fasum")).toBe(1);
    expect(d("isolated")).toBe(1);
    expect(d("pendingInstall")).toBe(2);
    expect(d("terminated")).toBe(3);
  });

  it("PSB per bulan memakai tanggal PSB dan mengecualikan FASUM", () => {
    const d = after.business.psbPerMonth.map((v: number, i: number) => v - before.business.psbPerMonth[i]);
    expect(d).toEqual([0, 1, 1]); // 28 Feb -> Februari; 1 Mar -> Maret; FASUM 10 Mar & 1 Apr tidak masuk
  });

  it("churn per bulan mengikuti batas bulan Asia/Jakarta", () => {
    const d = after.business.churnPerMonth.map((v: number, i: number) => v - before.business.churnPerMonth[i]);
    expect(d).toEqual([0, 0, 2]); // 1 Mar 00:30 WIB dan 31 Mar 23:59 WIB; 1 Apr 00:01 WIB di luar
    const growth = after.business.netGrowthPerMonth.map((v: number, i: number) => v - before.business.netGrowthPerMonth[i]);
    expect(growth).toEqual([0, 1, -1]);
  });

  it("MRR hanya layanan aktif non-FASUM, per paket", () => {
    const byPkg = (p: string) => after.revenue.mrr.byPackage.find((x: any) => x.packageId === p);
    expect(byPkg(p1)).toMatchObject({ subscriptions: 2, amount: 200_000, price: 100_000 });
    expect(byPkg(p2)).toMatchObject({ subscriptions: 1, amount: 200_000 }); // yang isolir tidak dihitung
    expect(after.revenue.mrr.total - before.revenue.mrr.total).toBe(400_000);
    expect(after.revenue.mrr.subscriptions - before.revenue.mrr.subscriptions).toBe(3);
  });

  it("pendapatan per bulan: batas WIB, void dikecualikan, per metode", () => {
    const d = (a: number[], b: number[]) => a.map((v, i) => v - b[i]!);
    expect(d(after.revenue.revenuePerMonth, before.revenue.revenuePerMonth)).toEqual([0, 100_000, 200_000]);
    expect(d(after.revenue.revenueByMethod.cash, before.revenue.revenueByMethod.cash)).toEqual([0, 100_000, 0]);
    expect(d(after.revenue.revenueByMethod.transfer, before.revenue.revenueByMethod.transfer)).toEqual([0, 0, 150_000]);
    expect(d(after.revenue.revenueByMethod.gateway, before.revenue.revenueByMethod.gateway)).toEqual([0, 0, 50_000]);
    expect(d(after.revenue.paymentCountPerMonth, before.revenue.paymentCountPerMonth)).toEqual([0, 1, 2]);
  });

  it("tunggakan: aktif + isolir non-FASUM yang lewat jatuh tempo, per umur", () => {
    expect(after.revenue.overdue.count - before.revenue.overdue.count).toBe(3);
    expect(after.revenue.overdue.amount - before.revenue.overdue.amount).toBe(500_000);
    const bucket = (r: any, k: string) => r.revenue.overdue.buckets.find((b: any) => b.key === k);
    expect(bucket(after, "8-30").count - bucket(before, "8-30").count).toBe(1);
    expect(bucket(after, "1-7").count - bucket(before, "1-7").count).toBe(1);
    expect(bucket(after, "90+").count - bucket(before, "90+").count).toBe(1);
  });

  it("saldo kas & laba kas (transfer tidak dihitung)", () => {
    const acc = after.cash.accounts.find((a: any) => a.id === accountId);
    expect(acc.balance).toBe(1_000_000 + 100_000 - 30_000 + 500_000);
    expect(after.cash.profitPerMonth[2] - before.cash.profitPerMonth[2]).toBe(70_000);
    expect(after.cash.incomePerMonth[2] - before.cash.incomePerMonth[2]).toBe(100_000);
    expect(after.cash.expensePerMonth[2] - before.cash.expensePerMonth[2]).toBe(30_000);
  });

  it("kinerja teknisi: validated/closed per bulan dan rata-rata jam penugasan -> submit", async () => {
    const t = after.technicians.items.find((x: any) => x.staffId === staffId);
    expect(t.perMonth).toEqual([0, 1, 1]);
    expect(t.total).toBe(2);
    expect(t.avgHoursToSubmit).toBe(5);
  });

  it("utilisasi PON dan pengisian ODP", () => {
    const pon = after.network.pon.find((p: any) => p.areaId === areaId);
    expect(pon).toMatchObject({ used: 2, capacity: 128, portCode: "1.1.1" });
    expect(pon.percent).toBe(1.6);
    expect(after.network.odp.total - before.network.odp.total).toBe(1);
    expect(after.network.odp.usedPorts - before.network.odp.usedPorts).toBe(2);
    expect(after.network.odp.totalPorts - before.network.odp.totalPorts).toBe(8);
  });

  it("parameter tidak valid ditolak", async () => {
    expect((await owner("/api/dashboard?months=0")).status).toBe(400);
    expect((await owner("/api/dashboard?months=99")).status).toBe(400);
    expect((await owner("/api/dashboard?until=2026-13")).status).toBe(400);
    expect((await owner("/api/dashboard?until=2026-3'; drop table payments;--")).status).toBe(400);
  });

  it("tanpa parameter: 12 bulan berakhir di bulan berjalan", async () => {
    const d = await j(owner("/api/dashboard"));
    expect(d.months).toHaveLength(12);
    expect(d.months.at(-1)).toBe(todayLocal().slice(0, 7));
  });
});

describe("RBAC dashboard", () => {
  it("tanpa login 401", async () => {
    const res = await (await import("../src/app")).app.request("/api/dashboard");
    expect(res.status).toBe(401);
  });

  it("admin melihat semuanya", async () => {
    const d = await j(admin(URL));
    expect(Object.values(d.access).every(Boolean)).toBe(true);
    expect(d.cash).not.toBeNull();
    expect(d.technicians).not.toBeNull();
  });

  it("kasir: pendapatan & pelanggan, tanpa saldo kas/laba/teknisi/jaringan", async () => {
    const d = await j(kasir(URL));
    expect(d.access).toEqual({ business: true, revenue: true, cash: false, technicians: false, network: false });
    expect(d.business).not.toBeNull();
    expect(d.revenue.mrr).toBeDefined();
    expect(d.cash).toBeNull();
    expect(d.technicians).toBeNull();
    expect(d.network).toBeNull();
    expect(JSON.stringify(d)).not.toContain(accountId);
  });

  it("noc: jaringan + hitungan pelanggan + MRR/tunggakan (keputusan owner #101), tanpa kas dan laba", async () => {
    const d = await j(noc(URL));
    expect(d.access).toEqual({ business: true, revenue: true, cash: false, technicians: false, network: true });
    expect(d.network.pon.length).toBeGreaterThan(0);
    expect(d.revenue).not.toBeNull();
    expect(d.revenue.mrr).toBeDefined();
    expect(d.revenue.overdue).toBeDefined();
    expect(d.cash).toBeNull();
    expect(d.technicians).toBeNull();
    expect(JSON.stringify(d)).not.toContain(accountId);
  });

  it("sales: hitungan saja; teknisi: kosong", async () => {
    const s = await j(sales(URL));
    expect(s.access).toEqual({ business: true, revenue: false, cash: false, technicians: false, network: false });
    expect(s.revenue).toBeNull();
    const t = await j(teknisi(URL));
    expect(Object.values(t.access).some(Boolean)).toBe(false);
    expect(t.business).toBeNull();
    expect(t.network).toBeNull();
  });
});
