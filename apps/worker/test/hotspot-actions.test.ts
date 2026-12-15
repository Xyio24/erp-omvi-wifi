/**
 * Pemroses antrean voucher hotspot terhadap database uji <db>_worker_test dan simulator RouterOS di 127.0.0.1
 * (tidak pernah menghubungi router sungguhan). Data fiktif: kode voucher acak, router 127.0.0.1.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, createDb, createSecretBox, eq, inArray } from "@omvi/db";
import { auditLogs, hotspotActionRuns, hotspotProfiles, networkDevices, settings, voucherBatches, vouchers } from "@omvi/db/schema";
import { RouterOsSimulator } from "@omvi/mikrotik/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHotspotActionProcessor } from "../src/hotspot-actions";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-hotspot-test" });
const KEY = randomBytes(32).toString("base64");
const box = createSecretBox(KEY);

let sim: RouterOsSimulator;
const NOW = new Date("2026-12-15T03:00:00.000Z");
const created = { routers: [] as string[], profiles: [] as string[], batches: [] as string[] };

async function setSettings(mikrotik: { dryRun: boolean }, hotspot: Record<string, unknown> = {}) {
  const m = { defaultRouterId: null, ...mikrotik };
  await db.insert(settings).values({ key: "mikrotik", value: m }).onConflictDoUpdate({ target: settings.key, set: { value: m } });
  const h = { routerId: null, server: "", loginUrl: "", dnsName: "", cardNote: "", allowSaleUnsynced: false, resellerCommissionPercent: 0, usageIntervalMinutes: 10, ...hotspot };
  await db.insert(settings).values({ key: "hotspot", value: h }).onConflictDoUpdate({ target: settings.key, set: { value: h } });
}

async function addRouter(over: Partial<typeof networkDevices.$inferInsert> = {}) {
  const opts = sim.clientOptions();
  const [row] = await db
    .insert(networkDevices)
    .values({
      name: `RB-HS-UJI-${randomUUID().slice(0, 8)}`,
      host: "127.0.0.1",
      apiPort: sim.port,
      apiTls: false,
      username: opts.username,
      passwordEnc: box.encrypt(opts.password),
      role: "pppoe_server",
      liveMode: true,
      ...over,
    })
    .returning();
  created.routers.push(row!.id);
  return row!;
}

async function addBatch(routerId: string, codes: string[], over: { profile?: Partial<typeof hotspotProfiles.$inferInsert>; voucher?: Partial<typeof vouchers.$inferInsert> } = {}) {
  const tag = randomUUID().slice(0, 8);
  const [profile] = await db
    .insert(hotspotProfiles)
    .values({ routerId, name: `Profil Uji ${tag}`, mikrotikProfile: "voucher-3j", uptimeLimit: "3h", price: 5000, validityDays: 7, ...over.profile })
    .returning();
  created.profiles.push(profile!.id);
  const [batch] = await db
    .insert(voucherBatches)
    .values({ code: `HV-9912-${tag}`, profileId: profile!.id, routerId, count: codes.length, prefix: "", codeLength: 8, createdByLabel: "Uji" })
    .returning();
  created.batches.push(batch!.id);
  const rows = await db
    .insert(vouchers)
    .values(
      codes.map((code, i) => ({
        batchId: batch!.id,
        profileId: profile!.id,
        routerId,
        seq: i + 1,
        codeEnc: box.encrypt(code),
        codeHash: createHash("sha256").update(`${tag}:${code}`).digest("hex"),
        price: profile!.price,
        ...over.voucher,
      })),
    )
    .returning();
  return { profile: profile!, batch: batch!, vouchers: rows.sort((a, b) => a.seq - b.seq) };
}

async function addRun(action: "sync" | "retire" | "usage", routerId: string, batchId: string | null, params: Record<string, unknown> = {}) {
  const [run] = await db.insert(hotspotActionRuns).values({ action, routerId, batchId, params, actorLabel: "Uji" }).returning();
  return run!;
}

const processor = (over: Partial<Parameters<typeof createHotspotActionProcessor>[0]> = {}) =>
  createHotspotActionProcessor({ db, encryptionKey: KEY, connectTimeoutMs: 1_000, commandTimeoutMs: 1_500, now: () => NOW, ...over });

const reload = async (ids: string[]) => (await db.select().from(vouchers).where(inArray(vouchers.id, ids))).sort((a, b) => a.seq - b.seq);

/** Perintah tulis yang diterima simulator (tanpa login/print/quit). */
function writes(): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login" && path !== "/quit");
}

