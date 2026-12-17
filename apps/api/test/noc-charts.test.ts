/**
 * Uji fitur grafik NOC: ONU bermasalah (ambang + baseline), respons riwayat redaman (ambang & baseline),
 * SSE traffic live (sumber palsu: kirim event, berhenti otomatis, batas per pengguna, putus koneksi),
 * sumber poller lewat Valkey pub/sub dengan "poller" palsu, dan cadangan sampel tersimpan.
 * Data fiktif; tidak ada perangkat yang dihubungi.
 */
import { nocKeys, parseLiveTrafficRequest, type LiveTrafficSample } from "@omvi/core";
import { eq, inArray } from "@omvi/db";
import { customers, networkDevices, onuOptical, onuStateSamples, packages, powerReadings, settings, subscriptions, trafficSamples } from "@omvi/db/schema";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import {
  createPollerSource,
  createStoredSource,
  createValkeyLiveBus,
  liveStreamLimiter,
  liveTrafficConfig,
  resolveLiveTrafficConfig,
  setLiveSourceFactory,
  StreamLimiter,
  type LiveBus,
  type LiveSample,
  type LiveSource,
} from "../src/lib/live-traffic";
import { closeNocValkey } from "../src/lib/noc-status";
import { findProblemOnus } from "../src/services/noc-problems";
import { ORIGIN, loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);

let owner: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;
const createdSubs: string[] = [];
const createdCustomers: string[] = [];
const createdRouters: string[] = [];
let pkgId: string;
let n = 0;

async function makeSub(status: "active" | "terminated" = "active"): Promise<string> {
  n++;
  const [c] = await db
    .insert(customers)
    .values({ code: `NCH${Date.now() % 100000}${n}`, name: `Pelanggan Contoh NCH ${n}`, phone: `0812-0000-80${String(n).padStart(2, "0")}` })
    .returning();
  createdCustomers.push(c!.id);
  const [s] = await db.insert(subscriptions).values({ customerId: c!.id, packageId: pkgId, status, pppoeUsername: `nch-uji-${Date.now() % 100000}-${n}` }).returning();
  createdSubs.push(s!.id);
  return s!.id;
}

async function setNoc(enabled: boolean) {
  const value = { enabled, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 };
  await db.insert(settings).values({ key: "noc", value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

/** Cookie sesi untuk request dengan AbortSignal (helper bersama tidak meneruskan signal). */
async function sessionCookie(email: string): Promise<string> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: "rahasia-uji-123" }),
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

interface SseEvent {
  event: string;
  data: any;
}

/** Baca seluruh isi SSE sampai aliran ditutup server. */
async function readSse(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter(Boolean)
    .flatMap((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return event && data ? [{ event, data: JSON.parse(data) }] : [];
    });
}

/** Sumber palsu: mengirim sampel terprogram saat start, mencatat stop. */
function fakeSource(samples: Array<Partial<LiveSample>>, notice?: string): { source: LiveSource; started: string[]; stopped: number } {
  const state = { started: [] as string[], stopped: 0 };
  const source: LiveSource = {
    start(id, h) {
      state.started.push(id);
      if (notice) h.onNotice(notice);
      samples.forEach((s, i) =>
        setTimeout(() => h.onSample({ time: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), rxBps: 1000 * (i + 1), txBps: 100, online: true, ipAddress: "192.0.2.9", source: "live", ...s }), 5 * (i + 1)),
      );
      return () => {
        state.stopped++;
      };
    },
  };
  return Object.assign(state, { source }) as { source: LiveSource; started: string[]; stopped: number };
}

const defaults = { ...liveTrafficConfig };
/** Pengaturan "noc" asli (seed) dipulihkan di akhir supaya berkas uji lain tidak terpengaruh. */
let originalNoc: unknown;
let originalThresholds: unknown;

