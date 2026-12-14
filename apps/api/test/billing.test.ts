/**
 * Uji API Penagihan: daftar kandidat isolir / reminder / kandidat cabut, riwayat job, "Jalankan
 * sekarang" (antrean memori, tanpa Valkey), RBAC, validasi, dan pengaturan billing_jobs.
 * Data fiktif: email *@test.local, "Pelanggan Contoh", nomor 0812-0000-xxxx. Hasil dicocokkan per ID
 * fixture (bukan jumlah total) supaya tidak terpengaruh data tes lain di database uji.
 */
import { addDays, reminderDedupeKey, todayLocal } from "@omvi/core";
import { eq, inArray } from "@omvi/db";
import { auditLogs, customers, jobRuns, messageOutbox, packages, settings, subscriptions, workOrderEvents, workOrders } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { createMemoryBillingTransport, setBillingJobTransport, type MemoryBillingTransport } from "../src/services/billing-jobs";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const TODAY = todayLocal();

let owner: Client, superAdmin: Client, admin: Client, kasir: Client, noc: Client, teknisi: Client, sales: Client;
let transport: MemoryBillingTransport;
const created = { subs: [] as string[], customers: [] as string[], packages: [] as string[], runs: [] as string[] };
let seq = 0;

interface SubInput {
  status?: (typeof subscriptions.$inferInsert)["status"];
  isFasum?: boolean;
  nextDueDate?: string | null;
  isolatedSince?: string | null;
  deferredUntil?: string | null;
  deferReason?: string | null;
  phone?: string | null;
  price?: number;
}

async function addSub(o: SubInput = {}) {
  const tag = `${Date.now() % 1_000_000}${++seq}`;
  const [pkg] = await db
    .insert(packages)
    .values({ name: `Paket Tagih ${tag}`, speedMbps: 10, price: o.price ?? 150_000, mikrotikProfile: `PAKET-${tag}` })
    .returning();
  created.packages.push(pkg!.id);
  const phone = o.phone === undefined ? `08120000${String(seq).padStart(4, "0")}` : o.phone;
  const [customer] = await db.insert(customers).values({ code: `TGH${tag}`, name: `Pelanggan Contoh ${tag}`, phone }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: o.status ?? "active",
      isFasum: o.isFasum ?? false,
      nextDueDate: o.nextDueDate === undefined ? addDays(TODAY, -5) : o.nextDueDate,
      isolatedSince: o.isolatedSince ?? null,
      isolationDeferredUntil: o.deferredUntil ?? null,
      isolationDeferReason: o.deferReason ?? null,
      pppoeUsername: `tgh-${tag}`,
    })
    .returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer!, pkg: pkg! };
}

async function putSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

beforeAll(async () => {
  transport = createMemoryBillingTransport();
  setBillingJobTransport(transport);
  owner = await loginAs("tagih-owner@test.local", ["owner"]);
  superAdmin = await loginAs("tagih-super@test.local", ["super_admin"]);
  admin = await loginAs("tagih-admin@test.local", ["admin"]);
  kasir = await loginAs("tagih-kasir@test.local", ["kasir"]);
  noc = await loginAs("tagih-noc@test.local", ["noc"]);
  teknisi = await loginAs("tagih-teknisi@test.local", ["teknisi"]);
  sales = await loginAs("tagih-sales@test.local", ["sales"]);
});

