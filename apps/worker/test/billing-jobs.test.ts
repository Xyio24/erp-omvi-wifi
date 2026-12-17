/**
 * Job harian penagihan terhadap database uji <db>_worker_test dengan jam tetap (15 Des 2026, 10:00 WIB)
 * dan antrean jaringan palsu (memori). Tidak menyentuh Valkey, router, maupun WAHA. Data fiktif.
 */
import { randomUUID } from "node:crypto";
import { and, createDb, eq, inArray } from "@omvi/db";
import { auditLogs, customers, isolationEvents, jobRuns, messageOutbox, packages, settings, subscriptions } from "@omvi/db/schema";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBillingJobsProcessor, describeBillingReports, type BillingJobsProcessorOptions } from "../src/billing-jobs";
import type { NetworkEnqueue } from "../src/network-enqueue";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-billing-test" });

/** 15 Des 2026 10:00 WIB */
const NOW = new Date("2026-12-15T03:00:00Z");
const TODAY = "2026-12-15";

interface NetworkCall {
  action: string;
  subscriptionId: string;
  reason: string;
  actorUserId: string | null;
  /** Status layanan di database SAAT enqueue dipanggil (membuktikan transaksi sudah commit). */
  statusAtCall: string | undefined;
}
let networkCalls: NetworkCall[] = [];
let failNetwork = false;

const enqueueNetwork: NetworkEnqueue = async (req) => {
  const [row] = await db.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.id, req.subscriptionId));
  if (failNetwork) throw new Error("antrean palsu mati");
  networkCalls.push({ ...req, actorUserId: req.actorUserId ?? null, statusAtCall: row?.status });
};

function processor(over: Partial<BillingJobsProcessorOptions> = {}) {
  return createBillingJobsProcessor({ db, enqueueNetwork, waha: { configured: false, reason: "WAHA uji tidak dikonfigurasi" }, now: () => NOW, ...over });
}

async function putSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
async function useSettings(over: { mode?: "manual" | "auto"; graceDays?: number; enabled?: boolean; offsets?: number[]; months?: number } = {}) {
  await putSetting("isolation", { mode: over.mode ?? "manual", isolateProfile: "ISOLIR", graceDays: over.graceDays ?? 0, graceMonths: 3, runAt: "00:05" });
  await putSetting("billing_jobs", { enabled: over.enabled ?? true, isolationRunAt: "00:10", dismantleCandidateMonths: over.months ?? 3 });
  await putSetting("reminders", { offsetsDays: over.offsets ?? [2, 1], sendAt: "09:00" });
  await putSetting("whatsapp", { autoEnabled: false, minDelaySec: 8, maxDelaySec: 25, dailyLimit: 150 });
  await putSetting("company", { name: "OMVI NET Uji", bankInfo: "Bank Contoh 000-000-0000 a.n. Uji", phone: "", adminWhatsapp: "" });
}

const created = { subs: [] as string[], customers: [] as string[], packages: [] as string[] };
let seq = 0;

interface SubInput {
  status?: (typeof subscriptions.$inferInsert)["status"];
  isFasum?: boolean;
  nextDueDate?: string | null;
  isolatedSince?: string | null;
  deferredUntil?: string | null;
  phone?: string | null;
  price?: number;
}

async function addSub(o: SubInput = {}) {
  const n = ++seq;
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const [pkg] = await db
    .insert(packages)
    .values({ name: `Paket Uji ${tag}`, speedMbps: 10, price: o.price ?? 150_000, mikrotikProfile: `PAKET-${tag}` })
    .returning();
  created.packages.push(pkg!.id);
  const phone = o.phone === undefined ? `08120000${String(n).padStart(4, "0")}` : o.phone;
  const [customer] = await db.insert(customers).values({ code: `UJI${tag}`, name: "Pelanggan Contoh", phone, address: "Jl. Contoh No. 1" }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: o.status ?? "active",
      isFasum: o.isFasum ?? false,
      nextDueDate: o.nextDueDate === undefined ? "2026-12-10" : o.nextDueDate,
      isolatedSince: o.isolatedSince ?? null,
      isolationDeferredUntil: o.deferredUntil ?? null,
      pppoeUsername: `uji-${tag.toLowerCase()}`,
    })
    .returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer!, pkg: pkg! };
}