beforeAll(async () => {
  owner = await loginAs("nch-owner@test.local", ["owner"]);
  admin = await loginAs("nch-admin@test.local", ["admin"]);
  noc = await loginAs("nch-noc@test.local", ["noc"]);
  kasir = await loginAs("nch-kasir@test.local", ["kasir"]);
  teknisi = await loginAs("nch-teknisi@test.local", ["teknisi"]);
  sales = await loginAs("nch-sales@test.local", ["sales"]);
  const [pkg] = await db.select().from(packages).limit(1);
  pkgId = pkg!.id;
  originalNoc = (await db.select().from(settings).where(eq(settings.key, "noc")))[0]?.value;
  // Ambang redaman bawaan (tes lain, mis. api.test.ts, bisa mengubahnya di database uji bersama)
  originalThresholds = (await db.select().from(settings).where(eq(settings.key, "optical_thresholds")))[0]?.value;
  const thresholds = { rxWarnDbm: -25, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 2 };
  await db.insert(settings).values({ key: "optical_thresholds", value: thresholds }).onConflictDoUpdate({ target: settings.key, set: { value: thresholds } });
});

afterEach(() => {
  setLiveSourceFactory(null);
  Object.assign(liveTrafficConfig, defaults);
});

afterAll(async () => {
  try {
    await db.delete(onuOptical).where(inArray(onuOptical.subscriptionId, createdSubs));
    await db.delete(onuStateSamples).where(inArray(onuStateSamples.subscriptionId, createdSubs));
    await db.delete(trafficSamples).where(inArray(trafficSamples.subscriptionId, createdSubs));
    await db.delete(powerReadings).where(inArray(powerReadings.nodeId, createdSubs));
    await db.delete(subscriptions).where(inArray(subscriptions.id, createdSubs));
    await db.delete(customers).where(inArray(customers.id, createdCustomers));
    if (createdRouters.length) await db.delete(networkDevices).where(inArray(networkDevices.id, createdRouters));
    if (originalNoc === undefined) await db.delete(settings).where(eq(settings.key, "noc"));
    else await db.update(settings).set({ value: originalNoc as never }).where(eq(settings.key, "noc"));
    if (originalThresholds === undefined) await db.delete(settings).where(eq(settings.key, "optical_thresholds"));
    else await db.update(settings).set({ value: originalThresholds as never }).where(eq(settings.key, "optical_thresholds"));
  } finally {
    closeNocValkey();
    await pool.end();
  }
});

