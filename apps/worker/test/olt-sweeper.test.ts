/**
 * Penyapu aksi OLT terhadap database uji <db>_worker_test: baris olt_action_runs yang macet di queued/running
 * digagalkan ("hasil tidak pasti" untuk aksi tulis, tidak pernah dikirim ulang) atau diulang (aksi baca saja), dan
 * rotasi PPPoE terkait mengikuti aturan onu_unsure. Tidak menyentuh OLT maupun Valkey. Data fiktif.
 */
import { randomUUID } from "node:crypto";
import type { OltAction } from "@omvi/core";
import { createDb, eq, inArray } from "@omvi/db";
import { auditLogs, customers, oltActionRuns, olts, packages, ponPorts, pppoeRotations, subscriptions } from "@omvi/db/schema";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createOltSweeper, describeSweep, OLT_SWEEP_MAX_READ_ATTEMPTS, OLT_SWEEP_QUEUED_AFTER_MS, OLT_SWEEP_RUNNING_AFTER_MS, startOltSweeper } from "../src/olt-sweeper";

const { db, pool } = createDb({ max: 3, applicationName: "omvi-worker-olt-sweeper-test" });
const created = { runs: [] as string[], subs: [] as string[], customers: [] as string[], packages: [] as string[], olts: [] as string[], pons: [] as string[] };

const MIN = 60_000;
const NOW = new Date("2026-06-15T10:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

async function addOlt() {
  const [olt] = await db
    .insert(olts)
    .values({ name: `OLT-UJI-${randomUUID().slice(0, 8)}`, mgmtHost: "127.0.0.1", cliProtocol: "telnet", cliPort: 1 })
    .returning();
  created.olts.push(olt!.id);
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  created.pons.push(pon!.id);
  return { olt: olt!, pon: pon! };
}

async function addRun(oltId: string, action: OltAction, status: "queued" | "running" | "ok" | "failed", ageMs: number, over: Partial<typeof oltActionRuns.$inferInsert> = {}) {
  const [run] = await db
    .insert(oltActionRuns)
    .values({
      action,
      oltId,
      status,
      params: {},
      secretPayloadEnc: action === "test_connection" || action === "scan_uncfg" || action === "onu_detail" ? null : "payload-terenkripsi-uji",
      actorLabel: "Penguji",
      createdAt: ago(ageMs),
      updatedAt: ago(ageMs),
      ...over,
    })
    .returning();
  created.runs.push(run!.id);
  return run!;
}

async function addRotation(oltFixture: Awaited<ReturnType<typeof addOlt>>, status: "pending" | "onu_done" = "pending") {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const [pkg] = await db.insert(packages).values({ name: `Paket Uji ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: "PAKET-10M" }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `UJI${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status: "active", pppoeUsername: `uji${tag.toLowerCase()}`, ponPortId: oltFixture.pon.id, onuIndex: 3 })
    .returning();
  created.subs.push(sub!.id);
  const [rotation] = await db
    .insert(pppoeRotations)
    .values({ subscriptionId: sub!.id, status, newPasswordEnc: "sandi-baru-terenkripsi-uji", dryRun: false, requestedByLabel: "Penguji" })
    .returning();
  return { sub: sub!, rotation: rotation! };
}

async function reload(id: string) {
  const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, id));
  return row!;
}
async function reloadRotation(id: string) {
  const [row] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id));
  return row!;
}

const sweeper = (over: Partial<Parameters<typeof createOltSweeper>[0]> = {}) => createOltSweeper({ db, now: () => NOW, ...over });

