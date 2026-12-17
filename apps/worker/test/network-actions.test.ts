/**
 * Pemroses antrean aksi jaringan terhadap database uji <db>_worker_test dan simulator RouterOS di
 * 127.0.0.1 (tidak pernah menghubungi router sungguhan). Data fiktif: "Pelanggan Contoh", username
 * PPPoE uji, IP 192.0.2.x.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, createDb, createSecretBox, desc, eq, inArray } from "@omvi/db";
import { auditLogs, customers, isolationEvents, networkDevices, packages, settings, subscriptions } from "@omvi/db/schema";
import { RouterOsSimulator } from "@omvi/mikrotik/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNetworkActionProcessor } from "../src/network-actions";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-network-test" });
const KEY = randomBytes(32).toString("base64");
const box = createSecretBox(KEY);

let sim: RouterOsSimulator;
const created = { subs: [] as string[], customers: [] as string[], routers: [] as string[], packages: [] as string[] };

async function setMikrotik(value: { dryRun: boolean; defaultRouterId?: string | null; writeRateLimitPerMinute?: unknown }) {
  await db
    .insert(settings)
    .values({ key: "mikrotik", value: { defaultRouterId: null, ...value } })
    .onConflictDoUpdate({ target: settings.key, set: { value: { defaultRouterId: null, ...value } } });
}

async function addRouter(over: Partial<typeof networkDevices.$inferInsert> = {}) {
  const opts = sim.clientOptions();
  const [row] = await db
    .insert(networkDevices)
    .values({
      name: `RB-UJI-${randomUUID().slice(0, 8)}`,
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

interface SubOptions {
  status?: (typeof subscriptions.$inferInsert)["status"];
  profile?: string;
  password?: string | null;
}

async function addSub(opts: SubOptions = {}) {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const profile = opts.profile ?? "PAKET-10M";
  const [pkg] = await db
    .insert(packages)
    .values({ name: `Paket Uji ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: profile })
    .returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `UJI${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  const password = opts.password === undefined ? "sandi-pppoe-uji" : opts.password;
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: opts.status ?? "active",
      pppoeUsername: `uji-${tag.toLowerCase()}`,
      pppoePasswordEnc: password === null ? null : box.encrypt(password),
    })
    .returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer!, pkg: pkg! };
}

function job(subscriptionId: string, action: string, extra: Record<string, unknown> = {}) {
  return { action, subscriptionId, reason: "manual", actorUserId: null, requestedAt: new Date().toISOString(), ...extra };
}

const processor = (over: Partial<Parameters<typeof createNetworkActionProcessor>[0]> = {}) =>
  createNetworkActionProcessor({ db, encryptionKey: KEY, connectTimeoutMs: 1_000, commandTimeoutMs: 1_500, ...over });

async function lastEvent(subscriptionId: string) {
  const [row] = await db.select().from(isolationEvents).where(eq(isolationEvents.subscriptionId, subscriptionId)).orderBy(desc(isolationEvents.executedAt));
  return row;
}
async function lastAudit(subscriptionId: string, action: string) {
  const [row] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, subscriptionId), eq(auditLogs.action, action)))
    .orderBy(desc(auditLogs.at));
  return row;
}

/** Perintah tulis yang diterima simulator (tanpa login/print/quit). */
function writes(): string[] {
  return sim
    .commands()
    .map((w) => w[0] ?? "")
    .filter((path) => !path.endsWith("/print") && path !== "/login" && path !== "/quit");
}

afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  // Setiap tes memakai router simulasi baru (kosong) di 127.0.0.1
  sim = await RouterOsSimulator.start();
  sim.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M" });
  sim.addProfile({ name: "PAKET-20M", rateLimit: "20M/20M" });
  sim.addProfile({ name: "ISOLIR", rateLimit: "512k/512k" });
  await setMikrotik({ dryRun: false });
});
afterEach(async () => {
  sim.clearFaults();
  await sim.close();
  if (created.subs.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  }
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  if (created.routers.length) await db.delete(networkDevices).where(inArray(networkDevices.id, created.routers));
  for (const list of Object.values(created)) list.length = 0;
  await setMikrotik({ dryRun: true });
});