const statusOf = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
const outboxFor = (subId: string) => db.select().from(messageOutbox).where(eq(messageOutbox.refId, subId));

beforeEach(async () => {
  networkCalls = [];
  failNetwork = false;
  await db.delete(jobRuns);
  await useSettings();
});

afterEach(async () => {
  if (created.subs.length) {
    await db.delete(messageOutbox).where(inArray(messageOutbox.refId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  }
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  created.subs = [];
  created.customers = [];
  created.packages = [];
});

afterAll(async () => {
  await db.delete(jobRuns);
  await pool.end();
});

const schedule = (job: "isolation" | "reminders" | "deadline" | "all") => ({ job, trigger: "schedule" as const, requestedBy: null });
const manual = (job: "isolation" | "reminders" | "deadline" | "all") => ({ job, trigger: "manual" as const, requestedBy: null });

describe("isolir jatuh tempo", () => {
  it("mode manual (bawaan) tidak mengisolir apa pun, hanya menghitung kandidat", async () => {
    const a = await addSub();
    const [report] = await processor().run(schedule("isolation"));
    expect(report).toMatchObject({ job: "isolation", outcome: "success" });
    expect(report!.counts).toMatchObject({ candidates: 1, isolated: 0 });
    expect((await statusOf(a.sub.id)).status).toBe("active");
    expect(networkCalls).toEqual([]);
    expect(await outboxFor(a.sub.id)).toEqual([]);
    const [run] = await db.select().from(jobRuns);
    expect(run).toMatchObject({ name: "isolation", businessDate: TODAY, trigger: "schedule", status: "success" });
    expect(run!.finishedAt).not.toBeNull();
  });

  it("mode otomatis hanya mengisolir yang memenuhi syarat (tunda, fasum, toleransi, sudah isolir, belum jatuh tempo dilewati)", async () => {
    await useSettings({ mode: "auto", graceDays: 3 });
    const eligible = await addSub({ nextDueDate: "2026-12-10" }); // lewat 5 hari > toleransi 3
    const withinGrace = await addSub({ nextDueDate: "2026-12-13" }); // lewat 2 hari <= toleransi
    const deferred = await addSub({ nextDueDate: "2026-12-01", deferredUntil: "2026-12-20" });
    const expiredDeferral = await addSub({ nextDueDate: "2026-12-01", deferredUntil: "2026-12-14" }); // tunda sudah lewat
    const fasum = await addSub({ nextDueDate: "2026-12-01", isFasum: true });
    const already = await addSub({ status: "isolated", nextDueDate: "2026-12-01", isolatedSince: "2026-12-05" });
    const future = await addSub({ nextDueDate: "2026-12-30" });
    const noDue = await addSub({ nextDueDate: null });

    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts).toMatchObject({ candidates: 2, deferred: 1, isolated: 2, failed: 0 });

    for (const s of [eligible, expiredDeferral]) {
      const row = await statusOf(s.sub.id);
      expect(row.status).toBe("isolated");
      expect(row.isolatedSince).toBe(TODAY);
      expect(row.isolationDeferredUntil).toBeNull();
    }
    for (const s of [withinGrace, deferred, fasum, future, noDue]) expect((await statusOf(s.sub.id)).status).toBe("active");
    expect((await statusOf(already.sub.id)).isolatedSince).toBe("2026-12-05"); // tidak disentuh

    expect(networkCalls.map((c) => c.subscriptionId).sort()).toEqual([eligible.sub.id, expiredDeferral.sub.id].sort());
    for (const call of networkCalls) expect(call).toMatchObject({ action: "isolate", reason: "overdue", actorUserId: null });
  });

  it("aksi router diantrekan SETELAH transaksi commit, dengan audit dan pesan ISOLIR", async () => {
    await useSettings({ mode: "auto" });
    const a = await addSub({ nextDueDate: "2026-12-10", price: 175_000 });
    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts).toMatchObject({ isolated: 1, notified: 1 });
    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]!.statusAtCall).toBe("isolated"); // sudah commit saat enqueue dipanggil

    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, a.sub.id), eq(auditLogs.action, "subscription.status")));
    expect(audit).toMatchObject({ actorUserId: null, entityType: "subscription" });
    expect(audit!.after).toMatchObject({ status: "isolated", isolatedSince: TODAY });

    const [msg] = await outboxFor(a.sub.id);
    expect(msg).toMatchObject({ templateKey: "ISOLIR", dedupeKey: `isolir:${a.sub.id}:${TODAY}`, status: "held" });
    expect(msg!.body).toContain("terisolir");
    expect(msg!.body).toContain("Rp");
    expect(msg!.body).not.toContain("{{");
  });

  it("antrean jaringan yang gagal tidak membatalkan isolir di ERP; run ditandai gagal dan dihitung", async () => {
    await useSettings({ mode: "auto" });
    failNetwork = true;
    const a = await addSub();
    const [report] = await processor().run(schedule("isolation"));
    expect(report!.outcome).toBe("failed");
    expect(report!.counts).toMatchObject({ isolated: 1, networkFailed: 1, notified: 1 });
    expect((await statusOf(a.sub.id)).status).toBe("isolated");
    const [run] = await db.select().from(jobRuns);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.error).toContain("gagal diantrekan");
    expect(run!.counts).toMatchObject({ isolated: 1, networkFailed: 1 });
  });

  it("run gagal karena antrean jaringan diambil alih: aksi router yang tertinggal diantrekan ulang tanpa pesan ganda", async () => {
    await useSettings({ mode: "auto" });
    failNetwork = true;
    const a = await addSub();
    await processor().run(schedule("isolation"));
    expect(networkCalls).toEqual([]);

    failNetwork = false;
    const [retry] = await processor().run(schedule("isolation"));
    expect(retry).toMatchObject({ outcome: "success" });
    expect(retry!.counts).toMatchObject({ requeued: 1, isolated: 0, notified: 0 });
    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]).toMatchObject({ action: "isolate", reason: "overdue", subscriptionId: a.sub.id, actorUserId: null });
    expect(await db.select().from(jobRuns)).toHaveLength(1);
    expect(await outboxFor(a.sub.id)).toHaveLength(1);
  });

  it("sapuan tidak mengantrekan ulang layanan yang sudah punya event isolate hari ini atau diisolir hari lain", async () => {
    await useSettings({ mode: "auto" });
    const done = await addSub({ status: "isolated", isolatedSince: TODAY, nextDueDate: "2026-12-10" });
    await db.insert(isolationEvents).values({ subscriptionId: done.sub.id, action: "isolate", reason: "overdue", result: "dry_run", executedAt: NOW });
    const older = await addSub({ status: "isolated", isolatedSince: "2026-12-01", nextDueDate: "2026-11-20" });
    const pending = await addSub({ status: "isolated", isolatedSince: TODAY, nextDueDate: "2026-12-10" });
    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts).toMatchObject({ requeued: 1 });
    expect(networkCalls.map((c) => c.subscriptionId)).toEqual([pending.sub.id]);
    expect(networkCalls.map((c) => c.subscriptionId)).not.toContain(done.sub.id);
    expect(networkCalls.map((c) => c.subscriptionId)).not.toContain(older.sub.id);
  });

  it("mode manual tidak menyapu ulang aksi router", async () => {
    await addSub({ status: "isolated", isolatedSince: TODAY, nextDueDate: "2026-12-10" });
    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts.requeued).toBeUndefined();
    expect(networkCalls).toEqual([]);
  });

  it("pelanggan tanpa nomor WA tetap diisolir, pesan dilewati", async () => {
    await useSettings({ mode: "auto" });
    const a = await addSub({ phone: null });
    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts).toMatchObject({ isolated: 1, notified: 0, notifySkipped: 1 });
    expect((await statusOf(a.sub.id)).status).toBe("isolated");
    expect(await outboxFor(a.sub.id)).toEqual([]);
  });

  it("layanan yang sudah membayar (jatuh tempo diperpanjang) tidak diisolir", async () => {
    await useSettings({ mode: "auto" });
    const a = await addSub();
    await db.update(subscriptions).set({ nextDueDate: "2027-01-14" }).where(eq(subscriptions.id, a.sub.id));
    const [report] = await processor().run(manual("isolation"));
    expect(report!.counts).toMatchObject({ candidates: 0, isolated: 0 });
    expect(networkCalls).toEqual([]);
  });
});