afterAll(async () => {
  setBillingJobTransport(null);
  if (created.subs.length) {
    const wos = await db.select({ id: workOrders.id }).from(workOrders).where(inArray(workOrders.subscriptionId, created.subs));
    if (wos.length) {
      await db.delete(workOrderEvents).where(inArray(workOrderEvents.workOrderId, wos.map((w) => w.id)));
      await db.delete(workOrders).where(inArray(workOrders.id, wos.map((w) => w.id)));
    }
    await db.delete(messageOutbox).where(inArray(messageOutbox.refId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  }
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  if (created.runs.length) await db.delete(jobRuns).where(inArray(jobRuns.id, created.runs));
  await db.delete(auditLogs).where(eq(auditLogs.action, "billing.run_now"));
  await pool.end();
});

const READ_PATHS = ["/api/billing/overview", "/api/billing/isolation-candidates", "/api/billing/reminders", "/api/billing/dismantle-candidates", "/api/billing/job-runs"];

describe("RBAC", () => {
  it("tanpa login 401", async () => {
    for (const p of READ_PATHS) expect((await app.request(p)).status, p).toBe(401);
    expect((await app.request("/api/billing/run", { method: "POST", body: "{}" })).status).toBe(401);
  });

  it("admin, kasir, super admin, dan owner boleh melihat; noc, teknisi, sales ditolak", async () => {
    for (const p of READ_PATHS) {
      for (const [name, who] of [["owner", owner], ["super_admin", superAdmin], ["admin", admin], ["kasir", kasir]] as const) {
        expect((await who(p)).status, `${name} ${p}`).toBe(200);
      }
      for (const [name, who] of [["noc", noc], ["teknisi", teknisi], ["sales", sales]] as const) {
        expect((await who(p)).status, `${name} ${p}`).toBe(403);
      }
    }
  });

  it("Jalankan sekarang: owner, super admin, admin boleh; kasir, noc, teknisi, sales ditolak", async () => {
    transport.jobs.length = 0;
    for (const [name, who] of [["kasir", kasir], ["noc", noc], ["teknisi", teknisi], ["sales", sales]] as const) {
      expect((await who("/api/billing/run", { method: "POST", body: { job: "all" } })).status, name).toBe(403);
    }
    expect(transport.jobs).toHaveLength(0);
    for (const [name, who] of [["owner", owner], ["super_admin", superAdmin], ["admin", admin]] as const) {
      expect((await who("/api/billing/run", { method: "POST", body: { job: "all" } })).status, name).toBe(202);
    }
    expect(transport.jobs).toHaveLength(3);
  });
});

describe("kandidat isolir", () => {
  it("memuat layanan aktif lewat jatuh tempo; fasum, ditunda, sudah isolir, dan belum jatuh tempo tidak ikut", async () => {
    const overdue = await addSub({ nextDueDate: addDays(TODAY, -5), price: 175_000 });
    const noPhone = await addSub({ nextDueDate: addDays(TODAY, -1), phone: null });
    const deferred = await addSub({ nextDueDate: addDays(TODAY, -9), deferredUntil: addDays(TODAY, 5), deferReason: "Minta bayar tanggal 25" });
    const expiredDeferral = await addSub({ nextDueDate: addDays(TODAY, -9), deferredUntil: addDays(TODAY, -1), deferReason: "Lama" });
    const fasum = await addSub({ nextDueDate: addDays(TODAY, -9), isFasum: true });
    const isolated = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -9), isolatedSince: addDays(TODAY, -3) });
    const future = await addSub({ nextDueDate: addDays(TODAY, 4) });

    const res = await j(admin("/api/billing/isolation-candidates"));
    expect(res.mode).toBe("manual");
    expect(res.today).toBe(TODAY);
    const ids = res.candidates.map((c: any) => c.subscriptionId);
    expect(ids).toEqual(expect.arrayContaining([overdue.sub.id, noPhone.sub.id, expiredDeferral.sub.id]));
    for (const s of [deferred, fasum, isolated, future]) expect(ids).not.toContain(s.sub.id);

    const row = res.candidates.find((c: any) => c.subscriptionId === overdue.sub.id);
    expect(row).toMatchObject({ customerCode: overdue.customer.code, packageName: overdue.pkg.name, price: 175_000, daysOverdue: 5, hasPhone: true });
    expect(res.candidates.find((c: any) => c.subscriptionId === noPhone.sub.id).hasPhone).toBe(false);
    // Nomor telepon tidak ikut dikirim
    expect(JSON.stringify(res)).not.toContain("08120000");

    const defRow = res.deferred.find((c: any) => c.subscriptionId === deferred.sub.id);
    expect(defRow).toMatchObject({ deferredUntil: addDays(TODAY, 5), deferReason: "Minta bayar tanggal 25" });
    expect(res.deferred.map((d: any) => d.subscriptionId)).not.toContain(expiredDeferral.sub.id);
  });

  it("toleransi hari dari pengaturan isolasi ikut menentukan kandidat", async () => {
    const a = await addSub({ nextDueDate: addDays(TODAY, -2) });
    const before = await j(admin("/api/billing/isolation-candidates"));
    expect(before.candidates.map((c: any) => c.subscriptionId)).toContain(a.sub.id);

    const [row] = await db.select().from(settings).where(eq(settings.key, "isolation"));
    try {
      const res = await owner("/api/settings/isolation", { method: "PUT", body: { ...(row!.value as object), graceDays: 5 } });
      expect(res.status).toBe(200);
      const after = await j(admin("/api/billing/isolation-candidates"));
      expect(after.graceDays).toBe(5);
      expect(after.candidates.map((c: any) => c.subscriptionId)).not.toContain(a.sub.id);
    } finally {
      await putSetting("isolation", row!.value);
    }
  });

  it("route daftar tidak mengubah layanan (hanya baca)", async () => {
    const a = await addSub({ nextDueDate: addDays(TODAY, -3) });
    await admin("/api/billing/isolation-candidates");
    await admin("/api/billing/overview");
    const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, a.sub.id));
    expect(row!.status).toBe("active");
  });

  it("isolir terpilih memakai alur manual yang ada (PATCH layanan) dan admin saja yang boleh", async () => {
    const a = await addSub({ nextDueDate: addDays(TODAY, -3) });
    expect((await kasir(`/api/subscriptions/${a.sub.id}`, { method: "PATCH", body: { status: "isolated", reason: "uji" } })).status).toBe(403);
    const ok = await admin(`/api/subscriptions/${a.sub.id}`, { method: "PATCH", body: { status: "isolated", reason: "uji" } });
    expect(ok.status).toBe(200);
    const list = await j(admin("/api/billing/isolation-candidates"));
    expect(list.candidates.map((c: any) => c.subscriptionId)).not.toContain(a.sub.id);
    const dismantle = await j(admin("/api/billing/dismantle-candidates"));
    expect(dismantle.isolatedTotal).toBeGreaterThanOrEqual(1);
  });

  it("tunda isolir (admin & kasir) memindahkan layanan ke daftar ditunda", async () => {
    const a = await addSub({ nextDueDate: addDays(TODAY, -3) });
    const res = await kasir(`/api/subscriptions/${a.sub.id}/isolation-deferral`, { method: "PUT", body: { until: addDays(TODAY, 7), reason: "Pelanggan minta waktu" } });
    expect(res.status).toBe(200);
    const list = await j(kasir("/api/billing/isolation-candidates"));
    expect(list.candidates.map((c: any) => c.subscriptionId)).not.toContain(a.sub.id);
    expect(list.deferred.map((c: any) => c.subscriptionId)).toContain(a.sub.id);
  });
});