beforeEach(async () => {
  sim = await RouterOsSimulator.start();
  // User milik pihak lain: tidak boleh disentuh ERP
  sim.addHotspotUser({ name: "TAMU-LAMA", password: "x", profile: "default", comment: "tamu hotel" });
  await setSettings({ dryRun: false });
});

afterEach(async () => {
  sim.clearFaults();
  await sim.close();
  if (created.batches.length) {
    await db.delete(hotspotActionRuns).where(inArray(hotspotActionRuns.routerId, created.routers));
    await db.delete(vouchers).where(inArray(vouchers.batchId, created.batches));
    await db.delete(voucherBatches).where(inArray(voucherBatches.id, created.batches));
  }
  if (created.profiles.length) await db.delete(hotspotProfiles).where(inArray(hotspotProfiles.id, created.profiles));
  if (created.routers.length) await db.delete(networkDevices).where(inArray(networkDevices.id, created.routers));
  await db.delete(auditLogs).where(eq(auditLogs.entityType, "hotspot_action_run"));
  for (const list of Object.values(created)) list.length = 0;
  await setSettings({ dryRun: true });
});

afterAll(async () => {
  await pool.end();
});

describe("kirim voucher (sync)", () => {
  it("live: menambah user bertanda omvi-v:, membaca ulang, menandai synced; user non-ERP tidak tersentuh", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333", "VCH44444"]);
    const run = await addRun("sync", router.id, b.batch.id);

    const outcome = await processor().process({ runId: run.id });
    expect(outcome).toMatchObject({ status: "ok", retry: false });
    const users = sim.items("/ip/hotspot/user");
    expect(users.map((u) => u.name).sort()).toEqual(["TAMU-LAMA", "VCH22222", "VCH33333", "VCH44444"]);
    const mine = users.find((u) => u.name === "VCH22222");
    expect(mine).toMatchObject({ comment: `omvi-v:${b.batch.code}`, profile: "voucher-3j", "limit-uptime": "3h", password: "VCH22222" });
    expect(users.find((u) => u.name === "TAMU-LAMA")).toMatchObject({ comment: "tamu hotel" });
    expect(writes()).toEqual(["/ip/hotspot/user/add", "/ip/hotspot/user/add", "/ip/hotspot/user/add"]);

    const rows = await reload(b.vouchers.map((v) => v.id));
    expect(rows.every((v) => v.status === "synced" && v.syncedAt && v.syncError === null)).toBe(true);

    const [saved] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, run.id));
    expect(saved).toMatchObject({ status: "ok", mode: "live" });
    // Kode tidak pernah tersimpan utuh di catatan run
    expect(JSON.stringify(saved)).not.toContain("VCH22222");
    expect(JSON.stringify(saved)).not.toMatch(/password=VCH/);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, run.id), eq(auditLogs.action, "hotspot.sync")))).toHaveLength(1);
  });

  it("dijalankan ulang aman: voucher yang sudah synced tidak dikirim lagi", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"]);
    await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    const before = writes().length;
    const second = await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    expect(second.status).toBe("skipped");
    expect(writes()).toHaveLength(before);
    expect(sim.items("/ip/hotspot/user")).toHaveLength(3);
  });

  it("bentrok dengan user non-ERP bernama sama: dilaporkan, tidak ditimpa, voucher tidak ditandai synced", async () => {
    const router = await addRouter();
    sim.addHotspotUser({ name: "VCH33333", password: "milik-orang", profile: "default", comment: "dibuat manual" });
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"]);
    const outcome = await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    expect(outcome.status).toBe("partial");
    const stored = sim.items("/ip/hotspot/user").find((u) => u.name === "VCH33333");
    expect(stored).toMatchObject({ password: "milik-orang", comment: "dibuat manual" });
    const [ok, bad] = await reload(b.vouchers.map((v) => v.id));
    expect(ok!.status).toBe("synced");
    expect(bad).toMatchObject({ status: "generated", syncedAt: null });
    expect(bad!.syncError).toBeTruthy();
  });

  it("dry-run: hanya mencatat perintah rencana (tersamar), router dan status voucher tidak berubah", async () => {
    await setSettings({ dryRun: true });
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"]);
    const run = await addRun("sync", router.id, b.batch.id);

    const outcome = await processor().process({ runId: run.id });
    expect(outcome.status).toBe("dry_run");
    expect(writes()).toEqual([]);
    expect(sim.items("/ip/hotspot/user")).toHaveLength(1);
    expect((await reload(b.vouchers.map((v) => v.id))).every((v) => v.status === "generated" && v.syncedAt === null)).toBe(true);

    const [saved] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, run.id));
    expect(saved).toMatchObject({ status: "dry_run", mode: "dry_run" });
    expect(saved!.commands).toHaveLength(2);
    expect(saved!.commands[0]).toContain("/ip/hotspot/user/add");
    expect(saved!.commands[0]).toContain(`comment=omvi-v:${b.batch.code}`);
    expect(JSON.stringify(saved)).not.toContain("VCH22222");
    expect(JSON.stringify(saved)).not.toContain("TAMU-LAMA");
  });

  it("router belum diaktifkan live (flag per router) = dry-run walau dryRun global mati", async () => {
    const router = await addRouter({ liveMode: false });
    const b = await addBatch(router.id, ["VCH22222"]);
    const outcome = await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    expect(outcome.status).toBe("dry_run");
    expect(writes()).toEqual([]);
  });

  it("batch yang dibatalkan atau voucher yang sedang ditarik tidak dikirim", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"]);
    await db.update(vouchers).set({ retireRequestedAt: NOW }).where(eq(vouchers.id, b.vouchers[0]!.id));
    await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    expect(sim.items("/ip/hotspot/user").map((u) => u.name).sort()).toEqual(["TAMU-LAMA", "VCH33333"]);

    await db.update(voucherBatches).set({ status: "cancelled" }).where(eq(voucherBatches.id, b.batch.id));
    await db.update(vouchers).set({ syncedAt: null, status: "generated", retireRequestedAt: null }).where(eq(vouchers.id, b.vouchers[1]!.id));
    const outcome = await processor().process({ runId: (await addRun("sync", router.id, b.batch.id)).id });
    expect(outcome.status).toBe("skipped");
  });

  it("error koneksi: dicoba ulang (retry) sampai percobaan terakhir, lalu gagal", async () => {
    const router = await addRouter({ apiPort: 1 });
    const b = await addBatch(router.id, ["VCH22222"]);
    const run = await addRun("sync", router.id, b.batch.id);
    const first = await processor().process({ runId: run.id }, { attempt: 1, maxAttempts: 3 });
    expect(first).toMatchObject({ retry: true, status: "running" });
    const last = await processor().process({ runId: run.id }, { attempt: 3, maxAttempts: 3 });
    expect(last).toMatchObject({ retry: false, status: "failed" });
    expect((await reload([b.vouchers[0]!.id]))[0]!.status).toBe("generated");
  });

  it("job tidak valid atau run sudah diproses dilewati", async () => {
    expect((await processor().process({ nope: 1 })).status).toBe("failed");
    expect((await processor().process({ runId: randomUUID() })).status).toBe("skipped");
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222"]);
    const run = await addRun("sync", router.id, b.batch.id);
    await processor().process({ runId: run.id });
    expect((await processor().process({ runId: run.id })).status).toBe("skipped");
  });
});