describe("dedupe tanggal & job_runs", () => {
  it("run terjadwal kedua pada tanggal yang sama dilewati (tanpa isolir ganda)", async () => {
    await useSettings({ mode: "auto" });
    const a = await addSub();
    const p = processor();
    const first = await p.run(schedule("isolation"));
    const second = await p.run(schedule("isolation"));
    const third = await processor().run(schedule("isolation")); // "worker kedua"
    expect(first[0]!.outcome).toBe("success");
    expect(second[0]).toMatchObject({ outcome: "skipped", skipReason: "already_ran" });
    expect(third[0]).toMatchObject({ outcome: "skipped", skipReason: "already_ran" });
    expect(networkCalls).toHaveLength(1);
    expect(await db.select().from(jobRuns)).toHaveLength(1);
    expect((await statusOf(a.sub.id)).status).toBe("isolated");
  });

  it("dua worker serentak untuk tanggal yang sama: tepat satu yang menjalankan", async () => {
    await useSettings({ mode: "auto" });
    await addSub();
    const results = await Promise.all([processor().run(schedule("isolation")), processor().run(schedule("isolation")), processor().run(schedule("isolation"))]);
    expect(results.filter((r) => r[0]!.outcome === "success")).toHaveLength(1);
    expect(networkCalls).toHaveLength(1);
    expect(await db.select().from(jobRuns)).toHaveLength(1);
  });

  it("Jalankan sekarang (manual) boleh diulang dan aman: tidak mengisolir dua kali", async () => {
    await useSettings({ mode: "auto" });
    const a = await addSub();
    const p = processor();
    await p.run(schedule("isolation"));
    // Pemroses jaringan (nyata) mencatat isolation_events; antrean palsu di tes ini tidak, jadi dicatat di sini.
    await db.insert(isolationEvents).values({ subscriptionId: a.sub.id, action: "isolate", reason: "overdue", result: "dry_run", executedAt: NOW });
    const again = await p.run(manual("isolation"));
    expect(again[0]).toMatchObject({ outcome: "success" });
    expect(again[0]!.counts).toMatchObject({ candidates: 0, isolated: 0 });
    expect(networkCalls).toHaveLength(1);
    const runs = await db.select().from(jobRuns);
    expect(runs.map((r) => r.trigger).sort()).toEqual(["manual", "schedule"]);
  });

  it("tanggal bisnis berikutnya boleh dijalankan lagi", async () => {
    const day1 = processor();
    const day2 = processor({ now: () => new Date("2026-12-16T03:00:00Z") });
    await day1.run(schedule("deadline"));
    const r = await day2.run(schedule("deadline"));
    expect(r[0]!.outcome).toBe("success");
    expect((await db.select().from(jobRuns)).map((x) => x.businessDate).sort()).toEqual(["2026-12-15", "2026-12-16"]);
  });

  it("tanggal bisnis memakai zona Asia/Jakarta (23:30 UTC = hari berikutnya)", async () => {
    const late = processor({ now: () => new Date("2026-12-15T17:30:00Z") });
    await late.run(schedule("deadline"));
    const [run] = await db.select().from(jobRuns);
    expect(run!.businessDate).toBe("2026-12-16");
  });

  it("run yang gagal atau tertinggal 'berjalan' diambil alih; yang baru berjalan tidak", async () => {
    await db.insert(jobRuns).values({ name: "deadline", businessDate: TODAY, trigger: "schedule", status: "failed", error: "mati" });
    const retry = await processor().run(schedule("deadline"));
    expect(retry[0]).toMatchObject({ outcome: "success" });
    expect(await db.select().from(jobRuns)).toHaveLength(1);

    await db.delete(jobRuns);
    await db.insert(jobRuns).values({ name: "deadline", businessDate: TODAY, trigger: "schedule", status: "running", startedAt: new Date(NOW.getTime() - 5 * 60_000) });
    expect((await processor().run(schedule("deadline")))[0]).toMatchObject({ outcome: "skipped", skipReason: "already_ran" });

    await db.delete(jobRuns);
    await db.insert(jobRuns).values({ name: "deadline", businessDate: TODAY, trigger: "schedule", status: "running", startedAt: new Date(NOW.getTime() - 45 * 60_000) });
    expect((await processor().run(schedule("deadline")))[0]).toMatchObject({ outcome: "success" });
  });

  it("job terjadwal dilewati bila penjadwal dimatikan, jalankan manual tetap boleh", async () => {
    await useSettings({ enabled: false });
    const scheduled = await processor().run(schedule("deadline"));
    expect(scheduled[0]).toMatchObject({ outcome: "skipped", skipReason: "disabled" });
    expect(await db.select().from(jobRuns)).toHaveLength(0);
    const m = await processor().run(manual("deadline"));
    expect(m[0]!.outcome).toBe("success");
  });

  it("error tercatat di job_runs sebagai gagal dengan pesan", async () => {
    await useSettings({ mode: "auto" });
    await addSub();
    // Kegagalan membaca/menulis di luar loop per layanan: tabel settings tidak terbaca -> db error
    let calls = 0;
    const broken = processor({
      db: new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === "select") {
            // Panggilan select pertama (readBillingSettings) sukses, berikutnya gagal
            return (...args: unknown[]) => {
              calls += 1;
              if (calls > 1) throw new Error("database uji sengaja rusak");
              return (target.select as (...a: unknown[]) => unknown).apply(target, args);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    });
    const [report] = await broken.run(manual("isolation"));
    expect(report).toMatchObject({ outcome: "failed" });
    const [run] = await db.select().from(jobRuns);
    expect(run).toMatchObject({ status: "failed", error: "database uji sengaja rusak" });
    expect(run!.finishedAt).not.toBeNull();
  });
});

describe("reminder H-n", () => {
  it("membuat reminder H-2 dan H-1 sekali per layanan + jatuh tempo (dedupe), menunggu manual saat WA otomatis mati", async () => {
    const h2 = await addSub({ nextDueDate: "2026-12-17" });
    const h1 = await addSub({ nextDueDate: "2026-12-16" });
    const other = await addSub({ nextDueDate: "2026-12-18" }); // H-3: bukan offset
    const noPhone = await addSub({ nextDueDate: "2026-12-17", phone: null });
    const fasum = await addSub({ nextDueDate: "2026-12-17", isFasum: true });
    const isolated = await addSub({ status: "isolated", nextDueDate: "2026-12-17", isolatedSince: "2026-12-10" });

    const p = processor();
    const [first] = await p.run(schedule("reminders"));
    expect(first!.counts).toMatchObject({ due: 3, created: 2, exists: 0, noPhone: 1, failed: 0 });

    const [m2] = await outboxFor(h2.sub.id);
    const [m1] = await outboxFor(h1.sub.id);
    expect(m2).toMatchObject({ templateKey: "REMINDER_H2", status: "held", channel: "waha", dedupeKey: `reminder:${h2.sub.id}:2026-12-17:h2` });
    expect(m1).toMatchObject({ templateKey: "REMINDER_H1", dedupeKey: `reminder:${h1.sub.id}:2026-12-16:h1` });
    expect(m2!.body).toContain("2 hari lagi");
    expect(m2!.body).toContain("Pelanggan Contoh");
    expect(m2!.body).not.toContain("{{");
    expect(m1!.body).toContain("1 hari lagi");
    for (const s of [other, noPhone, fasum, isolated]) expect(await outboxFor(s.sub.id)).toEqual([]);

    // Jalankan lagi (manual, hari yang sama): tidak ada pesan baru
    const [second] = await p.run(manual("reminders"));
    expect(second!.counts).toMatchObject({ due: 3, created: 0, exists: 2, noPhone: 1 });
    expect(await outboxFor(h2.sub.id)).toHaveLength(1);
    expect(await outboxFor(h1.sub.id)).toHaveLength(1);
  });

  it("offset lain dari pengaturan memakai template H-2 dengan sisa hari yang benar", async () => {
    await useSettings({ offsets: [3] });
    const a = await addSub({ nextDueDate: "2026-12-18" });
    const [report] = await processor().run(manual("reminders"));
    expect(report!.counts).toMatchObject({ due: 1, created: 1 });
    const [m] = await outboxFor(a.sub.id);
    expect(m).toMatchObject({ templateKey: "REMINDER_H2", dedupeKey: `reminder:${a.sub.id}:2026-12-18:h3` });
    expect(m!.body).toContain("3 hari lagi");
  });

  it("offset 0 (hari jatuh tempo) memakai template REMINDER_H0 tanpa kalimat \"0 hari lagi\"", async () => {
    await useSettings({ offsets: [0, 1] });
    const today = await addSub({ nextDueDate: "2026-12-15" });
    const tomorrow = await addSub({ nextDueDate: "2026-12-16" });
    const [report] = await processor().run(manual("reminders"));
    expect(report!.counts).toMatchObject({ due: 2, created: 2, failed: 0 });
    const [m0] = await outboxFor(today.sub.id);
    const [m1] = await outboxFor(tomorrow.sub.id);
    expect(m0).toMatchObject({ templateKey: "REMINDER_H0", dedupeKey: `reminder:${today.sub.id}:2026-12-15:h0` });
    expect(m0!.body).toContain("jatuh tempo hari ini");
    expect(m0!.body).not.toContain("hari lagi");
    expect(m0!.body).not.toContain("{{");
    expect(m1).toMatchObject({ templateKey: "REMINDER_H1" });
  });

  it("pembayaran memperpanjang jatuh tempo: reminder berikutnya untuk jatuh tempo baru tetap dibuat", async () => {
    const a = await addSub({ nextDueDate: "2026-12-17" });
    await processor().run(manual("reminders"));
    await db.update(subscriptions).set({ nextDueDate: "2027-01-16" }).where(eq(subscriptions.id, a.sub.id));
    const later = processor({ now: () => new Date("2027-01-14T03:00:00Z") });
    const [report] = await later.run(manual("reminders"));
    expect(report!.counts).toMatchObject({ created: 1 });
    expect(await outboxFor(a.sub.id)).toHaveLength(2);
  });
});

describe("batas masa isolir (kandidat cabut)", () => {
  it("menghitung kandidat cabut dan umur isolir tanpa mengubah layanan", async () => {
    const old = await addSub({ status: "isolated", nextDueDate: "2026-03-01", isolatedSince: "2026-03-05", price: 100_000 });
    const mid = await addSub({ status: "isolated", nextDueDate: "2026-08-01", isolatedSince: "2026-09-01", price: 150_000 });
    const fresh = await addSub({ status: "isolated", nextDueDate: "2026-12-01", isolatedSince: "2026-12-05", price: 200_000 });
    const [report] = await processor().run(schedule("deadline"));
    expect(report!.counts).toMatchObject({ isolated: 3, dismantleCandidates: 2, agingUnder6Months: 2, agingOver6Months: 1, outstanding: 450_000 });
    for (const s of [old, mid, fresh]) expect((await statusOf(s.sub.id)).status).toBe("isolated");
    expect(networkCalls).toEqual([]);
  });

  it("batas bulan mengikuti pengaturan dismantleCandidateMonths", async () => {
    await useSettings({ months: 6 });
    await addSub({ status: "isolated", nextDueDate: "2026-03-01", isolatedSince: "2026-03-05" });
    await addSub({ status: "isolated", nextDueDate: "2026-08-01", isolatedSince: "2026-09-01" });
    const [report] = await processor().run(schedule("deadline"));
    expect(report!.counts).toMatchObject({ dismantleCandidates: 1 });
  });
});

describe("job 'all'", () => {
  it("menjalankan ketiga job berurutan dan mencatat satu baris per job", async () => {
    await addSub();
    const reports = await processor().run(manual("all"));
    expect(reports.map((r) => r.job)).toEqual(["isolation", "reminders", "deadline"]);
    expect(reports.every((r) => r.outcome === "success")).toBe(true);
    expect((await db.select().from(jobRuns)).map((r) => r.name).sort()).toEqual(["deadline", "isolation", "reminders"]);
    expect(describeBillingReports(reports)).toContain("isolation:");
  });

  it("menolak permintaan job yang tidak valid", async () => {
    await expect(processor().run({ job: "hapus-semua", trigger: "schedule" } as never)).rejects.toThrow();
  });
});
