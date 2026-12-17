/**
 * Pemroses antrean aksi OLT terhadap database uji <db>_worker_test dan simulator OLT ZTE (telnet) di
 * 127.0.0.1 (tidak pernah menghubungi perangkat sungguhan). Data fiktif: "Pelanggan Contoh", SN ZTEG0000xxxx,
 * kredensial OLT uji, IP 127.0.0.1 / 192.0.2.x.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { NetworkJobData, OltAction } from "@omvi/core";
import { and, createDb, createSecretBox, desc, eq, inArray } from "@omvi/db";
import {
  auditLogs,
  customers,
  networkDevices,
  oltActionRuns,
  olts,
  packages,
  ponPorts,
  powerReadings,
  pppoeRotations,
  settings,
  subscriptions,
  workOrders,
} from "@omvi/db/schema";
import { RouterOsSimulator } from "@omvi/mikrotik/testing";
import {
  buildOnuRebootCommands,
  buildOnuRemoveScript,
  buildOnuWifiCommands,
  buildPppoeRotationCommands,
  buildProvisioningInput,
  renderProvisioningTemplate,
} from "@omvi/zte";
import { ZteOltSimulator, type SimulatedOnuInit } from "@omvi/zte/testing";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNetworkActionProcessor } from "../src/network-actions";
import { createOltActionProcessor } from "../src/olt-actions";

const { db, pool } = createDb({ max: 4, applicationName: "omvi-worker-olt-test" });
const KEY = randomBytes(32).toString("base64");
const box = createSecretBox(KEY);

const PPPOE_PASSWORD = "Pppoe#Lama-Uji1";
const NEW_PASSWORD = "Pppoe#Baru-Uji22";
const WIFI_PASSWORD = "WifiSandi-Uji9";
const NEW_SN = "ZTEG00000101";

const SEED_ONUS: SimulatedOnuInit[] = [
  { pon: "1/1/1", onuIndex: 1, sn: "ZTEG00000001", name: "Pelanggan_Contoh", description: "TSTM-0001" },
  { pon: "1/1/1", onuIndex: 2, sn: "ZTEG00000002" },
  { pon: "1/1/1", onuIndex: 4, sn: "ZTEG00000004" },
];

let sim: ZteOltSimulator;
let router: RouterOsSimulator | null = null;
const created = {
  runs: [] as string[],
  subs: [] as string[],
  customers: [] as string[],
  packages: [] as string[],
  olts: [] as string[],
  pons: [] as string[],
  wos: [] as string[],
  routers: [] as string[],
};

async function setSetting(key: string, value: Record<string, unknown>) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}
/**
 * zte dry-run global (satu-satunya saklar OLT); mikrotik dry-run router. legacyProvisioningDryRun meniru nilai lama
 * provisioning.dryRun yang masih tersimpan: harus diabaikan (keputusan owner #95).
 */
async function setModes(opts: { zteDryRun: boolean; legacyProvisioningDryRun?: boolean; mikrotikDryRun?: boolean }) {
  await setSetting("zte", { dryRun: opts.zteDryRun });
  if (opts.legacyProvisioningDryRun !== undefined) await setSetting("provisioning", { dryRun: opts.legacyProvisioningDryRun });
  await setSetting("mikrotik", { dryRun: opts.mikrotikDryRun ?? true, defaultRouterId: null });
}

async function addOlt(over: Partial<typeof olts.$inferInsert> = {}) {
  const [row] = await db
    .insert(olts)
    .values({
      name: `OLT-UJI-${randomUUID().slice(0, 8)}`,
      mgmtHost: "127.0.0.1",
      cliProtocol: "telnet",
      cliPort: sim.port,
      cliUsername: sim.username,
      cliPasswordEnc: box.encrypt(sim.password),
      liveMode: true,
      ...over,
    })
    .returning();
  created.olts.push(row!.id);
  const [pon] = await db.insert(ponPorts).values({ oltId: row!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  created.pons.push(pon!.id);
  return { olt: row!, pon: pon! };
}

async function addSub(oltFixture: Awaited<ReturnType<typeof addOlt>>, opts: { onuIndex?: number | null } = {}) {
  const tag = randomUUID().slice(0, 8).toUpperCase();
  const [pkg] = await db.insert(packages).values({ name: `Paket Uji ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: "PAKET-10M" }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `UJI${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: "active",
      pppoeUsername: `uji${tag.toLowerCase()}`,
      pppoePasswordEnc: box.encrypt(PPPOE_PASSWORD),
      ponPortId: oltFixture.pon.id,
      onuIndex: opts.onuIndex ?? null,
    })
    .returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer!, pkg: pkg! };
}

async function addWo(subscriptionId: string, customerId: string, type: "psb" | "dismantle" = "psb", submission: Record<string, unknown> | null = {}) {
  const [wo] = await db
    .insert(workOrders)
    .values({ code: `WO-UJI-${randomUUID().slice(0, 8)}`, type, status: "in_progress", title: "WO uji", customerId, subscriptionId, submission })
    .returning();
  created.wos.push(wo!.id);
  return wo!;
}

interface RunOptions {
  oltId: string;
  action: OltAction;
  params?: Record<string, unknown>;
  commands?: string[];
  secrets?: string[];
  pppoePassword?: string;
  subscriptionId?: string;
  workOrderId?: string;
  rotationId?: string;
}

/** Meniru API: baris run (perintah asli terenkripsi, versi tampil disamarkan). */
async function addRun(o: RunOptions) {
  const hasPayload = o.commands !== undefined;
  const [run] = await db
    .insert(oltActionRuns)
    .values({
      action: o.action,
      oltId: o.oltId,
      subscriptionId: o.subscriptionId ?? null,
      workOrderId: o.workOrderId ?? null,
      rotationId: o.rotationId ?? null,
      params: o.params ?? {},
      secretPayloadEnc: hasPayload
        ? box.encrypt(JSON.stringify({ commands: o.commands, secrets: o.secrets ?? [], ...(o.pppoePassword ? { pppoePassword: o.pppoePassword } : {}) }))
        : null,
      actorLabel: "Penguji",
    })
    .returning();
  created.runs.push(run!.id);
  return run!;
}

async function reload(runId: string) {
  const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, runId));
  return row!;
}

