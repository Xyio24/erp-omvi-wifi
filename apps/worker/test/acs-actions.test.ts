/**
 * Pemroses aksi GenieACS terhadap database uji <db>_worker_test dan NBI GenieACS palsu di 127.0.0.1 (tidak pernah
 * menghubungi layanan sungguhan). Data fiktif: "Pelanggan Contoh", SN ZTEG0000xxxx, username *@omvi.test.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ACS_CREDENTIALS_KEY, ACS_MANUAL_UNLINK_NOTE, ACS_SYNC_STATE_KEY, ACS_WRITE_STALE_MS, type AcsAction } from "@omvi/core";
import { createDb, createSecretBox, eq } from "@omvi/db";
import { acsActionRuns, acsDevices, auditLogs, customers, onuDevices, ontModels, packages, settings, subscriptions } from "@omvi/db/schema";
import { fixtureF609Tr098, fixtureF670lTr098, fixtureF672yTr181, startFakeNbi, type FakeNbi } from "@omvi/genieacs/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAcsActionProcessor } from "../src/acs-actions";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-acs-test" });
const KEY = randomBytes(32).toString("base64");
const box = createSecretBox(KEY);

const NBI_USER = "nbi-uji";
const NBI_PASSWORD = "sandi-nbi-uji-77";
const NEW_WIFI_PASSWORD = "WifiBaru-Uji-123";
const F609 = "00259E-F609-ZTEG00000001";
const F670 = "00259E-F670L-ZTEG00000002";
const F672 = "00259E-F672Y-ZTEG00000003";

let nbi: FakeNbi;
const created = { subs: [] as string[], customers: [] as string[], packages: [] as string[], onus: [] as string[], models: [] as string[] };

async function setSetting(key: string, value: Record<string, unknown>) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
const acsSettings = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  nbiUrl: nbi.url,
  refreshMinutes: 15,
  staleInformHours: 24,
  liveWrites: false,
  wifiChangeVia: "acs",
  ...over,
});

async function addSub(opts: { sn?: string; pppoe?: string } = {}) {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const [pkg] = await db.insert(packages).values({ name: `Paket ACS ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: "PAKET-10M" }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `ACS${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  let onuDeviceId: string | null = null;
  if (opts.sn) {
    const [model] = await db.insert(ontModels).values({ name: `Model ACS ${tag}`, prefix: `A${tag}` }).returning();
    created.models.push(model!.id);
    const [onu] = await db.insert(onuDevices).values({ assetCode: `AC-${tag}`, modelId: model!.id, gponSn: opts.sn, status: "installed" }).returning();
    created.onus.push(onu!.id);
    onuDeviceId = onu!.id;
  }
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status: "active", pppoeUsername: opts.pppoe ?? `acs${tag.toLowerCase()}@omvi.test`, onuDeviceId })
    .returning();
  created.subs.push(sub!.id);
  return sub!;
}

async function addRun(action: AcsAction, over: Partial<typeof acsActionRuns.$inferInsert> = {}, secret?: Record<string, unknown>) {
  const [run] = await db
    .insert(acsActionRuns)
    .values({ action, params: {}, actorLabel: "Penguji", secretPayloadEnc: secret ? box.encrypt(JSON.stringify(secret)) : null, ...over })
    .returning();
  return run!;
}
const reload = async (id: string) => (await db.select().from(acsActionRuns).where(eq(acsActionRuns.id, id)))[0]!;
const device = async (acsId: string) => (await db.select().from(acsDevices).where(eq(acsDevices.acsId, acsId)))[0];

const processor = (over: Partial<Parameters<typeof createAcsActionProcessor>[0]> = {}) =>
  createAcsActionProcessor({ db, encryptionKey: KEY, timeoutMs: 1_500, taskWaitMs: 1_000, ...over });

async function syncAndGet() {
  const p = processor();
  const run = await addRun("sync");
  const out = await p.process({ runId: run.id });
  expect(out.status, out.detail).toBe("ok");
  return { run: await reload(run.id), p };
}

beforeAll(async () => {
  nbi = await startFakeNbi({ devices: [fixtureF609Tr098(), fixtureF670lTr098(), fixtureF672yTr181()], auth: { username: NBI_USER, password: NBI_PASSWORD } });
});

beforeEach(async () => {
  nbi.reset();
  await setSetting("genieacs", acsSettings());
  await setSetting(ACS_CREDENTIALS_KEY, { usernameEnc: box.encrypt(NBI_USER), passwordEnc: box.encrypt(NBI_PASSWORD) });
});

afterEach(async () => {
  await db.delete(acsActionRuns);
  await db.delete(acsDevices);
  await db.delete(auditLogs).where(eq(auditLogs.actorLabel, "Penguji"));
  await db.delete(settings).where(eq(settings.key, ACS_SYNC_STATE_KEY));
  if (created.subs.length) for (const id of created.subs) await db.delete(subscriptions).where(eq(subscriptions.id, id));
  for (const id of created.onus) await db.delete(onuDevices).where(eq(onuDevices.id, id));
  for (const id of created.models) await db.delete(ontModels).where(eq(ontModels.id, id));
  for (const id of created.customers) await db.delete(customers).where(eq(customers.id, id));
  for (const id of created.packages) await db.delete(packages).where(eq(packages.id, id));
  for (const list of Object.values(created)) list.length = 0;
});

afterAll(async () => {
  await db.delete(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY));
  await setSetting("genieacs", { enabled: false, nbiUrl: "", refreshMinutes: 15, staleInformHours: 24, liveWrites: false, wifiChangeVia: "olt" });
  await nbi.close();
  await pool.end();
});

describe("integrasi mati atau salah konfigurasi", () => {
  it("mati: semua aksi gagal dengan pesan jelas dan TIDAK ada permintaan ke NBI", async () => {
    await setSetting("genieacs", acsSettings({ enabled: false }));
    const p = processor();
    for (const action of ["test_connection", "sync", "refresh", "reboot", "wifi"] as const) {
      const run = await addRun(action);
      const out = await p.process({ runId: run.id });
      expect(out.status).toBe("failed");
      const row = await reload(run.id);
      expect(row.error).toMatch(/belum diaktifkan/);
      expect(row.secretPayloadEnc).toBeNull();
    }
    expect(nbi.requests).toHaveLength(0);
  });

  it("denyut penjadwal saat mati dilewati tanpa permintaan jaringan", async () => {
    await setSetting("genieacs", acsSettings({ enabled: false }));
    const out = await processor().process({ tick: true });
    expect(out).toMatchObject({ status: "ok", runId: null });
    expect(out.detail).toMatch(/nonaktif/);
    expect(nbi.requests).toHaveLength(0);
  });

  it("alamat NBI publik di database (lewat jalur selain API) dianggap tidak sah: tidak ada permintaan", async () => {
    await setSetting("genieacs", acsSettings({ nbiUrl: "http://8.8.8.8:7557" }));
    const run = await addRun("test_connection");
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    expect(nbi.requests).toHaveLength(0);
  });

  it("job tidak valid / run tidak ada", async () => {
    const p = processor();
    expect((await p.process({ foo: 1 })).status).toBe("failed");
    expect((await p.process({ runId: randomUUID() })).detail).toMatch(/tidak ditemukan/);
  });
});

describe("tes koneksi", () => {
  it("berhasil dengan kredensial benar (Basic auth ke NBI palsu)", async () => {
    const run = await addRun("test_connection");
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("ok");
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "ok", mode: "live", attempts: 1 });
    expect(row.result).toMatchObject({ reachable: true, usesCredentials: true });
    expect(nbi.requests.every((r) => r.method === "GET")).toBe(true);
    expect(nbi.writeRequests()).toHaveLength(0);
  });

  it("kredensial salah: gagal dengan pesan kredensial ditolak", async () => {
    await setSetting(ACS_CREDENTIALS_KEY, { usernameEnc: box.encrypt(NBI_USER), passwordEnc: box.encrypt("salah") });
    const run = await addRun("test_connection");
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/Kredensial NBI/);
  });

  it("tanpa kunci enkripsi di worker: kredensial tidak bisa dibuka", async () => {
    const run = await addRun("test_connection");
    expect((await processor({ encryptionKey: null }).process({ runId: run.id })).status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/OMVI_ENCRYPTION_KEY/);
  });

  it("NBI mati: gagal (tidak terjangkau)", async () => {
    // port bebas yang baru ditutup (port 9 ditolak fetch sebagai "bad port")
    const free = await new Promise<number>((resolve) => {
      const srv = createServer();
      srv.listen(0, "127.0.0.1", () => {
        const { port } = srv.address() as AddressInfo;
        srv.close(() => resolve(port));
      });
    });
    await setSetting("genieacs", acsSettings({ nbiUrl: `http://127.0.0.1:${free}` }));
    const run = await addRun("test_connection");
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/tidak bisa dihubungi/);
  });
});

describe("sinkron perangkat + penautan", () => {
  it("menyalin perangkat dan menautkan lewat SN ONT dan username PPPoE; konflik tidak ditautkan", async () => {
    const bySerial = await addSub({ sn: "ZTEG00000001" });
    const byPppoe = await addSub({ pppoe: "contoh0002@omvi.test" });
    // F672Y: SN cocok layanan A, tetapi username PPPoE milik layanan B -> konflik
    const conflictA = await addSub({ sn: "ZTEG00000003" });
    const conflictB = await addSub({ pppoe: "contoh0003@omvi.test" });
    const { run } = await syncAndGet();
    expect(run.result).toMatchObject({ total: 3, created: 3 });

    expect(await device(F609)).toMatchObject({ subscriptionId: bySerial.id, linkSource: "auto_serial", productClass: "F609", serialNumber: "ZTEG00000001", linkConflict: null });
    expect(await device(F670)).toMatchObject({ subscriptionId: byPppoe.id, linkSource: "auto_pppoe" });
    expect(await device(F672)).toMatchObject({ subscriptionId: null, linkSource: null });
    expect((await device(F672))!.linkConflict).toMatch(/berbeda/);
    expect(conflictA.id).not.toBe(conflictB.id);

    const f670 = (await device(F670))!;
    expect(f670.snapshot).toMatchObject({ dataModel: "tr098", productClass: "F670L" });
    expect(f670.lastInformAt).toBeInstanceOf(Date);
    // password WiFi/PPPoE tidak ikut snapshot
    expect(JSON.stringify(f670.snapshot)).not.toMatch(/sandi-/);

    const [state] = await db.select().from(settings).where(eq(settings.key, ACS_SYNC_STATE_KEY));
    expect(state!.value).toMatchObject({ lastStatus: "ok", lastError: null, deviceCount: 3 });
  });

  it("sinkron ulang idempoten; tautan manual tidak ditimpa; yang dilepas manual tidak ditautkan ulang otomatis", async () => {
    const auto = await addSub({ sn: "ZTEG00000001" });
    const manualTarget = await addSub();
    const { p } = await syncAndGet();
    const first = (await device(F609))!;
    expect(first.subscriptionId).toBe(auto.id);

    // tautan manual ke layanan lain menang atas penautan otomatis
    await db.update(acsDevices).set({ subscriptionId: manualTarget.id, linkSource: "manual" }).where(eq(acsDevices.acsId, F609));
    let run = await addRun("sync");
    await p.process({ runId: run.id });
    expect(await device(F609)).toMatchObject({ subscriptionId: manualTarget.id, linkSource: "manual" });
    expect(await db.select().from(acsDevices)).toHaveLength(3);

    // dilepas manual: tidak ditautkan ulang walau SN cocok
    await db.update(acsDevices).set({ subscriptionId: null, linkSource: null, linkConflict: ACS_MANUAL_UNLINK_NOTE }).where(eq(acsDevices.acsId, F609));
    run = await addRun("sync");
    await p.process({ runId: run.id });
    expect(await device(F609)).toMatchObject({ subscriptionId: null, linkConflict: ACS_MANUAL_UNLINK_NOTE });
  });

  /** Db yang menjalankan `hook` sekali tepat sebelum upsert perangkat pertama (setelah sinkron membaca tautan lama). */
  function racingDb(hook: () => Promise<void>): typeof db {
    let fired: Promise<void> | null = null;
    const once = () => (fired ??= hook());
    const wrap = (builder: any): any =>
      new Proxy(builder, {
        get(target, key) {
          const member = target[key];
          if (typeof member !== "function") return member;
          if (key === "returning") {
            return (...args: unknown[]) => {
              const query = member.apply(target, args);
              return { then: (res: any, rej: any) => once().then(() => query).then(res, rej) };
            };
          }
          return (...args: unknown[]) => {
            const next = member.apply(target, args);
            return next && typeof next === "object" ? wrap(next) : next;
          };
        },
      });
    return new Proxy(db, {
      get(target, key) {
        const member = (target as any)[key];
        if (typeof member !== "function") return member;
        if (key === "insert") return (...args: unknown[]) => wrap(member.apply(target, args));
        return member.bind(target);
      },
    });
  }

  it("tautan manual yang dibuat SAAT sinkron berjalan tidak tertimpa tautan otomatis lama", async () => {
    const auto = await addSub({ sn: "ZTEG00000001" });
    const manualTarget = await addSub();
    await syncAndGet();
    expect((await device(F609))!.subscriptionId).toBe(auto.id);
    const p = processor({
      db: racingDb(async () => {
        await db.update(acsDevices).set({ subscriptionId: manualTarget.id, linkSource: "manual", linkConflict: null }).where(eq(acsDevices.acsId, F609));
      }),
    });
    const run = await addRun("sync");
    expect((await p.process({ runId: run.id })).status).toBe("ok");
    expect(await device(F609)).toMatchObject({ subscriptionId: manualTarget.id, linkSource: "manual" });
  });

  it("lepas-tautan manual yang terjadi SAAT sinkron berjalan tidak ditautkan ulang", async () => {
    await addSub({ sn: "ZTEG00000001" });
    await syncAndGet();
    const p = processor({
      db: racingDb(async () => {
        await db.update(acsDevices).set({ subscriptionId: null, linkSource: null, linkedAt: null, linkConflict: ACS_MANUAL_UNLINK_NOTE }).where(eq(acsDevices.acsId, F609));
      }),
    });
    const run = await addRun("sync");
    expect((await p.process({ runId: run.id })).status).toBe("ok");
    expect(await device(F609)).toMatchObject({ subscriptionId: null, linkConflict: ACS_MANUAL_UNLINK_NOTE });
  });

  it("perubahan tautan otomatis dari sinkron tetap diterapkan bila baris tidak berubah selama sinkron", async () => {
    const { p } = await syncAndGet();
    expect((await device(F609))!.subscriptionId).toBeNull();
    const later = await addSub({ sn: "ZTEG00000001" });
    const run = await addRun("sync");
    await p.process({ runId: run.id });
    expect(await device(F609)).toMatchObject({ subscriptionId: later.id, linkSource: "auto_serial" });
  });

  it("satu layanan tidak ditautkan ke dua perangkat (yang kedua jadi konflik)", async () => {
    // layanan yang SN-nya sama dengan F609 dan username sama dengan F670L: SN & PPPoE untuk dua perangkat berbeda
    const sub = await addSub({ sn: "ZTEG00000001", pppoe: "contoh0002@omvi.test" });
    await syncAndGet();
    const linked = [await device(F609), await device(F670)].filter((d) => d?.subscriptionId === sub.id);
    expect(linked).toHaveLength(1);
    const other = [await device(F609), await device(F670)].find((d) => d?.subscriptionId !== sub.id)!;
    expect(other.linkConflict).toBeTruthy();
  });

  it("layanan berhenti tidak ditautkan", async () => {
    const sub = await addSub({ sn: "ZTEG00000001" });
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, sub.id));
    await syncAndGet();
    expect((await device(F609))!.subscriptionId).toBeNull();
  });

  it("kegagalan NBI tercatat di status sinkron", async () => {
    nbi.failNext(500);
    const run = await addRun("sync");
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    const [state] = await db.select().from(settings).where(eq(settings.key, ACS_SYNC_STATE_KEY));
    expect(state!.value).toMatchObject({ lastStatus: "failed" });
  });

  it("denyut penjadwal menyinkronkan bila menyala", async () => {
    const out = await processor().process({ tick: true });
    expect(out.status).toBe("ok");
    expect(out.detail).toMatch(/3 perangkat/);
    expect(await db.select().from(acsDevices)).toHaveLength(3);
  });

  it("banyak perangkat: halaman NBI dibaca berurutan", async () => {
    const many = await startFakeNbi({ devices: Array.from({ length: 450 }, (_, i) => fixtureF609Tr098({ serial: `ZTEG${String(i).padStart(8, "0")}`, pppoeUsername: `x${i}@omvi.test` })) });
    try {
      await setSetting("genieacs", acsSettings({ nbiUrl: many.url }));
      await db.delete(settings).where(eq(settings.key, ACS_CREDENTIALS_KEY));
      const run = await addRun("sync");
      expect((await processor({ timeoutMs: 10_000 }).process({ runId: run.id })).status).toBe("ok");
      expect((await db.select().from(acsDevices)).length).toBe(450);
      expect(many.requests.filter((r) => r.url.startsWith("/devices")).length).toBe(3);
    } finally {
      await many.close();
    }
    // 450 upsert berurutan ke Postgres: lambat (puluhan detik) saat database dipakai proses lain, jadi batasnya longgar
  }, 120_000);
});