describe("ONU bermasalah", () => {
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const rows: Array<[string, number, number | null, "active" | "terminated", number]> = [
      // nama, RX, baseline, status, umur sampel (ms)
      ["warn", -26, null, "active", 5 * 60_000],
      ["crit", -28, -21, "active", 5 * 60_000],
      ["drop", -20, -17, "active", 5 * 60_000],
      ["ok", -21, -20, "active", 5 * 60_000],
      ["high", -5, null, "active", 5 * 60_000],
      ["ended", -30, null, "terminated", 5 * 60_000],
      ["stale", -30, null, "active", 3 * DAY],
    ];
    for (const [name, rx, baseline, status, age] of rows) {
      const id = await makeSub(status);
      ids[name] = id;
      await db.insert(onuOptical).values({ time: ago(age), subscriptionId: id, onuRxDbm: rx });
      if (baseline !== null) {
        await db.insert(powerReadings).values({ nodeType: "subscription", nodeId: id, kind: "onu_rx", valueDbm: baseline, source: "install" });
      }
    }
    // Sampel lama yang membaik tidak boleh menutupi sampel terbaru yang buruk
    await db.insert(onuOptical).values({ time: ago(2 * HOUR), subscriptionId: ids.warn!, onuRxDbm: -15 });
    await db.insert(onuStateSamples).values({ time: ago(60_000), subscriptionId: ids.crit!, state: "los" });
  });

  it("mengklasifikasi RX terakhir terhadap ambang dan baseline instalasi", async () => {
    const list = await findProblemOnus({ limit: 500 });
    const byId = new Map(list.items.map((i) => [i.subscriptionId, i]));
    expect(byId.get(ids.warn!)).toMatchObject({ level: "warning", reasons: ["rx_warning"], onuRxDbm: -26, baselineRxDbm: null, dropDb: null });
    expect(byId.get(ids.crit!)).toMatchObject({ level: "critical", reasons: ["rx_critical", "baseline_drop"], dropDb: 7, state: "los" });
    expect(byId.get(ids.drop!)).toMatchObject({ level: "warning", reasons: ["baseline_drop"], dropDb: 3 });
    expect(byId.get(ids.high!)).toMatchObject({ level: "high", reasons: ["rx_high"] });
    expect(byId.has(ids.ok!)).toBe(false);
    expect(byId.has(ids.ended!)).toBe(false); // layanan berhenti tidak dinilai
    expect(byId.has(ids.stale!)).toBe(false); // sampel lebih dari 2 hari = basi
    // Urutan: kritis dulu
    const mine = list.items.filter((i) => Object.values(ids).includes(i.subscriptionId)).map((i) => i.subscriptionId);
    expect(mine[0]).toBe(ids.crit);
  });

  it("endpoint /api/noc/problem-onus: NOC & admin boleh, role lain 403, limit divalidasi", async () => {
    for (const c of [noc, admin, owner]) {
      const res = await c("/api/noc/problem-onus?limit=500");
      expect(res.status).toBe(200);
      const d: any = await res.json();
      expect(d.thresholds).toMatchObject({ rxWarnDbm: -25, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 2 });
      expect(d.items.some((i: any) => i.subscriptionId === ids.crit)).toBe(true);
      expect(JSON.stringify(d)).not.toMatch(/pppoePassword|Enc"/);
    }
    for (const c of [kasir, teknisi, sales]) expect((await c("/api/noc/problem-onus")).status).toBe(403);
    expect((await noc("/api/noc/problem-onus?limit=0")).status).toBe(400);
    expect((await noc("/api/noc/problem-onus?limit=abc")).status).toBe(400);
  });

  it("riwayat redaman menyertakan ambang dan baseline instalasi", async () => {
    const d = await j(noc(`/api/noc/subscriptions/${ids.crit}/optical`));
    expect(d.thresholds).toMatchObject({ rxWarnDbm: -25, rxCritDbm: -27 });
    expect(d.baselineOnuRxDbm).toBe(-21);
    const none = await j(noc(`/api/noc/subscriptions/${ids.warn}/optical`));
    expect(none.baselineOnuRxDbm).toBeNull();
  });

  it("baseline memilih pengukuran install dulu, lalu teknisi (yang tertua)", async () => {
    const id = await makeSub();
    await db.insert(powerReadings).values([
      { nodeType: "subscription", nodeId: id, kind: "onu_rx", valueDbm: -19, source: "technician", measuredAt: ago(3 * DAY) },
      { nodeType: "subscription", nodeId: id, kind: "onu_rx", valueDbm: -22, source: "snmp", measuredAt: ago(4 * DAY) },
      { nodeType: "subscription", nodeId: id, kind: "onu_rx", valueDbm: -18, source: "install", measuredAt: ago(2 * DAY) },
    ]);
    const d = await j(noc(`/api/noc/subscriptions/${id}/optical`));
    expect(d.baselineOnuRxDbm).toBe(-18);
  });

  it("redaman hasil migrasi (source migration) TIDAK pernah jadi baseline (#102): endpoint, ONU bermasalah", async () => {
    const onlyMigration = await makeSub();
    await db.insert(powerReadings).values({ nodeType: "subscription", nodeId: onlyMigration, kind: "onu_rx", valueDbm: -17, source: "migration", measuredAt: ago(30 * DAY) });
    await db.insert(onuOptical).values({ time: ago(5 * 60_000), subscriptionId: onlyMigration, onuRxDbm: -26 });
    expect((await j(noc(`/api/noc/subscriptions/${onlyMigration}/optical`))).baselineOnuRxDbm).toBeNull();
    const list = await findProblemOnus({ limit: 500 });
    // -26 dBm melewati ambang peringatan, tetapi turun 9 dB dari redaman sheet TIDAK dihitung sebagai baseline_drop
    expect(list.items.find((i) => i.subscriptionId === onlyMigration)).toMatchObject({ reasons: ["rx_warning"], baselineRxDbm: null, dropDb: null });

    // Ada install yang lebih baru dari migrasi: install yang dipakai, walau migrasinya jauh lebih tua
    const both = await makeSub();
    await db.insert(powerReadings).values([
      { nodeType: "subscription", nodeId: both, kind: "onu_rx", valueDbm: -17, source: "migration", measuredAt: ago(30 * DAY) },
      { nodeType: "subscription", nodeId: both, kind: "onu_rx", valueDbm: -21, source: "install", measuredAt: ago(DAY) },
    ]);
    expect((await j(noc(`/api/noc/subscriptions/${both}/optical`))).baselineOnuRxDbm).toBe(-21);
  });
});