describe("reminder hari ini", () => {
  it("memuat layanan yang jatuh tempo H-2 dan H-1 beserta status pesannya", async () => {
    const h2 = await addSub({ nextDueDate: addDays(TODAY, 2) });
    const h1 = await addSub({ nextDueDate: addDays(TODAY, 1) });
    const h3 = await addSub({ nextDueDate: addDays(TODAY, 3) });
    const noPhone = await addSub({ nextDueDate: addDays(TODAY, 2), phone: null });
    const fasum = await addSub({ nextDueDate: addDays(TODAY, 2), isFasum: true });
    const isolated = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, 2), isolatedSince: TODAY });

    // Pesan reminder H-2 sudah dibuat job (menunggu kirim manual)
    await db.insert(messageOutbox).values({
      templateKey: "REMINDER_H2",
      channel: "manual",
      toChatId: "6281200000001@c.us",
      toLabel: "Pelanggan Contoh",
      body: "Halo Pelanggan Contoh, tagihan jatuh tempo 2 hari lagi",
      status: "manual_pending",
      refType: "subscription",
      refId: h2.sub.id,
      dedupeKey: reminderDedupeKey(h2.sub.id, addDays(TODAY, 2), 2),
    });

    const res = await j(admin("/api/billing/reminders"));
    expect(res.offsetsDays).toEqual([2, 1]);
    const bySub = new Map<string, any>(res.items.map((i: any) => [i.subscriptionId, i]));
    expect(bySub.get(h2.sub.id)).toMatchObject({ offsetDays: 2, templateKey: "REMINDER_H2", hasPhone: true });
    expect(bySub.get(h2.sub.id).message).toMatchObject({ status: "manual_pending", templateKey: "REMINDER_H2" });
    expect(bySub.get(h2.sub.id).message.waMeLink).toContain("https://wa.me/6281200000001");
    expect(bySub.get(h1.sub.id)).toMatchObject({ offsetDays: 1, templateKey: "REMINDER_H1", message: null });
    expect(bySub.get(noPhone.sub.id)).toMatchObject({ hasPhone: false, message: null });
    for (const s of [h3, fasum, isolated]) expect(bySub.has(s.sub.id)).toBe(false);

    const overview = await j(admin("/api/billing/overview"));
    expect(overview.counts.remindersDue).toBeGreaterThanOrEqual(3);
    expect(overview.counts.remindersPending).toBeGreaterThanOrEqual(1);
    expect(overview.counts.remindersMissing).toBeGreaterThanOrEqual(2);
  });
});

