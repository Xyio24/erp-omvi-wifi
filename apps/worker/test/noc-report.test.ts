/**
 * Laporan harian NOC: angka dihitung dari sampel poller, pesan dibuat sekali per tanggal untuk jadwal,
 * dilewati tanpa Chat ID grup NOC, dan tidak berjalan otomatis saat dimatikan (manual tetap jalan).
 * Waktu "sekarang" disuntik ke Maret 2026 supaya hanya data uji ini yang masuk jendela 24 jam.
 */
import { buildNocReportVariables } from "@omvi/core";
import { createDb, eq, inArray } from "@omvi/db";
import { alarms, customers, messageOutbox, onuOptical, packages, settings, subscriptions, trafficSamples, waTargets } from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { collectNocReportFacts, runNocReport } from "../src/noc-report";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-worker-noc-report-test" });
const NOW = new Date("2026-03-10T09:00:00Z");
const MIN = 60_000;
const THRESHOLDS = { rxWarnDbm: -25, rxCritDbm: -28 };
const DEPS = { db, waha: { configured: true }, now: () => NOW };

const tag = `${Date.now() % 1_000_000}`;
const made = { subs: [] as string[], customers: [] as string[], packages: [] as string[], messages: [] as string[], alarms: [] as string[] };
let previousTarget: typeof waTargets.$inferSelect | undefined;

afterAll(async () => {
  if (made.messages.length) await db.delete(messageOutbox).where(inArray(messageOutbox.id, made.messages));
  if (made.alarms.length) await db.delete(alarms).where(inArray(alarms.id, made.alarms));
  if (made.subs.length) {
    await db.delete(onuOptical).where(inArray(onuOptical.subscriptionId, made.subs));
    await db.delete(trafficSamples).where(inArray(trafficSamples.subscriptionId, made.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, made.subs));
  }
  if (made.customers.length) await db.delete(customers).where(inArray(customers.id, made.customers));
  if (made.packages.length) await db.delete(packages).where(inArray(packages.id, made.packages));
  await db.delete(settings).where(eq(settings.key, "noc_report"));
  if (previousTarget) await db.update(waTargets).set({ chatId: previousTarget.chatId, active: previousTarget.active }).where(eq(waTargets.key, "noc_group"));
  else await db.delete(waTargets).where(eq(waTargets.key, "noc_group"));
  await pool.end();
});

async function addSub(name: string, pattern: boolean[]) {
  const [pkg] = await db.insert(packages).values({ name: `Paket Lap ${tag}${name}`, speedMbps: 10, price: 150_000, mikrotikProfile: `LAP-${tag}${name}` }).returning();
  made.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `LAP${tag}${name}`, name: `Pelanggan Contoh ${name}`, phone: null }).returning();
  made.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status: "active", pppoeUsername: `lap-${tag}${name}` })
    .returning();
  made.subs.push(sub!.id);
  await db.insert(trafficSamples).values(
    pattern.map((online, i) => ({ time: new Date(NOW.getTime() - (pattern.length - i) * 10 * MIN), subscriptionId: sub!.id, online })),
  );
  return { sub: sub!, customer: customer! };
}