const processor = (over: Partial<Parameters<typeof createOltActionProcessor>[0]> = {}) =>
  createOltActionProcessor({ db, encryptionKey: KEY, connectTimeoutMs: 1_000, loginTimeoutMs: 2_000, commandTimeoutMs: 2_000, ...over });

function provisionCommands(onuIndex = 5, sn = NEW_SN, password = PPPOE_PASSWORD, username = "ujitstm0001") {
  return renderProvisioningTemplate(
    buildProvisioningInput(
      { pon: "1.1.1", onuIndex, sn, customerName: "Pelanggan Contoh", customerId: "TSTM-0001", pppoeUsername: username, pppoePassword: password },
      { tcontProfile: "100M", pppoeVlan: 666, hotspotVlan: 999, vlanProfile: "omvinet666", ssidTemplate: "OMVI-{{nomor_admin}}", adminNumber: "628120000001" },
    ),
  ).commands;
}

async function setupProvision(oltOver: Partial<typeof olts.$inferInsert> = {}) {
  const fx = await addOlt(oltOver);
  const s = await addSub(fx);
  const wo = await addWo(s.sub.id, s.customer.id, "psb", { stage1: { note: "teknisi" }, stage2: {} });
  return { ...fx, ...s, wo };
}

function provisionRun(f: Awaited<ReturnType<typeof setupProvision>>, over: Partial<RunOptions> = {}, onuIndex = 5) {
  return addRun({
    oltId: f.olt.id,
    action: "provision",
    subscriptionId: f.sub.id,
    workOrderId: f.wo.id,
    params: { pon: "1/1/1", onuIndex, ponPortId: f.pon.id, ponCode: "1.1.1", sn: NEW_SN, onuName: "Pelanggan_Contoh", pppoeUsername: f.sub.pppoeUsername },
    commands: provisionCommands(onuIndex, NEW_SN, PPPOE_PASSWORD, f.sub.pppoeUsername),
    secrets: [PPPOE_PASSWORD],
    pppoePassword: PPPOE_PASSWORD,
    ...over,
  });
}

afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  sim = await ZteOltSimulator.start({ onus: SEED_ONUS, uncfg: [{ pon: "1/1/1", sn: NEW_SN }] });
  await setModes({ zteDryRun: false });
});
afterEach(async () => {
  await sim.stop();
  if (router) {
    router.clearFaults();
    await router.close();
    router = null;
  }
  if (created.subs.length) {
    await db.delete(pppoeRotations).where(inArray(pppoeRotations.subscriptionId, created.subs));
    await db.delete(powerReadings).where(inArray(powerReadings.nodeId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
  }
  if (created.runs.length) await db.delete(oltActionRuns).where(inArray(oltActionRuns.id, created.runs));
  if (created.olts.length) await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.olts));
  if (created.wos.length) await db.delete(workOrders).where(inArray(workOrders.id, created.wos));
  if (created.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  if (created.routers.length) await db.delete(networkDevices).where(inArray(networkDevices.id, created.routers));
  if (created.pons.length) await db.delete(ponPorts).where(inArray(ponPorts.id, created.pons));
  if (created.olts.length) await db.delete(olts).where(inArray(olts.id, created.olts));
  for (const list of Object.values(created)) list.length = 0;
  await setModes({ zteDryRun: true });
});

describe("aksi baca (boleh walau dry-run)", () => {
  it("tes koneksi berhasil walau dry-run global menyala", async () => {
    await setModes({ zteDryRun: true });
    const { olt } = await addOlt({ liveMode: false });
    const run = await addRun({ oltId: olt.id, action: "test_connection" });
    const outcome = await processor().process({ runId: run.id });
    expect(outcome).toMatchObject({ status: "ok", retry: false });
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "ok", mode: "dry_run", error: null });
    expect(row.result).toMatchObject({ connected: true });
    expect(sim.connections).toBe(1);
  });

  it("password OLT salah -> gagal, pesan tidak memuat password", async () => {
    const { olt } = await addOlt({ cliPasswordEnc: box.encrypt("salah-uji-123") });
    const run = await addRun({ oltId: olt.id, action: "test_connection" });
    const outcome = await processor().process({ runId: run.id }, { attempt: 3, maxAttempts: 3 });
    expect(outcome.status).toBe("failed");
    const row = await reload(run.id);
    expect(row.status).toBe("failed");
    expect(row.error).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain("salah-uji-123");
  });

  it("OLT tidak terjangkau: aksi baca dicoba ulang sampai percobaan terakhir, lalu gagal", async () => {
    const { olt } = await addOlt({ cliPort: 1 });
    const run = await addRun({ oltId: olt.id, action: "test_connection" });
    const first = await processor().process({ runId: run.id }, { attempt: 1, maxAttempts: 3 });
    expect(first).toMatchObject({ retry: true });
    expect((await reload(run.id)).status).toBe("running");
    const last = await processor().process({ runId: run.id }, { attempt: 3, maxAttempts: 3 });
    expect(last).toMatchObject({ status: "failed", retry: false });
    expect((await reload(run.id)).status).toBe("failed");
  });

  it("scan: ONU baru + nomor ONU kosong berikutnya dari 'show gpon onu state'", async () => {
    const { olt } = await addOlt();
    const run = await addRun({ oltId: olt.id, action: "scan_uncfg", params: { pon: "1/1/1" } });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok" });
    const row = await reload(run.id);
    expect(row.result).toMatchObject({ pon: "1/1/1", usedIndexes: [1, 2, 4], nextFreeOnuIndex: 3 });
    expect((row.result as { uncfg: { sn: string }[] }).uncfg.map((u) => u.sn)).toEqual([NEW_SN]);
    expect(sim.commandLog.every((c) => !/^(conf|write|reboot|no )/.test(c))).toBe(true);
  });

  it("detail ONU: SN, fase, dan redaman", async () => {
    const { olt } = await addOlt();
    const run = await addRun({ oltId: olt.id, action: "onu_detail", params: { pon: "1/1/1", onuIndex: 1 } });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok" });
    const row = await reload(run.id);
    expect(row.result).toMatchObject({ detail: { sn: "ZTEG00000001" } });
    expect((row.result as { optical: unknown }).optical).toBeTruthy();
  });

  it("job tidak valid / sudah selesai tidak dijalankan ulang", async () => {
    expect(await processor().process({ runId: "bukan-uuid" })).toMatchObject({ status: "failed", retry: false });
    const { olt } = await addOlt();
    const run = await addRun({ oltId: olt.id, action: "test_connection" });
    await processor().process({ runId: run.id });
    const connections = sim.connections;
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok", detail: expect.stringContaining("sudah selesai") });
    expect(sim.connections).toBe(connections);
  });
});