describe("kandidat cabut & umur isolir", () => {
  it("kandidat cabut melewati batas bulan; umur isolir dikelompokkan < 6 / >= 6 bulan", async () => {
    const over6 = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -300), isolatedSince: addDays(TODAY, -240), price: 100_000 });
    const mid = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -150), isolatedSince: addDays(TODAY, -120), price: 150_000 });
    const fresh = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -20), isolatedSince: addDays(TODAY, -10), price: 200_000 });

    const before = await j(admin("/api/billing/dismantle-candidates"));
    expect(before.months).toBe(3);
    const ids = before.candidates.map((c: any) => c.subscriptionId);
    expect(ids).toEqual(expect.arrayContaining([over6.sub.id, mid.sub.id]));
    expect(ids).not.toContain(fresh.sub.id);
    const row = before.candidates.find((c: any) => c.subscriptionId === over6.sub.id);
    expect(row).toMatchObject({ isolatedSince: addDays(TODAY, -240), dismantleWo: null, price: 100_000 });
    expect(row.monthsIsolated).toBeGreaterThanOrEqual(7);
    expect(before.aging.groups.map((g: any) => g.group)).toEqual(["under_6_months", "over_6_months"]);
    const sum = (key: "count" | "outstanding") => before.aging.groups.reduce((s: number, g: any) => s + g[key], 0);
    expect(before.aging.total).toEqual({ count: sum("count"), outstanding: sum("outstanding") });
    expect(before.aging.groups[1].count).toBeGreaterThanOrEqual(1);
    expect(before.aging.groups[0].count).toBeGreaterThanOrEqual(2);
  });

  it("Buat WO Dismantle lewat layanan WO yang ada, lalu kandidat menampilkan kode WO-nya (tidak dibuat otomatis)", async () => {
    const a = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -200), isolatedSince: addDays(TODAY, -150) });
    expect((await kasir("/api/work-orders", { method: "POST", body: { type: "dismantle", payload: { subscriptionId: a.sub.id } } })).status).toBe(403);
    const res = await admin("/api/work-orders", { method: "POST", body: { type: "dismantle", payload: { subscriptionId: a.sub.id, reason: "Isolir melewati batas" } } });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201);
    const wo = (await res.json()) as any;
    const list = await j(admin("/api/billing/dismantle-candidates"));
    const row = list.candidates.find((c: any) => c.subscriptionId === a.sub.id);
    expect(row.dismantleWo).toEqual({ id: wo.id, code: wo.code });
    // Layanan tetap isolir: membuat WO tidak mengubah status
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, a.sub.id));
    expect(sub!.status).toBe("isolated");
  });

  it("batas bulan mengikuti pengaturan dismantleCandidateMonths", async () => {
    const a = await addSub({ status: "isolated", nextDueDate: addDays(TODAY, -150), isolatedSince: addDays(TODAY, -120) });
    const [row] = await db.select().from(settings).where(eq(settings.key, "billing_jobs"));
    try {
      const res = await owner("/api/settings/billing_jobs", { method: "PUT", body: { ...(row!.value as object), dismantleCandidateMonths: 12 } });
      expect(res.status).toBe(200);
      const list = await j(admin("/api/billing/dismantle-candidates"));
      expect(list.months).toBe(12);
      expect(list.candidates.map((c: any) => c.subscriptionId)).not.toContain(a.sub.id);
    } finally {
      await putSetting("billing_jobs", row!.value);
    }
  });
});