describe("laporan harian NOC", () => {
  it("menghitung uptime, status sekarang, dan pelanggan tidak stabil dari sampel", async () => {
    const stable = await addSub("S", [true, true, true, true, true, true, true, true]);
    const flappy = await addSub("F", [true, false, true, false, true, false, true, false]);
    await db.insert(onuOptical).values([
      { time: new Date(NOW.getTime() - 5 * MIN), subscriptionId: stable.sub.id, onuRxDbm: -20 },
      { time: new Date(NOW.getTime() - 5 * MIN), subscriptionId: flappy.sub.id, onuRxDbm: -29 },
    ]);
    const [alarm] = await db
      .insert(alarms)
      .values({ scopeType: "odp", scopeId: stable.sub.id, type: "los", severity: "major", title: `ODP uji ${tag}`, affectedCount: 5, startedAt: new Date(NOW.getTime() - 2 * 3_600_000) })
      .returning();
    made.alarms.push(alarm!.id);
    const facts = await collectNocReportFacts(db, NOW, THRESHOLDS);
    expect(facts.optical).toEqual({ measured: 2, warn: 0, crit: 1 });
    expect(facts.alarms.opened.major).toBe(1);
    expect(facts.alarms.openNow).toBe(1);
    expect(facts.alarms.top[0]).toMatchObject({ title: `ODP uji ${tag}`, affected: 5, open: true, durationMs: 2 * 3_600_000 });
    expect(facts.data.lastSampleAt).toEqual(new Date(NOW.getTime() - 10 * MIN));
    expect(facts.monitored).toBe(2);
    expect(facts.uptimePct).toBeCloseTo(75, 5);
    expect(facts.prevUptimePct).toBeNull();
    expect(facts.now.online).toBe(1);
    expect(facts.now.offline).toBe(1);
    expect(facts.unstable.count).toBe(1);
    expect(facts.unstable.top[0]).toMatchObject({ code: flappy.customer.code, transitions: 7 });
    // Kode pelanggan stabil tidak ikut terdaftar
    expect(JSON.stringify(facts)).not.toContain(stable.customer.code);
    // Variabel template tidak pernah kosong dan tidak membocorkan nama/nomor
    const vars = buildNocReportVariables(facts);
    for (const v of Object.values(vars)) expect(String(v).trim()).not.toBe("");
    expect(JSON.stringify(vars)).not.toContain("Pelanggan Contoh");
  });

  it("tanpa Chat ID grup NOC: dilewati, tidak ada pesan", async () => {
    [previousTarget] = await db.select().from(waTargets).where(eq(waTargets.key, "noc_group"));
    await db.insert(waTargets).values({ key: "noc_group", name: "Grup NOC", chatId: null, active: true }).onConflictDoUpdate({ target: waTargets.key, set: { chatId: null, active: true } });
    const r = await runNocReport(DEPS, { trigger: "schedule" });
    expect(r).toMatchObject({ status: "skipped", reason: "no_chat_id" });
  });

  it("dengan Chat ID: pesan dibuat sekali per tanggal untuk jadwal; manual selalu pesan baru", async () => {
    await db.update(waTargets).set({ chatId: "120363000000000099@g.us" }).where(eq(waTargets.key, "noc_group"));
    const first = await runNocReport(DEPS, { trigger: "schedule" });
    expect(first.status).toBe("created");
    if (first.status === "created") made.messages.push(first.messageId);
    const again = await runNocReport(DEPS, { trigger: "schedule" });
    expect(again).toMatchObject({ status: "exists" });
    if (first.status === "created") {
      const [msg] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, first.messageId));
      expect(msg!.toChatId).toBe("120363000000000099@g.us");
      expect(msg!.body).toContain("Laporan Harian Jaringan");
      expect(msg!.body).not.toContain("Pelanggan Contoh");
    }
    const manual = await runNocReport(DEPS, { trigger: "manual", requestedAt: "2026-03-10T09:00:01.000Z" });
    expect(manual.status).toBe("created");
    if (manual.status === "created") {
      made.messages.push(manual.messageId);
      expect(manual.messageId).not.toBe(first.status === "created" ? first.messageId : "");
    }
  });

  it("dimatikan di pengaturan: jadwal dilewati, manual tetap jalan", async () => {
    await db.insert(settings).values({ key: "noc_report", value: { enabled: false } }).onConflictDoUpdate({ target: settings.key, set: { value: { enabled: false } } });
    const later = { ...DEPS, now: () => new Date("2026-03-11T09:00:00Z") };
    expect(await runNocReport(later, { trigger: "schedule" })).toEqual({ status: "disabled" });
    const manual = await runNocReport(later, { trigger: "manual", requestedAt: "2026-03-11T09:00:01.000Z" });
    expect(manual.status).toBe("created");
    if (manual.status === "created") made.messages.push(manual.messageId);
  });
});