describe("provisioning", () => {
  it("dry-run: perintah dicatat tersamarkan, OLT tidak dihubungi, layanan tidak berubah", async () => {
    const f = await setupProvision({ liveMode: false });
    const run = await provisionRun(f);
    const outcome = await processor().process({ runId: run.id });
    expect(outcome.status).toBe("dry_run");
    expect(sim.connections).toBe(0);
    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "dry_run", mode: "dry_run", secretPayloadEnc: null, error: null });
    expect(row.commands.some((c) => c.startsWith("onu 5 type"))).toBe(true);
    expect(row.commands.at(-1)).toBe("write");
    expect(JSON.stringify(row)).not.toContain(PPPOE_PASSWORD);
    expect(row.commands.some((c) => c.includes("password") && !c.includes("********"))).toBe(false);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(sub!.onuIndex).toBeNull();
    expect(sim.onus.has("1/1/1:5")).toBe(false);
    expect(await db.select().from(powerReadings).where(eq(powerReadings.nodeId, f.sub.id))).toHaveLength(0);
  });

  it("kill switch: zte.dryRun menyala mengalahkan live per-OLT; live per-OLT mati juga dry-run", async () => {
    await setModes({ zteDryRun: true, legacyProvisioningDryRun: false });
    const f = await setupProvision({ liveMode: true });
    const run = await provisionRun(f);
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "dry_run" });
    expect(sim.connections).toBe(0);

    await setModes({ zteDryRun: false });
    await db.update(olts).set({ liveMode: false }).where(eq(olts.id, f.olt.id));
    const run2 = await provisionRun(f);
    expect(await processor().process({ runId: run2.id })).toMatchObject({ status: "dry_run" });
    expect(sim.connections).toBe(0);

    // nilai lama provisioning.dryRun masih tersimpan: diabaikan (satu saklar global, #95) -> live
    await setModes({ zteDryRun: false, legacyProvisioningDryRun: true });
    await db.update(olts).set({ liveMode: true }).where(eq(olts.id, f.olt.id));
    const run3 = await provisionRun(f);
    expect(await processor().process({ runId: run3.id })).toMatchObject({ status: "ok" });
    expect(sim.connections).toBeGreaterThan(0);
  });

  it("live: ONU terdaftar, terverifikasi, disimpan ke layanan, WO tahap 1/2, dan pembacaan redaman", async () => {
    const f = await setupProvision();
    const run = await provisionRun(f);
    const outcome = await processor().process({ runId: run.id });
    expect(outcome).toMatchObject({ status: "ok", retry: false });

    expect(sim.onus.get("1/1/1:5")?.sn).toBe(NEW_SN);
    expect(sim.commandLog).toContain("write");

    const row = await reload(run.id);
    expect(row).toMatchObject({ status: "ok", mode: "live", error: null, secretPayloadEnc: null });
    expect(row.result).toMatchObject({ verified: true });
    expect(JSON.stringify(row)).not.toContain(PPPOE_PASSWORD);

    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(sub).toMatchObject({ onuIndex: 5, ponPortId: f.pon.id });
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, f.wo.id));
    const submission = wo!.submission as { stage1: Record<string, unknown>; stage2: Record<string, unknown> };
    expect(submission.stage1).toMatchObject({ note: "teknisi", oltPonCode: "1.1.1", ontSn: NEW_SN, onuIndex: 5, oltProvisioned: true });
    expect(typeof submission.stage2.onuRxDbm).toBe("number");
    const readings = await db.select().from(powerReadings).where(eq(powerReadings.nodeId, f.sub.id));
    expect(readings.map((r) => r.kind).sort()).toEqual(["olt_rx", "onu_rx", "onu_tx"]);
    expect(readings.every((r) => r.source === "install" && r.workOrderId === f.wo.id)).toBe(true);

    const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, f.sub.id), eq(auditLogs.action, "olt.provision")));
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(PPPOE_PASSWORD);
  });

  it("nilai redaman yang sudah diisi teknisi di tahap 2 tidak ditimpa", async () => {
    const f = await setupProvision();
    await db.update(workOrders).set({ submission: { stage1: {}, stage2: { onuRxDbm: -19.5 } } }).where(eq(workOrders.id, f.wo.id));
    const run = await provisionRun(f);
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok" });
    const [wo] = await db.select().from(workOrders).where(eq(workOrders.id, f.wo.id));
    expect((wo!.submission as { stage2: Record<string, unknown> }).stage2.onuRxDbm).toBe(-19.5);
  });

  it("nomor ONU sudah terpakai di OLT -> gagal sebelum menulis apa pun", async () => {
    const f = await setupProvision();
    const run = await provisionRun(f, {}, 4);
    const outcome = await processor().process({ runId: run.id });
    expect(outcome.status).toBe("failed");
    expect((await reload(run.id)).error).toContain("sudah terpakai");
    expect(sim.commandLog.some((c) => c.startsWith("conf"))).toBe(false);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(sub!.onuIndex).toBeNull();
  });

  it("simpan ke ERP gagal sesudah penulisan live: run 'ok' dengan peringatan; ulangi = lanjutan tanpa menulis ke OLT", async () => {
    const f = await setupProvision();
    // ponPortId yang tidak ada -> pelanggaran FK saat menyimpan (percobaan berulang tetap gagal)
    const bad = await provisionRun(f, { params: { pon: "1/1/1", onuIndex: 5, ponPortId: randomUUID(), ponCode: "1.1.1", sn: NEW_SN, onuName: "Pelanggan_Contoh", pppoeUsername: f.sub.pppoeUsername } });
    const outcome = await processor().process({ runId: bad.id });
    expect(outcome.status).toBe("ok");
    expect(sim.onus.get("1/1/1:5")?.sn).toBe(NEW_SN);
    const row = await reload(bad.id);
    expect(row.status).toBe("ok");
    expect(row.result).toMatchObject({ verified: true, saveFailed: true });
    expect(row.output).toContain("gagal disimpan ke ERP");
    expect(JSON.stringify(row)).not.toContain(PPPOE_PASSWORD);
    const [before] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(before!.onuIndex).toBeNull();

    // Ulangi: nomor ONU sudah ditempati ONU dengan SN yang sama -> hanya verifikasi + simpan, tanpa skrip tulis
    const logBefore = sim.commandLog.length;
    const again = await provisionRun(f);
    expect(await processor().process({ runId: again.id })).toMatchObject({ status: "ok" });
    const row2 = await reload(again.id);
    expect(row2.result).toMatchObject({ verified: true, resumed: true });
    expect(row2.commands).toEqual([]);
    expect(sim.commandLog.slice(logBefore).some((c) => /^(conf|write|onu |interface|wan-ip)/.test(c))).toBe(false);
    const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(after).toMatchObject({ onuIndex: 5, ponPortId: f.pon.id });
  });

  it("gagal di tengah skrip: ONU target dibatalkan (rollback), layanan tidak diubah, password tidak bocor", async () => {
    const f = await setupProvision();
    sim.faults.push({ match: /^service-port 2 /, action: "error" });
    const run = await provisionRun(f);
    const outcome = await processor().process({ runId: run.id });
    expect(outcome.status).toBe("failed");
    const row = await reload(run.id);
    expect(row.status).toBe("failed");
    expect(row.error).toContain("gagal di perintah");
    expect(row.result).toMatchObject({ rolledBack: true });
    expect(sim.onus.has("1/1/1:5")).toBe(false);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, f.sub.id));
    expect(sub!.onuIndex).toBeNull();
    expect(JSON.stringify(row)).not.toContain(PPPOE_PASSWORD);
  });

  it("penjaga: perintah berbahaya ditolak SEBELUM terhubung, juga di dry-run", async () => {
    const f = await setupProvision();
    for (const bad of ["write erase", "reload", "no interface gpon-onu_1/1/1:1", "interface gpon-onu_1/1/1:2"]) {
      const run = await provisionRun(f, { commands: [...provisionCommands(5, NEW_SN, PPPOE_PASSWORD, f.sub.pppoeUsername).slice(0, -1), bad] });
      const outcome = await processor().process({ runId: run.id });
      expect(outcome.status, bad).toBe("failed");
      expect((await reload(run.id)).error, bad).toContain("penjaga keamanan OLT");
    }
    expect(sim.connections).toBe(0);

    await setModes({ zteDryRun: true });
    const run = await provisionRun(f, { commands: ["conf t", "write erase"] });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "failed" });
    expect(sim.connections).toBe(0);
  });

  it("payload rahasia tidak ada / kunci enkripsi salah -> gagal dengan pesan jelas", async () => {
    const f = await setupProvision();
    const run = await provisionRun(f);
    const wrong = await processor({ encryptionKey: randomBytes(32).toString("base64") }).process({ runId: run.id });
    expect(wrong.status).toBe("failed");
    expect(sim.connections).toBe(0);
    const nopayload = await addRun({ oltId: f.olt.id, action: "provision", params: {} });
    expect(await processor().process({ runId: nopayload.id })).toMatchObject({ status: "failed" });
  });
});