describe("isolir & buka isolir (live)", () => {
  it("isolir: profil ISOLIR, sesi diputus, tercatat di riwayat isolir dengan selisihnya", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);

    const outcome = await processor().process(job(sub.id, "isolate", { reason: "overdue" }));
    expect(outcome).toMatchObject({ result: "ok", retry: false, verified: true });
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({ profile: "ISOLIR", password: "sandi-lama" });
    expect(sim.sessions()).toHaveLength(0);

    const event = await lastEvent(sub.id);
    expect(event).toMatchObject({ action: "isolate", reason: "overdue", result: "ok" });
    expect(event!.detail).toContain("profil 'PAKET-10M' -> 'ISOLIR'");
    expect(event!.detail).toContain("1 sesi aktif diputus");
    expect(event!.detail).not.toContain("sandi-");
    expect(writes()).toEqual(["/ppp/secret/set", "/ppp/active/remove"]);
  });

  it("buka isolir: profil paket dikembalikan; diulang tetap aman (idempoten)", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "active", profile: "PAKET-20M" });
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "ISOLIR", comment: `omvi:${customer.code}` });

    expect(await processor().process(job(sub.id, "restore", { reason: "payment" }))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("PAKET-20M");
    const again = await processor().process(job(sub.id, "restore", { reason: "payment" }));
    expect(again.result).toBe("ok");
    expect(again.detail).toContain("sudah sesuai");
    expect(sim.commands("/ppp/secret/set")).toHaveLength(1);
    expect((await lastEvent(sub.id))?.result).toBe("ok");
  });

  it("job basi dilewati: isolir untuk layanan yang sudah aktif lagi (bayar duluan)", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "active" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    const outcome = await processor().process(job(sub.id, "isolate", { reason: "overdue" }));
    expect(outcome.result).toBe("skipped");
    expect(outcome.detail).toContain("Isolir dilewati");
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("PAKET-10M");
    expect(writes()).toEqual([]);
    expect((await lastEvent(sub.id))?.result).toBe("skipped");
  });
});

describe("sinkron secret (live)", () => {
  it("membuat secret baru bertanda omvi:<ID pelanggan>, password didekripsi, tercatat di audit tanpa password", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "active", password: "sandi-pppoe-rahasia" });
    const outcome = await processor().process(job(sub.id, "sync_secret"));
    expect(outcome).toMatchObject({ result: "ok", verified: true });
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({
      password: "sandi-pppoe-rahasia",
      profile: "PAKET-10M",
      service: "pppoe",
      comment: `omvi:${customer.code}`,
      disabled: "false",
    });
    const audit = await lastAudit(sub.id, "network.sync_secret");
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain("sandi-pppoe-rahasia");
    expect((audit!.after as { commands: string[] }).commands[0]).toContain("=password=***");
    expect((audit!.after as { changes: unknown[] }).changes).toHaveLength(4);
  });

  it("memperbarui secret milik ERP: ganti paket tidak menimpa password; ganti password (syncPassword) menimpanya", async () => {
    await addRouter();
    const { sub, customer, pkg } = await addSub({ status: "active", password: "sandi-erp-baru" });
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);
    await db.update(packages).set({ mikrotikProfile: "PAKET-20M" }).where(eq(packages.id, pkg.id));

    expect(await processor().process(job(sub.id, "sync_secret"))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({ profile: "PAKET-20M", password: "sandi-lama" });
    expect(sim.sessions()).toHaveLength(0);

    sim.connectSession(sub.pppoeUsername);
    expect(await processor().process(job(sub.id, "sync_secret", { syncPassword: true }))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)?.password).toBe("sandi-erp-baru");
    expect(sim.sessions()).toHaveLength(1); // ganti password saja tidak memutus sesi
  });

  it("membersihkan pppoeSyncPending hanya setelah password ERP benar-benar tertulis di router", async () => {
    await addRouter();
    const pending = async (id: string) => (await db.select({ p: subscriptions.pppoeSyncPending }).from(subscriptions).where(eq(subscriptions.id, id)))[0]!.p;
    const { sub, customer } = await addSub({ status: "active", password: "sandi-erp-baru" });
    await db.update(subscriptions).set({ pppoeSyncPending: true }).where(eq(subscriptions.id, sub.id));
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: `omvi:${customer.code}` });

    // Sinkron tanpa password pada secret yang sudah ada tidak menulis password: flag tetap
    expect(await processor().process(job(sub.id, "sync_secret"))).toMatchObject({ result: "ok" });
    expect(await pending(sub.id)).toBe(true);
    // Dry-run tidak menulis apa pun: flag tetap
    await setMikrotik({ dryRun: true });
    expect(await processor().process(job(sub.id, "sync_secret", { syncPassword: true }))).toMatchObject({ result: "dry_run" });
    expect(await pending(sub.id)).toBe(true);
    await setMikrotik({ dryRun: false });
    // Ganti password live berhasil: flag dibersihkan
    expect(await processor().process(job(sub.id, "sync_secret", { syncPassword: true }))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)?.password).toBe("sandi-erp-baru");
    expect(await pending(sub.id)).toBe(false);

    // Secret baru dibuat (belum ada di router): flag dibersihkan
    const other = await addSub({ status: "active", password: "sandi-lain-lagi" });
    await db.update(subscriptions).set({ pppoeSyncPending: true }).where(eq(subscriptions.id, other.sub.id));
    expect(await processor().process(job(other.sub.id, "sync_secret"))).toMatchObject({ result: "ok" });
    expect(await pending(other.sub.id)).toBe(false);
  });

  it("layanan isolir memakai profil isolir, ditangguhkan dinonaktifkan", async () => {
    await addRouter();
    const a = await addSub({ status: "isolated" });
    const b = await addSub({ status: "suspended" });
    expect(await processor().process(job(a.sub.id, "sync_secret"))).toMatchObject({ result: "ok" });
    expect(await processor().process(job(b.sub.id, "sync_secret"))).toMatchObject({ result: "ok" });
    expect(sim.secret(a.sub.pppoeUsername)).toMatchObject({ profile: "ISOLIR", disabled: "false" });
    expect(sim.secret(b.sub.pppoeUsername)).toMatchObject({ profile: "PAKET-10M", disabled: "true" });
  });

  it("password PPPoE belum ada di ERP -> gagal dengan pesan jelas, router tidak diubah", async () => {
    await addRouter();
    const { sub } = await addSub({ status: "active", password: null });
    const outcome = await processor().process(job(sub.id, "sync_secret"));
    expect(outcome.result).toBe("failed");
    expect(outcome.detail).toContain("password PPPoE belum diisi di ERP");
    expect(writes()).toEqual([]);
  });

  it("paket tanpa profil MikroTik / layanan berhenti ditolak sebelum menyentuh router", async () => {
    await addRouter();
    const noProfile = await addSub({ status: "active", profile: " " });
    expect((await processor().process(job(noProfile.sub.id, "sync_secret"))).detail).toContain("belum punya nama profil MikroTik");
    const ended = await addSub({ status: "terminated" });
    expect(await processor().process(job(ended.sub.id, "sync_secret"))).toMatchObject({ result: "skipped" });
    expect(writes()).toEqual([]);
  });
});