describe("batas grafik live dari pengaturan noc.liveCharts (#103)", () => {
  const url = (id: string) => `/api/noc/subscriptions/${id}/traffic/live`;
  const base = { enabled: false, onuStateIntervalSec: 60, opticalIntervalSec: 300, trafficIntervalSec: 300, snmpTimeoutMs: 3000, maxConcurrentDevices: 2 };
  const put = (c: Client, body: unknown) => c("/api/settings/noc", { method: "PUT", body: body as never });

  it("bawaan 3 per pengguna, 30 total, 5 menit; pengaturan lama tanpa liveCharts tetap terbaca", async () => {
    await setNoc(false); // tanpa kolom liveCharts (seperti data sebelum update)
    const cfg = await resolveLiveTrafficConfig();
    expect(cfg).toMatchObject({ maxPerUser: 3, maxTotal: 30, maxDurationMs: 5 * 60_000 });
  });

  it("owner mengubah batas: berlaku untuk grafik berikutnya tanpa restart; admin ditolak; di luar rentang 400", async () => {
    const id = await makeSub();
    setLiveSourceFactory(() => fakeSource([]).source);
    expect((await put(admin, { ...base, liveCharts: { perUser: 1, total: 30, durationMinutes: 5 } })).status).toBe(403);
    for (const bad of [{ perUser: 0, total: 30, durationMinutes: 5 }, { perUser: 11, total: 30, durationMinutes: 5 }, { perUser: 3, total: 4, durationMinutes: 5 }, { perUser: 3, total: 101, durationMinutes: 5 }, { perUser: 3, total: 30, durationMinutes: 0 }, { perUser: 3, total: 30, durationMinutes: 31 }, { perUser: 1.5, total: 30, durationMinutes: 5 }]) {
      expect((await put(owner, { ...base, liveCharts: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    const ok = await put(owner, { ...base, liveCharts: { perUser: 1, total: 30, durationMinutes: 2 } });
    expect(ok.status).toBe(200);
    expect((await j(ok)).liveCharts).toEqual({ perUser: 1, total: 30, durationMinutes: 2 });
    expect(await resolveLiveTrafficConfig()).toMatchObject({ maxPerUser: 1, maxTotal: 30, maxDurationMs: 2 * 60_000 });

    // Satu grafik per pengguna: yang kedua ditolak 429 dengan angka dari pengaturan; "ready" membawa durasi 2 menit
    const cookie = await sessionCookie("nch-noc@test.local");
    const open = (signal: AbortSignal) => app.request(url(id), { headers: { cookie, origin: ORIGIN }, signal });
    const c1 = new AbortController();
    const r1 = await open(c1.signal);
    expect(r1.status).toBe(200);
    const reader = r1.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: ready");
    expect(first).toContain(`"maxDurationMs":${2 * 60_000}`);
    const denied = await open(new AbortController().signal);
    expect(denied.status).toBe(429);
    expect(((await denied.json()) as any).error).toMatch(/Maksimal 1 grafik live/);
    c1.abort();
    await reader.cancel().catch(() => {});
    await expectEventually(() => liveStreamLimiter.total === 0);

    // Naikkan ke 2: berlaku langsung
    expect((await put(owner, { ...base, liveCharts: { perUser: 2, total: 30, durationMinutes: 2 } })).status).toBe(200);
    expect(await resolveLiveTrafficConfig()).toMatchObject({ maxPerUser: 2 });
    await setNoc(false);
  });

  it("total server dari pengaturan; nilai rusak di database kembali ke bawaan", async () => {
    await db.insert(settings).values({ key: "noc", value: { ...base, liveCharts: { perUser: 99, total: 1, durationMinutes: -1 } } }).onConflictDoUpdate({ target: settings.key, set: { value: { ...base, liveCharts: { perUser: 99, total: 1, durationMinutes: -1 } } } });
    expect(await resolveLiveTrafficConfig()).toMatchObject({ maxPerUser: 3, maxTotal: 30, maxDurationMs: 5 * 60_000 });
    await setNoc(false);
  });
});

describe("StreamLimiter", () => {
  it("membatasi per pengguna dan total; slot dilepas sekali", () => {
    const l = new StreamLimiter();
    const a1 = l.acquire("a", 2, 3) as { release(): void };
    const a2 = l.acquire("a", 2, 3) as { release(): void };
    expect(l.acquire("a", 2, 3)).toEqual({ error: "user" });
    const b1 = l.acquire("b", 2, 3) as { release(): void };
    expect(l.acquire("c", 2, 3)).toEqual({ error: "total" });
    a1.release();
    a1.release(); // idempoten
    expect(l.total).toBe(2);
    expect(l.countFor("a")).toBe(1);
    expect(l.acquire("c", 2, 3)).toHaveProperty("release");
    a2.release();
    b1.release();
  });
});

describe("SSE traffic live", () => {
  const url = (id: string) => `/api/noc/subscriptions/${id}/traffic/live`;

  it("RBAC: hanya NOC/admin; tanpa login 401; layanan tidak ada 404; id buruk 400", async () => {
    const id = await makeSub();
    expect((await app.request(url(id))).status).toBe(401);
    for (const c of [kasir, teknisi, sales]) expect((await c(url(id))).status).toBe(403);
    expect((await noc("/api/noc/subscriptions/00000000-0000-4000-8000-000000000000/traffic/live")).status).toBe(404);
    expect((await noc("/api/noc/subscriptions/bukan-uuid/traffic/live")).status).toBe(400);
  });

  it("mengirim ready, sampel, notice lalu end saat durasi maksimum habis; sumber dihentikan", async () => {
    const id = await makeSub();
    const fake = fakeSource([{}, {}, { rxBps: null, txBps: null }], "Catatan uji");
    setLiveSourceFactory(() => fake.source);
    Object.assign(liveTrafficConfig, { maxDurationMs: 250, intervalMs: 50 });
    const res = await noc(url(id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const events = await readSse(res);
    expect(events[0]).toMatchObject({ event: "ready", data: { mode: "stored", intervalMs: 50, maxDurationMs: 250, subscriptionId: id } });
    expect(events.filter((e) => e.event === "sample")).toHaveLength(3);
    expect(events.find((e) => e.event === "notice")?.data).toEqual({ message: "Catatan uji" });
    expect(events.at(-1)).toEqual({ event: "end", data: { reason: "max_duration" } });
    expect(events.filter((e) => e.event === "sample")[0]!.data).toMatchObject({ rxBps: 1000, txBps: 100, online: true, source: "live" });
    expect(fake.started).toEqual([id]);
    expect(fake.stopped).toBe(1);
    expect(liveStreamLimiter.total).toBe(0);
  });

  it("mode live bila noc.enabled dan ada router terkonfigurasi; stored bila tidak", async () => {
    const id = await makeSub();
    const modes: boolean[] = [];
    setLiveSourceFactory((live) => {
      modes.push(live);
      return fakeSource([]).source;
    });
    Object.assign(liveTrafficConfig, { maxDurationMs: 60 });
    await setNoc(true);
    // noc.enabled tetapi belum ada router terkonfigurasi
    await readSse(await noc(url(id)));
    const [router] = await db
      .insert(networkDevices)
      .values({ name: `Router Contoh NCH ${Date.now() % 100000}`, host: "192.0.2.77", username: "api-uji", passwordEnc: box.encrypt("rahasia-router-uji") })
      .returning();
    createdRouters.push(router!.id);
    await readSse(await noc(url(id)));
    await setNoc(false);
    await readSse(await noc(url(id)));
    expect(modes).toEqual([false, true, false]);
    await db.delete(networkDevices).where(eq(networkDevices.id, router!.id));
  });

  it("batas aliran bersamaan per pengguna (429) dan slot dilepas saat klien putus", async () => {
    const id = await makeSub();
    setLiveSourceFactory(() => fakeSource([]).source);
    Object.assign(liveTrafficConfig, { maxDurationMs: 30_000, maxPerUser: 2 });
    const cookie = await sessionCookie("nch-noc@test.local");
    const open = (signal: AbortSignal) => app.request(url(id), { headers: { cookie, origin: ORIGIN }, signal });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const r1 = await open(c1.signal);
    const r2 = await open(c2.signal);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const denied = await open(new AbortController().signal);
    expect(denied.status).toBe(429);
    expect(((await denied.json()) as any).error).toMatch(/Maksimal 2 grafik live/);
    // Pengguna lain tidak terpengaruh
    expect((await admin(url(id)).then(async (r) => { const st = r.status; await r.body?.cancel(); return st; }))).toBe(200);

    // Putus: pembaca berhenti + sinyal abort -> slot kembali
    c1.abort();
    await r1.body?.cancel().catch(() => {});
    await expectEventually(() => liveStreamLimiter.total <= 1);
    const again = await open(new AbortController().signal);
    expect(again.status).toBe(200);
    c2.abort();
    await r2.body?.cancel().catch(() => {});
    const ac = new AbortController();
    ac.abort();
    await again.body?.cancel().catch(() => {});
    await expectEventually(() => liveStreamLimiter.total === 0);
  });
});

async function expectEventually(fn: () => boolean, timeoutMs = 3000) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error("kondisi tidak tercapai tepat waktu");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("sumber tersimpan", () => {
  it("mengirim sampel terbaru dari traffic_samples hanya saat berubah", async () => {
    const id = await makeSub();
    await db.insert(trafficSamples).values({ time: ago(60_000), subscriptionId: id, rxBps: 5_000_000, txBps: 400_000, online: true, ipAddress: "192.0.2.5" });
    const got: LiveSample[] = [];
    const notices: string[] = [];
    const stop = createStoredSource(() => 20).start(id, { onSample: (s) => got.push(s), onNotice: (m) => notices.push(m) });
    await expectEventually(() => got.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toHaveLength(1); // tidak mengulang sampel yang sama
    expect(got[0]).toMatchObject({ rxBps: 5_000_000, txBps: 400_000, online: true, ipAddress: "192.0.2.5", source: "stored" });
    await db.insert(trafficSamples).values({ time: ago(1000), subscriptionId: id, rxBps: 6_000_000, txBps: 1, online: true });
    await expectEventually(() => got.length === 2);
    stop();
    expect(notices).toEqual([]);
  });

  it("layanan tanpa data: satu notice, tidak ada sampel", async () => {
    const id = await makeSub();
    const got: LiveSample[] = [];
    const notices: string[] = [];
    const stop = createStoredSource(() => 20).start(id, { onSample: (s) => got.push(s), onNotice: (m) => notices.push(m) });
    await expectEventually(() => notices.length === 1);
    await new Promise((r) => setTimeout(r, 80));
    stop();
    expect(got).toEqual([]);
    expect(notices).toHaveLength(1);
  });
});

describe("sumber poller (Valkey pub/sub)", () => {
  const prefix = env.NOC_KEY_PREFIX;
  const keys = nocKeys(prefix);
  let pub: Redis;
  let sub: Redis;
  const responders: Array<() => void> = [];

  beforeAll(() => {
    pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
    sub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    pub.on("error", () => {});
    sub.on("error", () => {});
  });
  afterAll(async () => {
    pub.disconnect();
    sub.disconnect();
  });
  afterEach(async () => {
    for (const stop of responders.splice(0)) stop();
    sub.removeAllListeners("message");
    await sub.unsubscribe().catch(() => {});
  });

  /** "Poller" palsu: menjawab setiap permintaan di channel permintaan dengan sampel terprogram. */
  async function startFakePoller(answer: (id: string, count: number) => LiveTrafficSample | null) {
    let count = 0;
    const requests: string[] = [];
    sub.on("message", (channel, message) => {
      if (channel !== keys.liveRequest) return;
      const req = parseLiveTrafficRequest(message);
      if (!req) return;
      requests.push(req.subscriptionId);
      const sample = answer(req.subscriptionId, ++count);
      if (sample) void pub.publish(keys.liveSample(req.subscriptionId), JSON.stringify(sample));
    });
    await sub.subscribe(keys.liveRequest);
    return requests;
  }

  it("meminta poller tiap interval dan meneruskan jawabannya sebagai sampel live", async () => {
    const id = await makeSub();
    const requests = await startFakePoller((subscriptionId, i) => ({
      subscriptionId,
      at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
      rxBps: i * 1_000_000,
      txBps: 50_000,
      online: true,
      ipAddress: "192.0.2.60",
    }));
    const got: LiveSample[] = [];
    const bus = createValkeyLiveBus();
    const stop = createPollerSource({ bus, keyPrefix: prefix, intervalMs: () => 40 }).start(id, { onSample: (s) => got.push(s), onNotice: () => {} });
    await expectEventually(() => got.length >= 3);
    stop();
    const count = requests.length;
    expect(requests.every((r) => r === id)).toBe(true);
    expect(got[0]).toMatchObject({ rxBps: 1_000_000, txBps: 50_000, online: true, ipAddress: "192.0.2.60", source: "live" });
    expect(got.every((g) => g.source === "live")).toBe(true);
    // Setelah berhenti tidak ada permintaan baru
    await new Promise((r) => setTimeout(r, 150));
    expect(requests.length).toBeLessThanOrEqual(count + 1);
  });

  it("jawaban untuk layanan lain dan pesan rusak diabaikan", async () => {
    const id = await makeSub();
    const other = await makeSub();
    const got: LiveSample[] = [];
    const bus = createValkeyLiveBus();
    const stop = createPollerSource({ bus, keyPrefix: prefix, intervalMs: () => 5000 }).start(id, { onSample: (s) => got.push(s), onNotice: () => {} });
    await new Promise((r) => setTimeout(r, 150)); // tunggu langganan aktif
    await pub.publish(keys.liveSample(id), "bukan json");
    await pub.publish(keys.liveSample(id), JSON.stringify({ subscriptionId: other, at: new Date().toISOString(), rxBps: 1, txBps: 1, online: true }));
    await pub.publish(keys.liveSample(id), JSON.stringify({ subscriptionId: id, at: new Date().toISOString(), rxBps: 7, txBps: 8, online: true }));
    await expectEventually(() => got.length === 1);
    stop();
    expect(got[0]).toMatchObject({ rxBps: 7, txBps: 8 });
  });

  it("poller diam: jatuh kembali ke sampel tersimpan dengan notice", async () => {
    const id = await makeSub();
    await db.insert(trafficSamples).values({ time: ago(30_000), subscriptionId: id, rxBps: 123, txBps: 45, online: true });
    const got: LiveSample[] = [];
    const notices: string[] = [];
    const bus = createValkeyLiveBus();
    const stop = createPollerSource({ bus, keyPrefix: prefix, intervalMs: () => 30 }).start(id, { onSample: (s) => got.push(s), onNotice: (m) => notices.push(m) });
    await expectEventually(() => got.length >= 1 && notices.length >= 1, 5000);
    stop();
    expect(got[0]).toMatchObject({ rxBps: 123, txBps: 45, source: "stored" });
    expect(notices[0]).toMatch(/Poller tidak menjawab/);
  });

  it("Valkey tidak bisa dipakai: sumber tetap berjalan dari sampel tersimpan", async () => {
    const id = await makeSub();
    await db.insert(trafficSamples).values({ time: ago(10_000), subscriptionId: id, rxBps: 9, txBps: 9, online: true });
    const broken: LiveBus = {
      publish: async () => {
        throw new Error("mati");
      },
      subscribe: async () => {
        throw new Error("mati");
      },
    };
    const got: LiveSample[] = [];
    const notices: string[] = [];
    const stop = createPollerSource({ bus: broken, keyPrefix: prefix, intervalMs: () => 20 }).start(id, { onSample: (s) => got.push(s), onNotice: (m) => notices.push(m) });
    await expectEventually(() => got.length === 1);
    stop();
    expect(got[0]).toMatchObject({ rxBps: 9, source: "stored" });
    expect(notices[0]).toMatch(/Valkey/);
  });
});