describe("tarik voucher (retire)", () => {
  it("live: yang belum terjual dihapus dari router, yang sudah terjual dinonaktifkan, non-ERP tidak disentuh", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333", "VCH44444"], { voucher: { status: "synced", syncedAt: NOW, retireRequestedAt: NOW } });
    // voucher 1 & 2 ada di router; voucher 3 sudah tidak ada di router; voucher 2 sudah terjual
    sim.addHotspotUser({ name: "VCH22222", password: "VCH22222", comment: `omvi-v:${b.batch.code}` });
    sim.addHotspotUser({ name: "VCH33333", password: "VCH33333", comment: `omvi-v:${b.batch.code}` });
    await db.update(vouchers).set({ status: "sold", soldAt: NOW }).where(eq(vouchers.id, b.vouchers[1]!.id));
    const ids = b.vouchers.map((v) => v.id);

    const outcome = await processor().process({ runId: (await addRun("retire", router.id, b.batch.id, { voucherIds: ids })).id });
    expect(outcome.status).toBe("ok");
    const users = sim.items("/ip/hotspot/user");
    expect(users.map((u) => u.name).sort()).toEqual(["TAMU-LAMA", "VCH33333"]);
    expect(users.find((u) => u.name === "VCH33333")).toMatchObject({ disabled: "true" });
    expect(users.find((u) => u.name === "TAMU-LAMA")).toMatchObject({ disabled: "false", comment: "tamu hotel" });
    const rows = await reload(ids);
    expect(rows.every((v) => v.status === "disabled" && v.retireRequestedAt === null && v.disabledAt)).toBe(true);
  });

  it("tidak menghapus user non-ERP walau namanya sama dengan kode voucher", async () => {
    const router = await addRouter();
    sim.addHotspotUser({ name: "VCH22222", password: "milik-orang", comment: "dibuat manual" });
    const b = await addBatch(router.id, ["VCH22222"], { voucher: { status: "synced", syncedAt: NOW, retireRequestedAt: NOW } });
    const outcome = await processor().process({ runId: (await addRun("retire", router.id, b.batch.id, { voucherIds: [b.vouchers[0]!.id] })).id });
    expect(outcome.status).toBe("failed");
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")).toMatchObject({ password: "milik-orang", comment: "dibuat manual" });
    expect(writes()).toEqual([]);
    expect((await reload([b.vouchers[0]!.id]))[0]!.status).toBe("synced");
  });

  it("user ada di server lain (server berubah setelah kirim): tidak dianggap selesai dan tidak disentuh", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"], { voucher: { status: "synced", syncedAt: NOW, retireRequestedAt: NOW } });
    // VCH22222 ada di server "hs1" (bukan server yang dituju: semua server); VCH33333 memang sudah tidak ada
    sim.addHotspotUser({ name: "VCH22222", password: "VCH22222", server: "hs1", comment: `omvi-v:${b.batch.code}` });
    const ids = b.vouchers.map((v) => v.id);
    const outcome = await processor().process({ runId: (await addRun("retire", router.id, b.batch.id, { voucherIds: ids })).id });
    expect(outcome.status).toBe("partial");
    expect(writes()).toEqual([]);
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")).toMatchObject({ disabled: "false" });
    const [stuck, gone] = await reload(ids);
    expect(stuck!.status).toBe("synced");
    expect(stuck!.syncError).toBeTruthy();
    expect(gone!.status).toBe("disabled");
  });

  it("dry-run: yang belum pernah dikirim langsung nonaktif, yang sudah di router hanya dicatat", async () => {
    await setSettings({ dryRun: true });
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222", "VCH33333"]);
    await db.update(vouchers).set({ status: "synced", syncedAt: NOW }).where(eq(vouchers.id, b.vouchers[0]!.id));
    const ids = b.vouchers.map((v) => v.id);
    await db.update(vouchers).set({ retireRequestedAt: NOW }).where(inArray(vouchers.id, ids));
    sim.addHotspotUser({ name: "VCH22222", password: "VCH22222", comment: `omvi-v:${b.batch.code}` });

    const run = await addRun("retire", router.id, b.batch.id, { voucherIds: ids });
    const outcome = await processor().process({ runId: run.id });
    expect(outcome.status).toBe("dry_run");
    expect(writes()).toEqual([]);
    expect(sim.items("/ip/hotspot/user").map((u) => u.name)).toContain("VCH22222");
    const [synced, never] = await reload(ids);
    expect(synced!.status).toBe("synced");
    expect(never!.status).toBe("disabled");
    const [saved] = await db.select().from(hotspotActionRuns).where(eq(hotspotActionRuns.id, run.id));
    expect(saved!.commands.length).toBeGreaterThan(0);
    expect(JSON.stringify(saved)).not.toContain("VCH22222");
  });
});

