/**
 * Status antrean latar (GET /api/system/queues): RBAC, bentuk respons, pembacaan nyata dari Valkey
 * (prefix & nama antrean unik, dibersihkan sesudahnya), dan Valkey mati = "tidak tersedia", bukan error.
 */
import { Queue, Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createQueueStatusReader, MONITORED_QUEUES, setQueueStatusReader, type QueueStatusReader } from "../src/services/queue-status";
import { loginAs, type Client } from "./auth-helpers";
import { jobRuns } from "@omvi/db/schema";
import { eq } from "@omvi/db";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const prefix = `omvi-apitest-q${Date.now().toString(36)}`;
const QUEUE = "qs-uji";
const queues: Queue[] = [];
const workers: Worker[] = [];
let reader: QueueStatusReader;
let previous: QueueStatusReader | null;
let owner: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;

beforeAll(async () => {
  [owner, admin, noc, kasir, teknisi, sales] = await Promise.all([
    loginAs("owner-queue@test.local", ["owner"]),
    loginAs("admin-queue@test.local", ["admin"]),
    loginAs("noc-queue@test.local", ["noc"]),
    loginAs("kasir-queue@test.local", ["kasir"]),
    loginAs("teknisi-queue@test.local", ["teknisi"]),
    loginAs("sales-queue@test.local", ["sales"]),
  ]);
  reader = createQueueStatusReader({ url: env.REDIS_URL, prefix, queues: [{ name: QUEUE, label: "Antrean uji" }], timeoutMs: 4_000 });
  previous = setQueueStatusReader(reader);
});

afterAll(async () => {
  setQueueStatusReader(previous);
  await Promise.allSettled(workers.map((w) => w.close()));
  for (const q of queues) {
    await q.obliterate({ force: true }).catch(() => {});
    await q.close();
  }
  await reader.close();
  await db.delete(jobRuns).where(eq(jobRuns.requestedBy, "queue-test-marker"));
  await pool.end();
});

describe("GET /api/system/queues", () => {
  it("wajib login & role admin/noc (owner selalu boleh)", async () => {
    expect((await app.request("/api/system/queues")).status).toBe(401);
    for (const [name, client] of Object.entries({ kasir, teknisi, sales })) {
      expect((await client("/api/system/queues")).status, name).toBe(403);
    }
    for (const [name, client] of Object.entries({ admin, noc, owner })) {
      expect((await client("/api/system/queues")).status, name).toBe(200);
    }
  });

  it("antrean kosong: tersedia, sehat, hitungan nol, tanpa penjadwal", async () => {
    const body = await j(noc("/api/system/queues"));
    expect(body).toMatchObject({ available: true, error: null, prefix });
    expect(body.queues).toHaveLength(1);
    expect(body.queues[0]).toMatchObject({
      name: QUEUE,
      label: "Antrean uji",
      health: "ok",
      counts: { waiting: 0, active: 0, delayed: 0, failed: 0 },
      lastCompleted: null,
      lastFailed: null,
      schedulers: [],
      oldestWaitingAgeSec: null,
    });
  });

  it("membaca job menunggu, selesai, gagal, dan penjadwal dari Valkey", async () => {
    const q = new Queue(QUEUE, { connection: { url: env.REDIS_URL }, prefix });
    queues.push(q);
    await q.upsertJobScheduler("uji-tiap-detik", { every: 3_600_000 }, { name: "tick", opts: { removeOnComplete: { count: 5 } } });
    // Tanpa worker: job menunggu terhitung
    await q.add("menunggu", { n: 1 });
    let body = await j(admin("/api/system/queues"));
    expect(body.queues[0].counts.waiting).toBeGreaterThanOrEqual(1);
    expect(body.queues[0].oldestWaitingAgeSec).not.toBeNull();
    expect(body.queues[0].schedulers).toHaveLength(1);
    expect(body.queues[0].schedulers[0]).toMatchObject({ id: "uji-tiap-detik", job: "tick", schedule: "tiap 60 menit" });
    expect(body.queues[0].schedulers[0].nextRunAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    // Worker memproses: satu selesai, satu gagal dengan pesan panjang yang dipotong
    const worker = new Worker(
      QUEUE,
      async (job) => {
        if (job.name === "gagal") throw new Error(`Gagal contoh ${"x".repeat(500)}`);
        return { ok: true };
      },
      { connection: { url: env.REDIS_URL }, prefix },
    );
    workers.push(worker);
    await worker.waitUntilReady();
    await q.add("gagal", { n: 2 }, { attempts: 1 });
    for (let i = 0; i < 50; i++) {
      body = await j(admin("/api/system/queues"));
      if (body.queues[0].lastCompleted && body.queues[0].lastFailed) break;
      await sleep(100);
    }
    const s = body.queues[0];
    expect(s.counts.waiting).toBe(0);
    expect(s.counts.failed).toBe(1);
    expect(s.lastCompleted).toMatchObject({ job: expect.any(String) });
    expect(s.lastFailed.job).toBe("gagal");
    expect(s.lastFailed.reason.length).toBeLessThanOrEqual(200);
    expect(s.lastFailed.reason).toContain("Gagal contoh");
    // Ada gagal baru: perlu perhatian, tetapi bukan error
    expect(s.health).toBe("warn");
    expect(s.reasons[0]).toContain("1 job gagal");
    // Penjadwal ikut terbaca dengan jadwal berikutnya di masa depan
    expect(s.schedulers[0].nextRunAt).not.toBeNull();
  });

  it("riwayat job harian penagihan ikut tampil (job_runs terakhir per job)", async () => {
    await db.insert(jobRuns).values({ name: "reminders", businessDate: "2026-12-14", trigger: "schedule", status: "success", requestedBy: null, finishedAt: new Date() });
    const body = await j(admin("/api/system/queues"));
    const run = body.billingRuns.find((r: { job: string }) => r.job === "reminders");
    expect(run).toMatchObject({ job: "reminders", businessDate: "2026-12-14", status: "success", trigger: "schedule" });
    await db.delete(jobRuns).where(eq(jobRuns.businessDate, "2026-12-14"));
  });

  it("Valkey tidak terjangkau: available=false dengan pesan, bukan 500", async () => {
    const dead = createQueueStatusReader({ url: "redis://127.0.0.1:1", prefix, queues: [{ name: QUEUE, label: "Mati" }], timeoutMs: 2_000 });
    const old = setQueueStatusReader(dead);
    try {
      const res = await noc("/api/system/queues");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { error?: string };
      expect(body).toMatchObject({ available: false, queues: [] });
      expect(body.error).toBeTruthy();
    } finally {
      setQueueStatusReader(old);
      await dead.close();
    }
  });

  it("daftar antrean yang dipantau mencakup semua antrean worker", () => {
    const names = MONITORED_QUEUES.map((q) => q.name);
    for (const n of ["whatsapp-outbox", "network-actions", "olt-actions", "billing-jobs", "alarm-engine", "hotspot-actions", "acs-actions", "payment-gateway-jobs", "inbox-retention"]) {
      expect(names, n).toContain(n);
    }
    expect(new Set(names).size).toBe(names.length);
  });
});