describe("aksi ONU jarak jauh", () => {
  it("reboot: dry-run tidak menghubungi OLT; live me-reboot satu ONU saja", async () => {
    await setModes({ zteDryRun: true });
    const f = await setupProvision();
    const params = { pon: "1/1/1", onuIndex: 1 };
    const dry = await addRun({ oltId: f.olt.id, action: "onu_reboot", params, commands: buildOnuRebootCommands("1/1/1", 1), subscriptionId: f.sub.id });
    expect(await processor().process({ runId: dry.id })).toMatchObject({ status: "dry_run" });
    expect(sim.connections).toBe(0);
    expect((await reload(dry.id)).commands).toContain("reboot");

    await setModes({ zteDryRun: false });
    const live = await addRun({ oltId: f.olt.id, action: "onu_reboot", params, commands: buildOnuRebootCommands("1/1/1", 1), subscriptionId: f.sub.id });
    expect(await processor().process({ runId: live.id })).toMatchObject({ status: "ok" });
    expect(sim.onus.get("1/1/1:1")?.rebootCount).toBe(1);
    expect(sim.onus.get("1/1/1:2")?.rebootCount ?? 0).toBe(0);
  });

  it("reboot ONU yang tidak ada di OLT -> gagal tanpa menulis", async () => {
    const f = await setupProvision();
    const run = await addRun({ oltId: f.olt.id, action: "onu_reboot", params: { pon: "1/1/1", onuIndex: 9 }, commands: buildOnuRebootCommands("1/1/1", 9) });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "failed" });
    expect(sim.commandLog.some((c) => c === "reboot")).toBe(false);
  });

  it("WiFi: SSID dan password diubah, diverifikasi, password tidak tersimpan", async () => {
    const f = await setupProvision();
    const commands = buildOnuWifiCommands("1/1/1", 1, { ssid: "WiFi_Contoh", password: WIFI_PASSWORD });
    const run = await addRun({
      oltId: f.olt.id,
      action: "onu_wifi",
      params: { pon: "1/1/1", onuIndex: 1, ssid: "WiFi_Contoh", passwordChanged: true },
      commands,
      secrets: [WIFI_PASSWORD],
    });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok" });
    const row = await reload(run.id);
    expect(row.result).toMatchObject({ ssid: "WiFi_Contoh", verified: true });
    expect(JSON.stringify(row)).not.toContain(WIFI_PASSWORD);
    expect(row.commands.some((c) => c.includes("wifi_0/1 name WiFi_Contoh"))).toBe(true);
    expect(sim.commandLog.some((c) => c.includes(WIFI_PASSWORD))).toBe(true);
  });

  it("hapus ONU: hanya ONU target; SN tidak cocok dibatalkan", async () => {
    const f = await setupProvision();
    const sub = await addSub(f, { onuIndex: 2 });
    const mismatch = await addRun({
      oltId: f.olt.id,
      action: "onu_remove",
      params: { pon: "1/1/1", onuIndex: 2, expectedSn: "ZTEG99999999" },
      commands: buildOnuRemoveScript("1/1/1", 2),
      subscriptionId: sub.sub.id,
    });
    expect(await processor().process({ runId: mismatch.id })).toMatchObject({ status: "failed" });
    expect(sim.onus.has("1/1/1:2")).toBe(true);

    const run = await addRun({
      oltId: f.olt.id,
      action: "onu_remove",
      params: { pon: "1/1/1", onuIndex: 2, expectedSn: "ZTEG00000002" },
      commands: buildOnuRemoveScript("1/1/1", 2),
      subscriptionId: sub.sub.id,
    });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "ok" });
    expect(sim.onus.has("1/1/1:2")).toBe(false);
    expect(sim.onus.has("1/1/1:1")).toBe(true);
    expect(sim.onus.has("1/1/1:4")).toBe(true);
    const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, sub.sub.id));
    expect(after!.onuIndex).toBeNull();
  });

  it("SN tercatat tidak cocok dengan ONU di OLT -> reboot dan WiFi dibatalkan tanpa menulis", async () => {
    const f = await setupProvision();
    const reboot = await addRun({
      oltId: f.olt.id,
      action: "onu_reboot",
      params: { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG99999999" },
      commands: buildOnuRebootCommands("1/1/1", 1),
      subscriptionId: f.sub.id,
    });
    expect(await processor().process({ runId: reboot.id })).toMatchObject({ status: "failed" });
    expect((await reload(reboot.id)).error).toContain("tidak sama dengan SN");
    expect(sim.onus.get("1/1/1:1")?.rebootCount ?? 0).toBe(0);

    const wifi = await addRun({
      oltId: f.olt.id,
      action: "onu_wifi",
      params: { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG99999999", ssid: "WiFi_Contoh", passwordChanged: false },
      commands: buildOnuWifiCommands("1/1/1", 1, { ssid: "WiFi_Contoh" }),
      subscriptionId: f.sub.id,
    });
    expect(await processor().process({ runId: wifi.id })).toMatchObject({ status: "failed" });
    expect(sim.commandLog.some((c) => c.includes("WiFi_Contoh"))).toBe(false);

    // SN cocok (beda huruf besar/kecil tidak masalah) -> jalan
    const ok = await addRun({
      oltId: f.olt.id,
      action: "onu_reboot",
      params: { pon: "1/1/1", onuIndex: 1, expectedSn: "zteg00000001" },
      commands: buildOnuRebootCommands("1/1/1", 1),
      subscriptionId: f.sub.id,
    });
    expect(await processor().process({ runId: ok.id })).toMatchObject({ status: "ok" });
    expect(sim.onus.get("1/1/1:1")?.rebootCount).toBe(1);
  });

  it("hapus ONU tanpa SN tercatat ditolak (live) sebelum menulis", async () => {
    const f = await setupProvision();
    const sub = await addSub(f, { onuIndex: 2 });
    const run = await addRun({
      oltId: f.olt.id,
      action: "onu_remove",
      params: { pon: "1/1/1", onuIndex: 2 },
      commands: buildOnuRemoveScript("1/1/1", 2),
      subscriptionId: sub.sub.id,
    });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "failed" });
    expect((await reload(run.id)).error).toContain("belum tercatat");
    expect(sim.onus.has("1/1/1:2")).toBe(true);
    expect(sim.commandLog.some((c) => c.startsWith("no onu"))).toBe(false);
  });

  it("aksi tulis berstatus 'running' tidak dijalankan ulang (job stalled); aksi 'queued' diklaim sekali", async () => {
    const f = await setupProvision();
    const params = { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG00000001" };
    const stalled = await addRun({ oltId: f.olt.id, action: "onu_reboot", params, commands: buildOnuRebootCommands("1/1/1", 1), subscriptionId: f.sub.id });
    await db.update(oltActionRuns).set({ status: "running", startedAt: new Date() }).where(eq(oltActionRuns.id, stalled.id));
    expect(await processor().process({ runId: stalled.id })).toMatchObject({ status: "failed" });
    expect(sim.connections).toBe(0);
    expect(sim.onus.get("1/1/1:1")?.rebootCount ?? 0).toBe(0);
    expect(await reload(stalled.id)).toMatchObject({ status: "failed", secretPayloadEnc: null });

    const fresh = await addRun({ oltId: f.olt.id, action: "onu_reboot", params, commands: buildOnuRebootCommands("1/1/1", 1), subscriptionId: f.sub.id });
    expect(await processor().process({ runId: fresh.id })).toMatchObject({ status: "ok" });
    expect((await reload(fresh.id)).attempts).toBe(1);
    expect(sim.onus.get("1/1/1:1")?.rebootCount).toBe(1);
  });

  it("hapus ONU lain dari skrip yang diubah ditolak penjaga", async () => {
    const f = await setupProvision();
    const run = await addRun({
      oltId: f.olt.id,
      action: "onu_remove",
      params: { pon: "1/1/1", onuIndex: 2 },
      commands: buildOnuRemoveScript("1/1/1", 4),
    });
    expect(await processor().process({ runId: run.id })).toMatchObject({ status: "failed" });
    expect(sim.connections).toBe(0);
    expect(sim.onus.has("1/1/1:4")).toBe(true);
  });
});