describe("baca pemakaian (usage)", () => {
  async function synced(routerId: string, codes: string[], usage: Record<string, { uptime?: string; bytesIn?: number; bytesOut?: number }> = {}, voucher: Partial<typeof vouchers.$inferInsert> = {}) {
    const b = await addBatch(routerId, codes, { voucher: { status: "sold", soldAt: NOW, syncedAt: NOW, ...voucher } });
    for (const code of codes) sim.addHotspotUser({ name: code, password: code, comment: `omvi-v:${b.batch.code}`, limitUptime: "3h", ...usage[code] });
    return b;
  }

  it("menandai active, used, dan expired dari pemakaian di router (juga saat dry-run); expired dinonaktifkan hanya saat live", async () => {
    const router = await addRouter();
    const b = await synced(router.id, ["VCH22222", "VCH33333", "VCH44444", "VCH55555"], {
      VCH33333: { uptime: "30m", bytesIn: 1000, bytesOut: 5000 },
      VCH44444: { uptime: "3h" },
      VCH55555: { uptime: "10m" },
    });
    // VCH55555 kedaluwarsa karena masa berlaku lewat
    await db.update(vouchers).set({ status: "active", firstUsedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: new Date("2026-12-08T00:00:00Z") }).where(eq(vouchers.id, b.vouchers[3]!.id));

    const outcome = await processor().process({ runId: (await addRun("usage", router.id, null)).id });
    expect(outcome.status).toBe("ok");
    const rows = await reload(b.vouchers.map((v) => v.id));
    expect(rows[0]!.status).toBe("sold");
    expect(rows[1]).toMatchObject({ status: "active", usedUptimeSec: 1800, usedBytes: 6000 });
    expect(rows[1]!.firstUsedAt).toBeTruthy();
    expect(rows[1]!.expiresAt).toBeTruthy();
    expect(rows[2]!.status).toBe("used");
    expect(rows[3]!.status).toBe("expired");
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH55555")).toMatchObject({ disabled: "true" });
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "TAMU-LAMA")).toMatchObject({ disabled: "false" });
  });

  it("dry-run: pemakaian tetap disimpan, tetapi voucher kedaluwarsa tidak ditandai expired sebelum benar-benar dinonaktifkan di router", async () => {
    await setSettings({ dryRun: true });
    const router = await addRouter();
    const b = await synced(router.id, ["VCH22222"], { VCH22222: { uptime: "10m" } }, { status: "active", firstUsedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: new Date("2026-12-08T00:00:00Z") });
    const outcome = await processor().process({ runId: (await addRun("usage", router.id, null)).id });
    expect(outcome.status).toBe("dry_run");
    const [row] = await reload([b.vouchers[0]!.id]);
    expect(row).toMatchObject({ status: "active", usedUptimeSec: 600 });
    expect(writes()).toEqual([]);
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")).toMatchObject({ disabled: "false" });

    // Setelah beralih ke live, pemantauan berikutnya masih menemukan voucher itu lalu menonaktifkannya
    await setSettings({ dryRun: false });
    await processor().process({ runId: (await addRun("usage", router.id, null)).id });
    expect((await reload([b.vouchers[0]!.id]))[0]!.status).toBe("expired");
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")).toMatchObject({ disabled: "true" });
  });

  it("live: penonaktifan gagal (user tidak bertanda ERP) -> voucher tidak ditandai expired, dicoba lagi berikutnya", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222"], { voucher: { status: "active", syncedAt: NOW, firstUsedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: new Date("2026-12-08T00:00:00Z") } });
    sim.addHotspotUser({ name: "VCH22222", password: "x", comment: "dibuat manual", uptime: "10m" });
    await processor().process({ runId: (await addRun("usage", router.id, null)).id });
    expect((await reload([b.vouchers[0]!.id]))[0]!.status).toBe("active");
    expect(writes()).toEqual([]);
    expect(sim.items("/ip/hotspot/user").find((u) => u.name === "VCH22222")).toMatchObject({ disabled: "false" });
  });

  it("tanpa voucher yang perlu dipantau: dilewati", async () => {
    const router = await addRouter();
    await addBatch(router.id, ["VCH22222"]);
    expect((await processor().process({ runId: (await addRun("usage", router.id, null)).id })).status).toBe("skipped");
  });
});