describe("riwayat job & Jalankan sekarang", () => {
  it("riwayat menampilkan job terbaru dulu dan jadwal dari pengaturan", async () => {
    const [older, newer] = await db
      .insert(jobRuns)
      .values([
        { name: "reminders", businessDate: "2020-01-02", trigger: "schedule", status: "success", startedAt: new Date("2020-01-02T02:00:00Z"), finishedAt: new Date("2020-01-02T02:00:05Z"), counts: { created: 3 } },
        { name: "isolation", businessDate: "2020-01-03", trigger: "schedule", status: "failed", startedAt: new Date("2020-01-03T00:10:00Z"), finishedAt: new Date("2020-01-03T00:10:01Z"), counts: {}, error: "gagal uji" },
      ])
      .returning();
    created.runs.push(older!.id, newer!.id);
    const res = await j(kasir("/api/billing/job-runs?limit=200"));
    expect(res.schedule).toMatchObject({ enabled: true, isolationRunAt: "00:10", remindersAt: "09:00" });
    const ids = res.items.map((r: any) => r.id);
    expect(ids.indexOf(newer!.id)).toBeLessThan(ids.indexOf(older!.id));
    expect(res.items.find((r: any) => r.id === newer!.id)).toMatchObject({ name: "isolation", status: "failed", error: "gagal uji", businessDate: "2020-01-03" });
    expect(res.items.find((r: any) => r.id === older!.id).counts).toEqual({ created: 3 });
  });

  it("limit tidak valid ditolak", async () => {
    expect((await admin("/api/billing/job-runs?limit=0")).status).toBe(400);
    expect((await admin("/api/billing/job-runs?limit=1000")).status).toBe(400);
  });

  it("Jalankan sekarang memasukkan job ke antrean dan mencatat audit", async () => {
    transport.jobs.length = 0;
    const res = await admin("/api/billing/run", { method: "POST", body: { job: "isolation" } });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: true, job: "isolation", businessDate: TODAY });
    expect(transport.jobs).toHaveLength(1);
    expect(transport.jobs[0]).toMatchObject({ job: "isolation", trigger: "manual" });
    expect(transport.jobs[0]!.requestedBy).toBeTruthy();
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.action, "billing.run_now"));
    expect(audit).toMatchObject({ entityType: "billing_job" });
  });

  it("tanpa body memakai semua job; nama job tidak dikenal ditolak", async () => {
    transport.jobs.length = 0;
    expect((await admin("/api/billing/run", { method: "POST", body: {} })).status).toBe(202);
    expect(transport.jobs[0]!.job).toBe("all");
    expect((await admin("/api/billing/run", { method: "POST", body: { job: "hapus" } })).status).toBe(400);
    expect(transport.jobs).toHaveLength(1);
  });

  it("antrean yang tidak terjangkau menjawab 503 tanpa audit", async () => {
    await db.delete(auditLogs).where(eq(auditLogs.action, "billing.run_now"));
    transport.failWith = "Valkey mati";
    try {
      const res = await admin("/api/billing/run", { method: "POST", body: { job: "reminders" } });
      expect(res.status).toBe(503);
      expect(((await res.json()) as any).error).toContain("Antrean job tidak terjangkau");
    } finally {
      transport.failWith = null;
    }
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "billing.run_now"))).toHaveLength(0);
  });
});

describe("pengaturan billing_jobs", () => {
  it("tersedia dengan nilai bawaan; hanya owner/super admin yang mengubah; validasi jam & bulan", async () => {
    const all = await j(admin("/api/settings"));
    expect(all.billing_jobs).toEqual({ enabled: true, isolationRunAt: "00:10", dismantleCandidateMonths: 3 });
    const body = { enabled: true, isolationRunAt: "00:30", dismantleCandidateMonths: 4 };
    expect((await admin("/api/settings/billing_jobs", { method: "PUT", body })).status).toBe(403);
    expect((await owner("/api/settings/billing_jobs", { method: "PUT", body: { ...body, isolationRunAt: "25:00" } })).status).toBeGreaterThanOrEqual(400);
    expect((await owner("/api/settings/billing_jobs", { method: "PUT", body: { ...body, dismantleCandidateMonths: 0 } })).status).toBeGreaterThanOrEqual(400);
    try {
      expect((await owner("/api/settings/billing_jobs", { method: "PUT", body })).status).toBe(200);
      expect((await j(admin("/api/billing/job-runs"))).schedule.isolationRunAt).toBe("00:30");
    } finally {
      await putSetting("billing_jobs", { enabled: true, isolationRunAt: "00:10", dismantleCandidateMonths: 3 });
    }
  });
});