afterEach(async () => {
  if (created.subs.length) {
    await db.delete(pppoeRotations).where(inArray(pppoeRotations.subscriptionId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
  }
  if (created.runs.length) await db.delete(oltActionRuns).where(inArray(oltActionRuns.id, created.runs));
  if (created.olts.length) await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.olts));
  if (created.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  if (created.pons.length) await db.delete(ponPorts).where(inArray(ponPorts.id, created.pons));
  if (created.olts.length) await db.delete(olts).where(inArray(olts.id, created.olts));
  for (const list of Object.values(created)) list.length = 0;
});
afterAll(async () => {
  await pool.end();
});

describe("penyapu aksi OLT: aksi tulis", () => {
  it("'running' terlalu lama -> gagal 'hasil tidak pasti', tidak dikirim ulang, payload rahasia dikosongkan, diaudit", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "onu_reboot", "running", 30 * MIN);
    const enqueued: string[] = [];
    const report = await sweeper({ enqueueRead: async (id) => void enqueued.push(id) }).sweep();
    expect(report.failedWrites).toEqual([run.id]);
    expect(enqueued).toEqual([]);
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "failed", secretPayloadEnc: null });
    expect(row.error).toMatch(/hasil tidak pasti/);
    expect(row.error).toMatch(/tidak dikirim ulang/);
    expect(row.finishedAt).not.toBeNull();
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, olt.id));
    expect(audit.some((a) => a.actorLabel === "Penyapu aksi OLT" && a.action === "olt.onu_reboot")).toBe(true);
  });

  it("'queued' terlalu lama -> gagal 'tidak pernah dimulai' (pasti belum ada perintah terkirim)", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "provision", "queued", 60 * MIN);
    const report = await sweeper().sweep();
    expect(report.failedWrites).toEqual([run.id]);
    const row = await reload(run.id);
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/tidak pernah dimulai/);
    expect(row.error).toMatch(/Tidak ada perintah yang dikirim/);
  });

  it("batas bawaan keputusan owner #127: running > 5 menit dan queued > 15 menit digagalkan (jam disuntik, tanpa menunggu)", async () => {
    expect(OLT_SWEEP_RUNNING_AFTER_MS).toBe(5 * MIN);
    expect(OLT_SWEEP_QUEUED_AFTER_MS).toBe(15 * MIN);
    const { olt } = await addOlt();
    const running6 = await addRun(olt.id, "onu_reboot", "running", 6 * MIN);
    const running4 = await addRun(olt.id, "onu_reboot", "running", 4 * MIN);
    const queued16 = await addRun(olt.id, "onu_wifi", "queued", 16 * MIN);
    const queued14 = await addRun(olt.id, "onu_wifi", "queued", 14 * MIN);
    // jam penyapu = NOW supaya umur baris dihitung dari NOW (addRun memakai NOW)
    const report = await createOltSweeper({ db, now: () => NOW }).sweep();
    expect(report.failedWrites.sort()).toEqual([running6.id, queued16.id].sort());
    expect((await reload(running6.id)).status).toBe("failed");
    expect((await reload(queued16.id)).status).toBe("failed");
    expect((await reload(running4.id)).status).toBe("running");
    expect((await reload(queued14.id)).status).toBe("queued");
  });

  it("baris yang masih baru, yang sudah selesai, dan batas umur tidak disentuh", async () => {
    const { olt } = await addOlt();
    const freshRunning = await addRun(olt.id, "onu_reboot", "running", 4 * MIN);
    const freshQueued = await addRun(olt.id, "onu_wifi", "queued", 14 * MIN);
    const done = await addRun(olt.id, "onu_reboot", "ok", 5 * 60 * MIN);
    const failedAlready = await addRun(olt.id, "onu_reboot", "failed", 5 * 60 * MIN, { error: "galat lama" });
    const report = await sweeper().sweep();
    expect(report).toMatchObject({ failedWrites: [], retriedReads: [], failedReads: [], rotations: [] });
    expect((await reload(freshRunning.id)).status).toBe("running");
    expect((await reload(freshQueued.id)).status).toBe("queued");
    expect((await reload(done.id)).status).toBe("ok");
    expect((await reload(failedAlready.id)).error).toBe("galat lama");
  });

  it("rotasi PPPoE: 'running' -> rotasi onu_unsure (password baru tetap tersimpan); 'queued' -> rotasi failed", async () => {
    const f = await addOlt();
    const running = await addRotation(f);
    const runningRun = await addRun(f.olt.id, "rotate_pppoe", "running", 30 * MIN, { subscriptionId: running.sub.id, rotationId: running.rotation.id });
    const report1 = await sweeper().sweep();
    expect(report1.rotations).toEqual([{ id: running.rotation.id, status: "onu_unsure" }]);
    const r1 = await reloadRotation(running.rotation.id);
    expect(r1.status).toBe("onu_unsure");
    expect(r1.newPasswordEnc).toBe("sandi-baru-terenkripsi-uji");
    expect(r1.error).toMatch(/hasil tidak pasti/);
    expect((await reload(runningRun.id)).status).toBe("failed");

    const f2 = await addOlt();
    const queued = await addRotation(f2);
    const queuedRun = await addRun(f2.olt.id, "rotate_pppoe", "queued", 60 * MIN, { subscriptionId: queued.sub.id, rotationId: queued.rotation.id });
    const report2 = await sweeper().sweep();
    expect(report2.rotations).toEqual([{ id: queued.rotation.id, status: "failed" }]);
    const r2 = await reloadRotation(queued.rotation.id);
    expect(r2.status).toBe("failed");
    expect(r2.newPasswordEnc).toBe("sandi-baru-terenkripsi-uji");
    expect((await reload(queuedRun.id)).status).toBe("failed");
  });

  it("rotasi yang sudah melewati langkah ONU (onu_done) tidak diturunkan statusnya", async () => {
    const f = await addOlt();
    const r = await addRotation(f, "onu_done");
    await addRun(f.olt.id, "rotate_pppoe", "running", 30 * MIN, { subscriptionId: r.sub.id, rotationId: r.rotation.id });
    const report = await sweeper().sweep();
    expect(report.failedWrites).toHaveLength(1);
    expect(report.rotations).toEqual([]);
    expect((await reloadRotation(r.rotation.id)).status).toBe("onu_done");
  });

  it("dua penyapu bersamaan (dua worker): satu baris disapu tepat sekali", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "onu_remove", "running", 30 * MIN);
    const [a, b] = await Promise.all([sweeper().sweep(), sweeper().sweep()]);
    expect(a.failedWrites.length + b.failedWrites.length).toBe(1);
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.entityId, olt.id));
    expect(audit.filter((x) => (x.after as { runId?: string } | null)?.runId === run.id)).toHaveLength(1);
  });

});