describe("segarkan satu perangkat", () => {
  it("meminta ONT melapor ulang lalu menyalin snapshot terbaru", async () => {
    await syncAndGet();
    const dev = (await device(F609))!;
    // ONT sekarang punya SSID baru di sisi ACS
    const doc = nbi.devices.get(F609) as Record<string, any>;
    doc.InternetGatewayDevice.LANDevice["1"].WLANConfiguration["1"].SSID._value = "SSID-Segar";
    const run = await addRun("refresh", { deviceId: dev.id });
    expect((await processor().process({ runId: run.id })).status).toBe("ok");
    expect((await device(F609))!.snapshot!.wifi[0]!.ssid).toBe("SSID-Segar");
    expect(nbi.tasks.map((t) => t.body.name)).toEqual(["getParameterValues"]);
    expect(nbi.writeRequests()).toHaveLength(0);
  });

  it("ONT tidak terjangkau: tugas baca mengantre dan hasil mencatatnya", async () => {
    await syncAndGet();
    const dev = (await device(F609))!;
    nbi.unreachable.add(F609);
    const run = await addRun("refresh", { deviceId: dev.id });
    await processor().process({ runId: run.id });
    expect((await reload(run.id)).result).toMatchObject({ queued: true });
  });
});

describe("reboot", () => {
  async function setup() {
    await syncAndGet();
    const dev = (await device(F609))!;
    const run = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609 } });
    return { dev, run };
  }

  it("dry-run (liveWrites mati): TIDAK ada permintaan tulis ke NBI", async () => {
    const { run } = await setup();
    nbi.requests.length = 0;
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("dry_run");
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "dry_run", mode: "dry_run" });
    expect(row.result).toMatchObject({ dryRun: true, wouldSend: ["reboot"] });
    expect(nbi.requests).toHaveLength(0);
    expect(nbi.tasks).toHaveLength(0);
  });

  it("live (liveWrites menyala): reboot dikirim ke ONT dan tercatat di audit", async () => {
    const { run } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("ok");
    expect(nbi.tasks.filter((t) => t.body.name === "reboot")).toHaveLength(1);
    expect(await reload(run.id)).toMatchObject({ status: "ok", mode: "live" });
    const logs = await db.select().from(auditLogs).where(eq(auditLogs.action, "acs.reboot"));
    expect(logs.length).toBe(1);
  });

  it("live, ONT offline: tugas mengantre di ACS", async () => {
    const { run } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    nbi.unreachable.add(F609);
    await processor().process({ runId: run.id });
    expect((await reload(run.id)).result).toMatchObject({ queued: true, taskStatus: "queued" });
  });

  it("live, NBI tidak menjawab: gagal dengan hasil tidak pasti dan TIDAK diulang", async () => {
    const { run } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    nbi.hangNext();
    const out = await processor({ timeoutMs: 300 }).process({ runId: run.id });
    expect(out.status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/tidak pasti/);
    expect(out.retry).toBe(false);
  });

  it("run yang sudah selesai tidak dijalankan ulang; run 'running' (worker mati) gagal tanpa menulis", async () => {
    const { dev, run } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const p = processor();
    await p.process({ runId: run.id });
    const sent = nbi.tasks.length;
    expect((await p.process({ runId: run.id })).detail).toMatch(/sudah selesai/);
    expect(nbi.tasks).toHaveLength(sent);

    const stuck = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609 }, status: "running" });
    const out = await p.process({ runId: stuck.id });
    expect(out.status).toBe("failed");
    expect((await reload(stuck.id)).error).toMatch(/tidak pasti/);
    expect(nbi.tasks).toHaveLength(sent);
  });

  it("run tulis yang menunggu lebih dari batas umur: kedaluwarsa, TIDAK dikirim walau live menyala", async () => {
    const { dev } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const old = new Date(Date.now() - ACS_WRITE_STALE_MS - 60_000);
    const run = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609 }, createdAt: old });
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("failed");
    expect(await reload(run.id)).toMatchObject({ status: "failed", mode: null });
    expect((await reload(run.id)).error).toMatch(/kedaluwarsa/);
    expect(nbi.tasks).toHaveLength(0);
    // yang masih segar tetap jalan
    const fresh = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609 }, createdAt: new Date(Date.now() - 60_000) });
    expect((await processor().process({ runId: fresh.id })).status).toBe("ok");
  });

  it("run yang diminta saat dry-run tidak berubah menjadi live setelah liveWrites dinyalakan", async () => {
    const { dev } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const run = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609, requestedMode: "dry_run" } });
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/masih dry-run/);
    expect(nbi.tasks).toHaveLength(0);
    // diminta saat live: dikirim
    const live = await addRun("reboot", { deviceId: dev.id, params: { acsId: F609, requestedMode: "live" } });
    expect((await processor().process({ runId: live.id })).status).toBe("ok");
    expect(nbi.tasks.filter((t) => t.body.name === "reboot")).toHaveLength(1);
  });

  it("perangkat pada permintaan tidak cocok dengan perangkat tertaut: ditolak", async () => {
    const { dev } = await setup();
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const run = await addRun("reboot", { deviceId: dev.id, params: { acsId: F670 } });
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    expect(nbi.tasks).toHaveLength(0);
  });
});