describe("rotasi password PPPoE (ONU dulu, router kemudian)", () => {
  const enqueued: NetworkJobData[] = [];

  async function setupRotation(oltOver: Partial<typeof olts.$inferInsert> = {}) {
    const f = await addOlt(oltOver);
    const s = await addSub(f, { onuIndex: 1 });
    const [rotation] = await db
      .insert(pppoeRotations)
      .values({ subscriptionId: s.sub.id, newPasswordEnc: box.encrypt(NEW_PASSWORD), dryRun: false, requestedByLabel: "Penguji" })
      .returning();
    const run = await addRun({
      oltId: f.olt.id,
      action: "rotate_pppoe",
      subscriptionId: s.sub.id,
      rotationId: rotation!.id,
      params: { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG00000001", pppoeUsername: s.sub.pppoeUsername },
      commands: buildPppoeRotationCommands("1/1/1", 1, { username: s.sub.pppoeUsername, password: NEW_PASSWORD, vlanProfile: "omvinet666" }),
      secrets: [NEW_PASSWORD],
      pppoePassword: NEW_PASSWORD,
    });
    return { ...f, ...s, rotation: rotation!, run };
  }

  async function addRouter() {
    router = await RouterOsSimulator.start();
    router.addProfile({ name: "PAKET-10M", rateLimit: "10M/10M" });
    const opts = router.clientOptions();
    const [row] = await db
      .insert(networkDevices)
      .values({
        name: `RB-UJI-${randomUUID().slice(0, 8)}`,
        host: "127.0.0.1",
        apiPort: router.port,
        apiTls: false,
        username: opts.username,
        passwordEnc: box.encrypt(opts.password),
        role: "pppoe_server",
        liveMode: true,
      })
      .returning();
    created.routers.push(row!.id);
    return row!;
  }

  const oltProcessor = () =>
    processor({
      enqueueNetworkJob: async (data) => {
        enqueued.push(data);
      },
    });
  const networkProcessor = () => createNetworkActionProcessor({ db, encryptionKey: KEY, connectTimeoutMs: 1_000, commandTimeoutMs: 1_500 });
  const rotationOf = async (id: string) => (await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id)))[0]!;
  const subOf = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
  const routerJob = (r: Awaited<ReturnType<typeof setupRotation>>) => enqueued.at(-1) ?? { action: "sync_secret", subscriptionId: r.sub.id, rotationId: r.rotation.id };

  beforeEach(() => {
    enqueued.length = 0;
  });

  it("dry-run: seluruh rantai disimulasikan; ONU, router, dan password aktif tidak berubah", async () => {
    await setModes({ zteDryRun: true, mikrotikDryRun: true });
    const r = await setupRotation();
    const outcome = await oltProcessor().process({ runId: r.run.id });
    expect(outcome.status).toBe("dry_run");
    expect(sim.connections).toBe(0);
    expect(enqueued).toHaveLength(0);
    const rot = await rotationOf(r.rotation.id);
    expect(rot).toMatchObject({ status: "simulated", dryRun: true, newPasswordEnc: null });
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
    const row = await reload(r.run.id);
    expect(row.commands.some((c) => c.includes("wan-ip 1"))).toBe(true);
    expect(JSON.stringify(row)).not.toContain(NEW_PASSWORD);
  });

  it("OLT live tetapi router masih dry-run: tetap simulasi (ONU tidak diubah sendirian)", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: true });
    const r = await setupRotation();
    expect(await oltProcessor().process({ runId: r.run.id })).toMatchObject({ status: "dry_run" });
    expect(sim.connections).toBe(0);
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "simulated" });
  });

  it("live: ONU diubah dan diverifikasi dulu, router menyusul, lalu password baru menjadi aktif", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    router!.addSecret({ name: r.sub.pppoeUsername, password: PPPOE_PASSWORD, profile: "PAKET-10M", comment: `omvi:${r.customer.code}` });

    const outcome = await oltProcessor().process({ runId: r.run.id });
    expect(outcome).toMatchObject({ status: "ok" });
    // setelah langkah ONU: router belum disentuh, password aktif masih yang lama
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "onu_done" });
    expect(router!.secret(r.sub.pppoeUsername)?.password).toBe(PPPOE_PASSWORD);
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({ action: "sync_secret", rotationId: r.rotation.id, subscriptionId: r.sub.id });
    expect(sim.commandLog.some((c) => c.includes(NEW_PASSWORD))).toBe(true);

    const net = await networkProcessor().process(routerJob(r));
    expect(net).toMatchObject({ result: "ok", verified: true });
    expect(router!.secret(r.sub.pppoeUsername)?.password).toBe(NEW_PASSWORD);
    const sub = await subOf(r.sub.id);
    expect(box.decrypt(sub.pppoePasswordEnc!)).toBe(NEW_PASSWORD);
    expect(sub.pppoePasswordRotatedAt).not.toBeNull();
    expect(sub.pppoeSyncPending).toBe(false);
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "completed", newPasswordEnc: null, error: null });
    const row = await reload(r.run.id);
    expect(JSON.stringify(row)).not.toContain(NEW_PASSWORD);
  });

  it("router gagal: rotasi berhenti di 'ONU sudah, router belum' dengan password aktif tetap; ulangi menuntaskan", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    router!.addSecret({ name: r.sub.pppoeUsername, password: PPPOE_PASSWORD, profile: "PAKET-10M", comment: `omvi:${r.customer.code}` });
    expect(await oltProcessor().process({ runId: r.run.id })).toMatchObject({ status: "ok" });

    router!.failNext("/ppp/secret/set", "gangguan uji");
    const failed = await networkProcessor().process(routerJob(r));
    expect(failed.result).toBe("failed");
    const stuck = await rotationOf(r.rotation.id);
    expect(stuck.status).toBe("onu_done");
    expect(stuck.error).toContain("ONU sudah, router belum");
    expect(stuck.newPasswordEnc).not.toBeNull();
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);

    // Ulangi: hanya langkah router
    const retry = await networkProcessor().process(routerJob(r));
    expect(retry).toMatchObject({ result: "ok", verified: true });
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "completed", error: null });
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(NEW_PASSWORD);
    expect(router!.secret(r.sub.pppoeUsername)?.password).toBe(NEW_PASSWORD);
  });

  it("langkah router ditolak bila ONU belum selesai (urutan terjaga)", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    router!.addSecret({ name: r.sub.pppoeUsername, password: PPPOE_PASSWORD, profile: "PAKET-10M", comment: `omvi:${r.customer.code}` });
    const net = await networkProcessor().process({ action: "sync_secret", subscriptionId: r.sub.id, rotationId: r.rotation.id, reason: "manual" });
    expect(net.result).toBe("failed");
    expect(router!.secret(r.sub.pppoeUsername)?.password).toBe(PPPOE_PASSWORD);
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
  });

  it("gagal di ONU: rotasi 'failed', router tidak disentuh, antrean jaringan kosong", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    sim.faults.push({ match: /^wan-ip 1 /, action: "error" });
    const outcome = await oltProcessor().process({ runId: r.run.id });
    expect(outcome.status).toBe("failed");
    expect(enqueued).toHaveLength(0);
    const rot = await rotationOf(r.rotation.id);
    expect(rot.status).toBe("failed");
    expect(rot.error).toBeTruthy();
    expect(JSON.stringify(rot)).not.toContain(NEW_PASSWORD);
    expect(JSON.stringify(await reload(r.run.id))).not.toContain(NEW_PASSWORD);
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
  });

  it("antrean jaringan gagal menerima job: ONU sudah, router belum, dengan pesan jelas", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    const proc = processor({
      enqueueNetworkJob: async () => {
        throw new Error("valkey mati");
      },
    });
    expect(await proc.process({ runId: r.run.id })).toMatchObject({ status: "ok" });
    const rot = await rotationOf(r.rotation.id);
    expect(rot.status).toBe("onu_done");
    expect(rot.error).toContain("ONU sudah, router belum");
    const [latest] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, r.run.id)).orderBy(desc(oltActionRuns.createdAt));
    expect(latest!.result).toMatchObject({ routerQueued: false });
  });
  it("SN ONU di OLT beda dari SN tercatat -> rotasi ditolak sebelum menulis, rotasi 'failed' (pasti belum berubah)", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    await db.update(oltActionRuns).set({ params: { pon: "1/1/1", onuIndex: 1, expectedSn: "ZTEG99999999", pppoeUsername: r.sub.pppoeUsername } }).where(eq(oltActionRuns.id, r.run.id));
    const outcome = await oltProcessor().process({ runId: r.run.id });
    expect(outcome.status).toBe("failed");
    expect((await reload(r.run.id)).error).toContain("tidak sama dengan SN");
    expect(sim.commandLog.some((c) => c.startsWith("wan-ip"))).toBe(false);
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "failed" });
    expect(enqueued).toHaveLength(0);
  });

  it("SN tercatat tidak diketahui -> rotasi live ditolak sebelum menulis", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    await db.update(oltActionRuns).set({ params: { pon: "1/1/1", onuIndex: 1, pppoeUsername: r.sub.pppoeUsername } }).where(eq(oltActionRuns.id, r.run.id));
    expect(await oltProcessor().process({ runId: r.run.id })).toMatchObject({ status: "failed" });
    expect((await reload(r.run.id)).error).toContain("belum tercatat");
    expect(sim.commandLog.some((c) => c.startsWith("wan-ip"))).toBe(false);
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "failed" });
  });

  it("perintah terkirim tetapi gagal sesudah baris password (write ditolak): 'onu_unsure', password baru tetap tersimpan", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    sim.faults.push({ match: /^write/, action: "error" });
    expect(await oltProcessor().process({ runId: r.run.id })).toMatchObject({ status: "failed" });
    const rot = await rotationOf(r.rotation.id);
    expect(rot.status).toBe("onu_unsure");
    expect(rot.error).toContain("tidak pasti");
    expect(rot.newPasswordEnc).not.toBeNull();
    expect(JSON.stringify(rot)).not.toContain(NEW_PASSWORD);
    expect(enqueued).toHaveLength(0);
    expect(box.decrypt((await subOf(r.sub.id)).pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
  });

  it("koneksi putus di tengah skrip -> 'onu_unsure' (bukan 'failed' yang boleh dibatalkan)", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    sim.faults.push({ match: /^end/, action: "drop" });
    expect(await oltProcessor().process({ runId: r.run.id })).toMatchObject({ status: "failed" });
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "onu_unsure" });
  });

  it("run rotasi berstatus 'running' (job stalled dikirim ulang) tidak mengirim perintah lagi; rotasi jadi 'onu_unsure'", async () => {
    await setModes({ zteDryRun: false, mikrotikDryRun: false });
    await addRouter();
    const r = await setupRotation();
    await db.update(oltActionRuns).set({ status: "running", startedAt: new Date() }).where(eq(oltActionRuns.id, r.run.id));
    const outcome = await oltProcessor().process({ runId: r.run.id });
    expect(outcome).toMatchObject({ status: "failed", retry: false });
    expect(sim.connections).toBe(0);
    expect(await rotationOf(r.rotation.id)).toMatchObject({ status: "onu_unsure" });
    const row = await reload(r.run.id);
    expect(row).toMatchObject({ status: "failed", secretPayloadEnc: null });
    expect(row.error).toContain("tidak pasti");
  });
});