describe("penyapu aksi OLT: aksi baca", () => {
  it("'running' terlalu lama -> dikembalikan ke antrean dan job dimasukkan lagi", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "scan_uncfg", "running", 30 * MIN, { attempts: 1 });
    const enqueued: [string, OltAction][] = [];
    const report = await sweeper({ enqueueRead: async (id, action) => void enqueued.push([id, action]) }).sweep();
    expect(report.retriedReads).toEqual([run.id]);
    expect(enqueued).toEqual([[run.id, "scan_uncfg"]]);
    const row = await reload(run.id);
    expect(row.status).toBe("queued");
    expect(row.error).toMatch(/Percobaan ulang oleh penyapu/);
    // umur baris diperbarui: sapuan berikutnya tidak mengulanginya lagi
    const again = await sweeper({ enqueueRead: async (id, action) => void enqueued.push([id, action]) }).sweep();
    expect(again.retriedReads).toEqual([]);
    expect(enqueued).toHaveLength(1);
  });

  it("batas percobaan habis -> gagal (bukan diulang terus)", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "test_connection", "queued", 60 * MIN, { attempts: OLT_SWEEP_MAX_READ_ATTEMPTS });
    const enqueued: string[] = [];
    const report = await sweeper({ enqueueRead: async (id) => void enqueued.push(id) }).sweep();
    expect(report.failedReads).toEqual([run.id]);
    expect(enqueued).toEqual([]);
    const row = await reload(run.id);
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/Tidak ada perubahan di OLT/);
  });

  it("tanpa antrean tersedia -> aksi baca digagalkan; gagal memasukkan ke antrean -> digagalkan dengan pesan", async () => {
    const { olt } = await addOlt();
    const a = await addRun(olt.id, "onu_detail", "running", 30 * MIN);
    expect((await sweeper().sweep()).failedReads).toEqual([a.id]);
    expect((await reload(a.id)).error).toMatch(/antrean tidak tersedia/);

    const b = await addRun(olt.id, "onu_detail", "running", 30 * MIN);
    const report = await sweeper({
      enqueueRead: async () => {
        throw new Error("Valkey mati");
      },
    }).sweep();
    expect(report.failedReads).toEqual([b.id]);
    const row = await reload(b.id);
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/Valkey mati/);
  });

  it("aksi tidak dikenal diperlakukan sebagai tulis (tidak pernah diulang)", async () => {
    const { olt } = await addOlt();
    const run = await addRun(olt.id, "aksi_masa_depan" as OltAction, "running", 30 * MIN);
    const enqueued: string[] = [];
    const report = await sweeper({ enqueueRead: async (id) => void enqueued.push(id) }).sweep();
    expect(report.failedWrites).toEqual([run.id]);
    expect(enqueued).toEqual([]);
  });
});

describe("penyapu berkala", () => {
  it("tick pertama langsung menyapu, melaporkan, dan berhenti saat ditutup; galat dicatat tanpa menghentikan penyapu", async () => {
    const { olt } = await addOlt();
    await addRun(olt.id, "onu_reboot", "running", 30 * MIN);
    const reports: string[] = [];
    // Penyapu memakai jam nyata di sini: baris berumur 30 menit dari NOW tetap jauh lebih tua dari batas
    const runner = startOltSweeper({ sweeper: createOltSweeper({ db, now: () => new Date(NOW.getTime() + 24 * 60 * MIN) }), intervalMs: 60_000, onReport: (r) => reports.push(describeSweep(r)) });
    const until = Date.now() + 5_000;
    while (reports.length === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
    await runner.close();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/1 aksi tulis digagalkan/);

    const errors: unknown[] = [];
    const broken = startOltSweeper({
      sweeper: { sweep: async () => Promise.reject(new Error("db mati")) },
      intervalMs: 20,
      onError: (e) => errors.push(e),
    });
    const until2 = Date.now() + 5_000;
    while (errors.length < 2 && Date.now() < until2) await new Promise((r) => setTimeout(r, 25));
    await broken.close();
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});