describe("ganti WiFi", () => {
  async function setup(params: Record<string, unknown> = { band: "all", ssid: "Baru-Contoh", passwordChanged: true }, pass: string | null = NEW_WIFI_PASSWORD) {
    await syncAndGet();
    const dev = (await device(F670))!;
    nbi.requests.length = 0;
    const run = await addRun("wifi", { deviceId: dev.id, params: { acsId: F670, ...params } }, pass ? { password: pass } : undefined);
    return { dev, run };
  }

  it("dry-run: membaca perangkat, merencanakan, tetapi TIDAK menulis dan tidak membocorkan password", async () => {
    const { run } = await setup();
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("dry_run");
    const row = await reload(run.id);
    expect(row.mode).toBe("dry_run");
    expect(row.result).toMatchObject({ dryRun: true, bands: ["2.4", "5"], passwordChanged: true });
    expect(row.result!.wouldWrite).toEqual([
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.SSID",
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1.KeyPassphrase",
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.SSID",
      "InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase",
    ]);
    expect(nbi.writeRequests()).toHaveLength(0);
    expect(nbi.tasks).toHaveLength(0);
    expect(row.secretPayloadEnc).toBeNull();
    expect(JSON.stringify(row)).not.toContain(NEW_WIFI_PASSWORD);
    expect(JSON.stringify(await db.select().from(auditLogs).where(eq(auditLogs.actorLabel, "Penguji")))).not.toContain(NEW_WIFI_PASSWORD);
  });

  it("live: SSID dan password ditulis di kedua band, diverifikasi, dan password tidak tersimpan di mana pun", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const { run } = await setup();
    const out = await processor().process({ runId: run.id });
    expect(out.status, out.detail).toBe("ok");
    const sets = nbi.tasks.filter((t) => t.body.name === "setParameterValues");
    expect(sets).toHaveLength(1);
    const written = (sets[0]!.body.parameterValues as [string, string][]).map(([name]) => name);
    expect(written).toHaveLength(4);
    const doc = nbi.devices.get(F670) as Record<string, any>;
    expect(doc.InternetGatewayDevice.LANDevice["1"].WLANConfiguration["1"].SSID._value).toBe("Baru-Contoh");
    expect(doc.InternetGatewayDevice.LANDevice["1"].WLANConfiguration["5"].SSID._value).toBe("Baru-Contoh");
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "ok", mode: "live" });
    expect(row.result).toMatchObject({ verified: true, passwordChanged: true });
    expect(row.secretPayloadEnc).toBeNull();
    expect(JSON.stringify(row)).not.toContain(NEW_WIFI_PASSWORD);
    expect(JSON.stringify(await db.select().from(auditLogs).where(eq(auditLogs.actorLabel, "Penguji")))).not.toContain(NEW_WIFI_PASSWORD);
    // snapshot perangkat ikut diperbarui
    expect((await device(F670))!.snapshot!.wifi.map((w) => w.ssid)).toEqual(["Baru-Contoh", "Baru-Contoh"]);
  });

  it("hanya satu band, hanya password: tidak menyentuh SSID", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const { run } = await setup({ band: "5", ssid: null, passwordChanged: true });
    await processor().process({ runId: run.id });
    const set = nbi.tasks.find((t) => t.body.name === "setParameterValues")!;
    expect((set.body.parameterValues as [string, string][]).map(([n]) => n)).toEqual(["InternetGatewayDevice.LANDevice.1.WLANConfiguration.5.PreSharedKey.1.KeyPassphrase"]);
  });

  it("band yang tidak ada di ONT: gagal sebelum menulis apa pun", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    await syncAndGet();
    const dev = (await device(F609))!; // F609 satu band
    nbi.requests.length = 0;
    const run = await addRun("wifi", { deviceId: dev.id, params: { acsId: F609, band: "5", ssid: "Baru", passwordChanged: false } });
    expect((await processor().process({ runId: run.id })).status).toBe("failed");
    expect((await reload(run.id)).error).toMatch(/5 GHz/);
    expect(nbi.writeRequests()).toHaveLength(0);
  });

  it("ONT TR-181 (F672Y)", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    await syncAndGet();
    const dev = (await device(F672))!;
    const run = await addRun("wifi", { deviceId: dev.id, params: { acsId: F672, band: "all", ssid: "Baru-Contoh", passwordChanged: true } }, { password: NEW_WIFI_PASSWORD });
    expect((await processor().process({ runId: run.id })).status).toBe("ok");
    const names = (nbi.tasks.find((t) => t.body.name === "setParameterValues")!.body.parameterValues as [string, string][]).map(([n]) => n);
    expect(names).toEqual(["Device.WiFi.SSID.1.SSID", "Device.WiFi.AccessPoint.1.Security.KeyPassphrase", "Device.WiFi.SSID.5.SSID", "Device.WiFi.AccessPoint.5.Security.KeyPassphrase"]);
  });

  it("gagal tidak membocorkan password di pesan error", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const { run } = await setup();
    nbi.failNext(500); // permintaan pertama (getDevice) gagal
    const out = await processor().process({ runId: run.id });
    expect(out.status).toBe("failed");
    expect(JSON.stringify(await reload(run.id))).not.toContain(NEW_WIFI_PASSWORD);
  });

  it("tanpa kunci enkripsi di worker: password tidak bisa dibuka dan tidak ada yang ditulis", async () => {
    await setSetting("genieacs", acsSettings({ liveWrites: true }));
    const { run } = await setup();
    await setSetting(ACS_CREDENTIALS_KEY, { usernameEnc: null, passwordEnc: null });
    const out = await processor({ encryptionKey: null }).process({ runId: run.id });
    expect(out.status).toBe("failed");
    expect(nbi.writeRequests()).toHaveLength(0);
  });
});