describe("pemicu berkala (tick)", () => {
  it("membuat run usage per router sesuai interval; interval 0 = mati; tidak dobel dalam interval", async () => {
    const router = await addRouter();
    const b = await addBatch(router.id, ["VCH22222"], { voucher: { status: "sold", soldAt: NOW, syncedAt: NOW } });
    sim.addHotspotUser({ name: "VCH22222", password: "VCH22222", comment: `omvi-v:${b.batch.code}` });
    const runsOf = async () => (await db.select().from(hotspotActionRuns).where(and(eq(hotspotActionRuns.routerId, router.id), eq(hotspotActionRuns.action, "usage")))).length;

    await setSettings({ dryRun: false }, { usageIntervalMinutes: 0 });
    expect(await processor().tick()).toEqual([]);
    expect(await runsOf()).toBe(0);

    await setSettings({ dryRun: false }, { usageIntervalMinutes: 10 });
    expect(await processor().tick()).toHaveLength(1);
    expect(await runsOf()).toBe(1);
    expect(await processor().tick()).toEqual([]);
    expect(await runsOf()).toBe(1);
    // 11 menit kemudian: jalan lagi
    const later = processor({ now: () => new Date(Date.now() + 11 * 60_000) });
    expect(await later.tick()).toHaveLength(1);
    expect(await runsOf()).toBe(2);
  });
});