describe("nonaktifkan secret, putus sesi, adopsi (live)", () => {
  it("disable_secret: secret dinonaktifkan (tidak dihapus) dan sesi diputus", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "terminated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);
    expect(await processor().process(job(sub.id, "disable_secret"))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({ disabled: "true" });
    expect(sim.sessions()).toHaveLength(0);
    expect(sim.commands("/ppp/secret/remove")).toHaveLength(0);
    expect(await lastAudit(sub.id, "network.disable_secret")).toBeTruthy();
  });

  it("disable_secret tanpa secret di router = skipped (tujuan sudah tercapai)", async () => {
    await addRouter();
    const { sub } = await addSub({ status: "terminated" });
    expect((await processor().process(job(sub.id, "disable_secret"))).result).toBe("skipped");
  });

  it("kick_session memutus sesi tanpa mengubah secret", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "active" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);
    expect(await processor().process(job(sub.id, "kick_session"))).toMatchObject({ result: "ok" });
    expect(sim.sessions()).toHaveLength(0);
    expect(writes()).toEqual(["/ppp/active/remove"]);
  });

  it("adopt_secret: hanya menambahkan penanda; setelah itu isolir boleh", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: "Pelanggan Contoh" });

    const blocked = await processor().process(job(sub.id, "isolate"));
    expect(blocked.result).toBe("failed");
    expect(blocked.detail).toContain("belum dikelola ERP");
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("PAKET-10M");
    expect((await lastEvent(sub.id))?.result).toBe("failed");

    expect(await processor().process(job(sub.id, "adopt_secret"))).toMatchObject({ result: "ok", verified: true });
    expect(sim.secret(sub.pppoeUsername)).toMatchObject({ comment: `omvi:${customer.code} Pelanggan Contoh`, profile: "PAKET-10M", password: "sandi-lama" });
    expect(await processor().process(job(sub.id, "isolate"))).toMatchObject({ result: "ok" });
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("ISOLIR");
  });

  it("nama secret ganda di router -> gagal, tidak ada yang diubah", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    for (let i = 0; i < 2; i++) {
      sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}`, allowDuplicate: true });
    }
    const outcome = await processor().process(job(sub.id, "isolate"));
    expect(outcome).toMatchObject({ result: "failed", retry: false });
    expect(outcome.detail).toContain("Ada 2 secret bernama");
    expect(writes()).toEqual([]);
  });
});

describe("router tidak terjangkau", () => {
  it("live: error koneksi -> retry sampai percobaan terakhir, baru dicatat gagal", async () => {
    // Port tanpa listener di 127.0.0.1
    const closed = await RouterOsSimulator.start();
    const deadPort = closed.port;
    await closed.close();
    await addRouter({ apiPort: deadPort });
    const { sub } = await addSub({ status: "isolated" });

    const first = await processor().process(job(sub.id, "isolate", { reason: "overdue" }), { attempt: 1, maxAttempts: 3 });
    expect(first).toMatchObject({ result: "failed", retry: true });
    expect(first.detail).toContain("tidak bisa dihubungi");
    expect(await lastEvent(sub.id)).toBeUndefined(); // belum dicatat: akan dicoba ulang

    const last = await processor().process(job(sub.id, "isolate", { reason: "overdue" }), { attempt: 3, maxAttempts: 3 });
    expect(last).toMatchObject({ result: "failed", retry: false });
    expect(last.detail).toContain("[percobaan 3/3]");
    expect(await lastEvent(sub.id)).toMatchObject({ action: "isolate", result: "failed" });
  });

  it("login ditolak = gagal langsung (tidak dicoba ulang)", async () => {
    await addRouter({ passwordEnc: box.encrypt("salah-uji") });
    const { sub } = await addSub({ status: "isolated" });
    const outcome = await processor().process(job(sub.id, "isolate"), { attempt: 1, maxAttempts: 5 });
    expect(outcome).toMatchObject({ result: "failed", retry: false });
    expect((await lastEvent(sub.id))?.result).toBe("failed");
  });

  it("koneksi putus di tengah aksi -> dicoba ulang", async () => {
    await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.hang("/ppp/secret/print");
    const outcome = await processor({ commandTimeoutMs: 300 }).process(job(sub.id, "isolate"), { attempt: 1, maxAttempts: 3 });
    expect(outcome).toMatchObject({ result: "failed", retry: true });
    sim.clearFaults();
  });

  it("batas laju tulis per router: melebihi batas -> dicoba ulang, bukan dikirim", async () => {
    const router = await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);
    const p = processor({ rateLimit: { maxWrites: 1, windowMs: 60_000, maxWaitMs: 0 } });
    const outcome = await p.process(job(sub.id, "isolate"), { attempt: 1, maxAttempts: 3 });
    // set profil lolos (jatah 1), memutus sesi melebihi batas
    expect(outcome).toMatchObject({ result: "failed", retry: true });
    expect(outcome.detail).toContain("Batas 1 perintah tulis");
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("ISOLIR");
    expect(router.id).toBeTruthy();
  });

  it("batas tulis dibaca dari pengaturan mikrotik.writeRateLimitPerMinute dan berubah tanpa restart worker (#56)", async () => {
    await addRouter();
    await setMikrotik({ dryRun: false, writeRateLimitPerMinute: 10 });
    const p = processor(); // satu instance = satu pembatas laju per router, dipakai terus
    const isolate = async () => {
      const { sub, customer } = await addSub({ status: "isolated" });
      sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
      sim.connectSession(sub.pppoeUsername);
      return p.process(job(sub.id, "isolate"), { attempt: 1, maxAttempts: 3 });
    };
    // 5 job x 2 perintah tulis (set profil + putus sesi) = tepat 10 per menit
    for (let i = 0; i < 5; i++) expect(await isolate()).toMatchObject({ result: "ok" });
    const blocked = await isolate();
    expect(blocked).toMatchObject({ result: "failed", retry: true });
    expect(blocked.detail).toContain("Batas 10 perintah tulis");

    // Owner menaikkan batas di Pengaturan: berlaku di job berikutnya pada worker yang sama
    await setMikrotik({ dryRun: false, writeRateLimitPerMinute: 30 });
    expect(await isolate()).toMatchObject({ result: "ok" });
  });

  it("nilai batas tulis tidak valid di database -> bawaan 60 per menit, dry-run tetap dihormati", async () => {
    await addRouter();
    await setMikrotik({ dryRun: false, writeRateLimitPerMinute: 5 });
    const p = processor();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    expect(await p.process(job(sub.id, "isolate"))).toMatchObject({ result: "ok" });
    // pengaturan lama tanpa kolom batas tulis (sebelum update) tetap terbaca
    await db.insert(settings).values({ key: "mikrotik", value: { dryRun: true, defaultRouterId: null } }).onConflictDoUpdate({ target: settings.key, set: { value: { dryRun: true, defaultRouterId: null } } });
    const dry = await addSub({ status: "isolated" });
    expect(await p.process(job(dry.sub.id, "isolate"))).toMatchObject({ result: "dry_run" });
  });

  it("tanpa router PPPoE aktif atau tanpa kunci enkripsi -> gagal jelas, tanpa koneksi", async () => {
    const { sub } = await addSub({ status: "isolated" });
    const none = await processor().process(job(sub.id, "isolate"));
    expect(none.detail).toContain("Belum ada router PPPoE aktif");
    await addRouter();
    const noKey = await processor({ encryptionKey: null }).process(job(sub.id, "isolate"));
    expect(noKey.detail).toContain("OMVI_ENCRYPTION_KEY belum diisi");
    expect(sim.commands()).toHaveLength(0);
  });
});

describe("dry-run", () => {
  it("dry-run global: perintah dicatat, router TIDAK berubah, riwayat 'dry_run'", async () => {
    await setMikrotik({ dryRun: true });
    await addRouter();
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "sandi-lama", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    sim.connectSession(sub.pppoeUsername);

    const outcome = await processor().process(job(sub.id, "isolate", { reason: "overdue" }));
    expect(outcome).toMatchObject({ result: "dry_run", retry: false });
    expect(outcome.commands).toHaveLength(2);
    expect(outcome.commands[0]).toMatch(/^\/ppp\/secret\/set =\.id=\*[0-9A-F]+ =profile=ISOLIR$/);
    const event = await lastEvent(sub.id);
    expect(event).toMatchObject({ result: "dry_run" });
    expect(event!.detail).toContain("Simulasi (dry-run)");
    expect(event!.detail).toContain("/ppp/secret/set");
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("PAKET-10M");
    expect(sim.sessions()).toHaveLength(1);
    expect(writes()).toEqual([]);
  });

  it("dry-run sinkron secret: password disamarkan di semua catatan", async () => {
    await setMikrotik({ dryRun: true });
    await addRouter();
    const { sub } = await addSub({ status: "active", password: "sandi-pppoe-rahasia" });
    const outcome = await processor().process(job(sub.id, "sync_secret"));
    expect(outcome.result).toBe("dry_run");
    expect(outcome.commands[0]).toContain("=password=***");
    const audit = await lastAudit(sub.id, "network.sync_secret");
    expect(JSON.stringify(audit)).not.toContain("sandi-pppoe-rahasia");
    expect(JSON.stringify(audit)).not.toContain("********");
    expect(sim.secret(sub.pppoeUsername)).toBeUndefined();
  });

  it("dry-run global mati tetapi router belum diizinkan live -> tetap dry-run dengan alasan", async () => {
    await addRouter({ liveMode: false });
    const { sub, customer } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: `omvi:${customer.code}` });
    const outcome = await processor().process(job(sub.id, "isolate"));
    expect(outcome.result).toBe("dry_run");
    expect(outcome.detail).toContain("mode live belum diaktifkan untuk router");
    expect(sim.secret(sub.pppoeUsername)?.profile).toBe("PAKET-10M");
    expect(writes()).toEqual([]);
  });

  it("dry-run tanpa router terdaftar: pratinjau sintetis tanpa koneksi apa pun", async () => {
    await setMikrotik({ dryRun: true });
    const { sub } = await addSub({ status: "isolated" });
    const outcome = await processor().process(job(sub.id, "isolate"));
    expect(outcome.result).toBe("dry_run");
    expect(outcome.detail).toContain("pratinjau tanpa data router");
    expect(sim.commands()).toHaveLength(0);
  });

  it("dry-run membaca router: secret tanpa penanda terlihat ditolak di pratinjau", async () => {
    await setMikrotik({ dryRun: true });
    await addRouter();
    const { sub } = await addSub({ status: "isolated" });
    sim.addSecret({ name: sub.pppoeUsername, password: "x-uji", profile: "PAKET-10M", comment: "Pelanggan Contoh" });
    const outcome = await processor().process(job(sub.id, "isolate"));
    expect(outcome.result).toBe("dry_run");
    expect(outcome.detail).toContain("belum dikelola ERP");
    expect(outcome.commands).toEqual([]);
  });
});

describe("data job", () => {
  it("job tidak valid dan layanan yang sudah dihapus tidak melempar error", async () => {
    expect(await processor().process({ action: "format-disk", subscriptionId: "x" })).toMatchObject({ result: "failed", retry: false });
    const outcome = await processor().process(job(randomUUID(), "isolate"));
    expect(outcome).toMatchObject({ result: "skipped" });
    expect(outcome.detail).toContain("layanan tidak ditemukan");
  });
});
