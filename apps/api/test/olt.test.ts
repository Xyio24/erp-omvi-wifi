/**
 * Uji API provisioning ONU, aksi jarak jauh ONU, dan rotasi password PPPoE. Antrean = transport memori
 * (tanpa Valkey) dan tidak ada koneksi ke OLT/router: worker tidak dijalankan di sini (lihat
 * apps/worker/test/olt-actions.test.ts untuk eksekusi terhadap simulator).
 * Data fiktif: email *@test.local, "Pelanggan Contoh", SN ZTEG0000xxxx, IP 192.0.2.x.
 */
import { and, eq, inArray } from "@omvi/db";
import { auditLogs, customers, oltActionRuns, olts, onuDevices, ontModels, packages, ponPorts, pppoeRotations, settings, subscriptions, workOrders } from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { setPppoeMode } from "./pppoe-mode-helpers";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import { createMemoryNetworkTransport, setNetworkJobTransport, type MemoryNetworkTransport } from "../src/services/network-actions";
import { memoryOltTransport, type MemoryOltTransport } from "../src/services/olt-actions";
import { loginAs, type Client } from "./auth-helpers";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const PPPOE_PASSWORD = "Pppoe#Lama-Uji1";
const OLT_PASSWORD = "sandi-olt-uji-77";
const SN = "ZTEG00000101";

let owner: Client, superAdmin: Client, admin: Client, noc: Client, kasir: Client, teknisi: Client, sales: Client;
let oltQueue: MemoryOltTransport;
let netQueue: MemoryNetworkTransport;
const responses: string[] = [];
let n = 0;

const created = {
  subs: [] as string[],
  customers: [] as string[],
  packages: [] as string[],
  olts: [] as string[],
  pons: [] as string[],
  wos: [] as string[],
  devices: [] as string[],
  models: [] as string[],
};

async function setSetting(key: string, value: Record<string, unknown>) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

/**
 * Setting "provisioning" dipakai untuk VLAN/template. legacyDryRun meniru nilai lama provisioning.dryRun yang
 * masih tersimpan di database: harus DIABAIKAN (keputusan owner #95, satu saklar global zte.dryRun).
 */
async function setProvisioning(legacyDryRun?: boolean) {
  await setSetting("provisioning", {
    ...(legacyDryRun === undefined ? {} : { dryRun: legacyDryRun }),
    pppoeVlan: 666,
    hotspotVlan: 999,
    vlanProfile: "omvinet666",
    tcontProfile: "100M",
    ssidTemplate: "OMVI-{{nomor_admin}}",
  });
}

async function addOlt(over: Partial<typeof olts.$inferInsert> = {}) {
  const [olt] = await db
    .insert(olts)
    .values({
      name: `OLT-UJI-${++n}-${Date.now() % 1_000_000}`,
      mgmtHost: "192.0.2.10",
      cliProtocol: "telnet",
      cliUsername: "noc-uji",
      cliPasswordEnc: box.encrypt(OLT_PASSWORD),
      ...over,
    })
    .returning();
  created.olts.push(olt!.id);
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  created.pons.push(pon!.id);
  return { olt: olt!, pon: pon! };
}

async function addSub(fx: { pon: { id: string } } | null, over: Partial<typeof subscriptions.$inferInsert> = {}) {
  const tag = `${Date.now() % 1_000_000}${++n}`;
  const [pkg] = await db.insert(packages).values({ name: `Paket OLT ${tag}`, speedMbps: 10, price: 150_000, mikrotikProfile: "PAKET-10M" }).returning();
  created.packages.push(pkg!.id);
  const [customer] = await db.insert(customers).values({ code: `OLT${tag}`, name: "Pelanggan Contoh" }).returning();
  created.customers.push(customer!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkg!.id,
      status: "active",
      pppoeUsername: `olt${tag}`,
      pppoePasswordEnc: box.encrypt(PPPOE_PASSWORD),
      ponPortId: fx?.pon.id ?? null,
      ...over,
    })
    .returning();
  created.subs.push(sub!.id);
  return { sub: sub!, customer: customer! };
}

async function addWo(subscriptionId: string, customerId: string, type: "psb" | "dismantle", status: "in_progress" | "closed" = "in_progress") {
  const [wo] = await db
    .insert(workOrders)
    .values({ code: `WO-OLT-${++n}-${Date.now() % 1_000_000}`, type, status, title: "WO uji", customerId, subscriptionId, submission: { stage1: {}, stage2: {} } })
    .returning();
  created.wos.push(wo!.id);
  return wo!;
}

const audits = (entityId: string, action: string) =>
  db.select().from(auditLogs).where(and(eq(auditLogs.entityId, entityId), eq(auditLogs.action, action)));

async function track(client: Client, path: string, init?: { method?: string; body?: unknown }) {
  const res = await client(path, init);
  responses.push(`${init?.method ?? "GET"} ${path} ${res.status} ${await res.clone().text()}`);
  return res;
}

beforeAll(async () => {
  await setPppoeMode("unique"); // perilaku password unik per layanan (mode bersama diuji di pppoe-shared.test.ts)
  [owner, superAdmin, admin, noc, kasir, teknisi, sales] = await Promise.all([
    loginAs("olt-owner@test.local", ["owner"]),
    loginAs("olt-super@test.local", ["super_admin"]),
    loginAs("olt-admin@test.local", ["admin"]),
    loginAs("olt-noc@test.local", ["noc"]),
    loginAs("olt-kasir@test.local", ["kasir"]),
    loginAs("olt-teknisi@test.local", ["teknisi"]),
    loginAs("olt-sales@test.local", ["sales"]),
  ]);
  oltQueue = memoryOltTransport();
  netQueue = createMemoryNetworkTransport();
  setNetworkJobTransport(netQueue);
});

beforeEach(async () => {
  oltQueue.jobs.length = 0;
  oltQueue.failWith = null;
  netQueue.jobs.length = 0;
  netQueue.failWith = null;
  await setSetting("zte", { dryRun: true });
  await setProvisioning();
});

afterEach(async () => {
  if (created.subs.length) {
    await db.delete(pppoeRotations).where(inArray(pppoeRotations.subscriptionId, created.subs));
    await db.delete(oltActionRuns).where(inArray(oltActionRuns.subscriptionId, created.subs));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.subs));
  }
  if (created.olts.length) {
    await db.delete(oltActionRuns).where(inArray(oltActionRuns.oltId, created.olts));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, created.olts));
  }
  if (created.wos.length) await db.delete(workOrders).where(inArray(workOrders.id, created.wos));
  if (created.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, created.subs));
  if (created.customers.length) await db.delete(customers).where(inArray(customers.id, created.customers));
  if (created.packages.length) await db.delete(packages).where(inArray(packages.id, created.packages));
  if (created.pons.length) await db.delete(ponPorts).where(inArray(ponPorts.id, created.pons));
  if (created.olts.length) await db.delete(olts).where(inArray(olts.id, created.olts));
  for (const list of Object.values(created)) list.length = 0;
});

afterAll(async () => {
  setNetworkJobTransport(null);
  await setSetting("zte", { dryRun: true });
  // Rahasia tidak boleh bocor di respons mana pun
  for (const r of responses) {
    expect(r).not.toContain(OLT_PASSWORD);
    expect(r).not.toContain(PPPOE_PASSWORD);
    expect(r).not.toMatch(/Enc"|secretPayload|newPasswordEnc|cliPasswordEnc|pppoePasswordEnc/);
  }
  await pool.end();
});

describe("RBAC", () => {
  it("wajib login; teknisi/kasir/sales ditolak; admin & noc diizinkan", async () => {
    const anon = await (await import("../src/app")).app.request("/api/olt/olts");
    expect(anon.status).toBe(401);
    const fx = await addOlt();
    const { sub } = await addSub(fx);
    const reads = ["/api/olt/olts", "/api/olt/runs", "/api/olt/queue", "/api/olt/rotations", `/api/olt/subscriptions/${sub.id}`];
    for (const client of [teknisi, kasir, sales]) {
      for (const path of reads) expect((await client(path)).status, path).toBe(403);
      expect((await client(`/api/olt/subscriptions/${sub.id}/scan`, { method: "POST" })).status).toBe(403);
      expect((await client(`/api/olt/olts/${fx.olt.id}/test`, { method: "POST" })).status).toBe(403);
      expect((await client(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(403);
    }
    for (const client of [admin, noc, owner, superAdmin]) {
      for (const path of reads) expect((await client(path)).status, path).toBe(200);
    }
    expect(oltQueue.jobs).toHaveLength(0);
  });

  it("saklar live OLT hanya owner/super_admin; admin & noc ditolak", async () => {
    const { olt } = await addOlt();
    for (const client of [admin, noc, teknisi]) {
      expect((await client(`/api/olt/olts/${olt.id}/live`, { method: "PUT", body: { live: true } })).status).toBe(403);
    }
    expect((await db.select().from(olts).where(eq(olts.id, olt.id)))[0]!.liveMode).toBe(false);
  });

  it("pengaturan zte (kill switch) hanya owner/super_admin", async () => {
    for (const client of [admin, noc, kasir]) {
      expect((await client("/api/settings/zte", { method: "PUT", body: { dryRun: false } })).status).toBe(403);
    }
    expect((await track(owner, "/api/settings/zte", { method: "PUT", body: { dryRun: "tidak" } })).status).toBe(400);
  });
});

describe("OLT: status, tes koneksi, saklar live, kill switch", () => {
  it("daftar OLT tidak membocorkan kredensial dan menunjukkan mode efektif dry-run", async () => {
    const { olt } = await addOlt();
    const list = await j(track(noc, "/api/olt/olts"));
    const row = list.find((o: { id: string }) => o.id === olt.id);
    expect(row).toMatchObject({ hasCliPassword: true, liveMode: false, cliUsername: "noc-uji", effective: { mode: "dry_run" } });
    expect(JSON.stringify(row)).not.toContain(OLT_PASSWORD);
    expect(Object.keys(row).some((k) => k.endsWith("Enc"))).toBe(false);
  });

  it("tes koneksi: run antre + job; OLT tanpa kredensial ditolak 409; OLT tidak ada 404", async () => {
    const { olt } = await addOlt();
    const res = await track(noc, `/api/olt/olts/${olt.id}/test`, { method: "POST" });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run).toMatchObject({ action: "test_connection", status: "queued", oltId: olt.id });
    expect(run).not.toHaveProperty("secretPayloadEnc");
    expect(oltQueue.jobs.at(-1)?.data).toEqual({ runId: run.id });
    expect(oltQueue.jobs.at(-1)?.options.attempts).toBeGreaterThan(1); // aksi baca boleh dicoba ulang
    expect((await audits(olt.id, "olt.request.test_connection")).length).toBe(1);

    const bare = await addOlt({ cliPasswordEnc: null });
    expect((await noc(`/api/olt/olts/${bare.olt.id}/test`, { method: "POST" })).status).toBe(409);
    expect((await noc(`/api/olt/olts/${crypto.randomUUID()}/test`, { method: "POST" })).status).toBe(404);
  });

  it("jika antrean gagal, run ditandai gagal dan tidak menggantung", async () => {
    const { olt } = await addOlt();
    oltQueue.failWith = "valkey mati";
    const res = await noc(`/api/olt/olts/${olt.id}/test`, { method: "POST" });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run.status).toBe("failed");
    expect(run.error).toBeTruthy();
  });

  it("owner mengaktifkan live: diaudit; tanpa kredensial 409; mode efektif tetap dry-run selama kill switch menyala", async () => {
    const { olt } = await addOlt();
    const on = await track(owner, `/api/olt/olts/${olt.id}/live`, { method: "PUT", body: { live: true } });
    expect(on.status).toBe(200);
    expect(await j(on)).toMatchObject({ liveMode: true, effective: { mode: "dry_run", zteDryRun: true } });
    expect((await audits(olt.id, "olt.live_enabled")).length).toBe(1);

    // Dry-run global dimatikan lewat pengaturan (diaudit): satu saklar global + saklar OLT = live,
    // walau nilai lama provisioning.dryRun = true masih tersimpan (diabaikan, keputusan #95)
    await setProvisioning(true);
    expect((await track(owner, "/api/settings/zte", { method: "PUT", body: { dryRun: false } })).status).toBe(200);
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "zte.dry_run_disabled"))).length).toBeGreaterThan(0);
    let eff = (await j(noc("/api/olt/olts"))).find((o: { id: string }) => o.id === olt.id).effective;
    expect(eff.mode).toBe("live");
    expect(eff).not.toHaveProperty("provisioningDryRun");

    // kill switch menyala lagi -> dry-run walau OLT live
    expect((await owner("/api/settings/zte", { method: "PUT", body: { dryRun: true } })).status).toBe(200);
    eff = (await j(noc("/api/olt/olts"))).find((o: { id: string }) => o.id === olt.id).effective;
    expect(eff.mode).toBe("dry_run");
    expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "zte.dry_run_enabled"))).length).toBeGreaterThan(0);

    const off = await superAdmin(`/api/olt/olts/${olt.id}/live`, { method: "PUT", body: { live: false } });
    expect((await j(off)).liveMode).toBe(false);

    const bare = await addOlt({ cliPasswordEnc: null });
    expect((await owner(`/api/olt/olts/${bare.olt.id}/live`, { method: "PUT", body: { live: true } })).status).toBe(409);
    expect((await owner(`/api/olt/olts/${olt.id}/live`, { method: "PUT", body: { live: "ya" } })).status).toBe(400);
  });
});

describe("provisioning", () => {
  it("antrean: WO PSB yang menunggu registrasi ONU", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx);
    const wo = await addWo(sub.id, customer.id, "psb");
    const rows = await j(track(noc, "/api/olt/queue"));
    const row = rows.find((r: { workOrderId: string }) => r.workOrderId === wo.id);
    expect(row).toMatchObject({ subscriptionId: sub.id, customerCode: customer.code, ponCode: "1.1.1", oltName: fx.olt.name, hasPppoePassword: true });
    // Setelah ONU terdaftar, hilang dari antrean
    await db.update(subscriptions).set({ onuIndex: 5 }).where(eq(subscriptions.id, sub.id));
    expect((await j(noc("/api/olt/queue"))).some((r: { workOrderId: string }) => r.workOrderId === wo.id)).toBe(false);
  });

  it("scan membuat run baca; layanan tanpa PON/OLT ditolak", async () => {
    const fx = await addOlt();
    const { sub } = await addSub(fx);
    const res = await track(noc, `/api/olt/subscriptions/${sub.id}/scan`, { method: "POST" });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run).toMatchObject({ action: "scan_uncfg", params: { pon: "1/1/1" } });
    const lone = await addSub(null);
    expect((await noc(`/api/olt/subscriptions/${lone.sub.id}/scan`, { method: "POST" })).status).toBe(409);
  });

  it("pratinjau: password disamarkan; membuka password hanya owner/super/noc dan diaudit", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx);
    const wo = await addWo(sub.id, customer.id, "psb");
    const body = { sn: SN, onuIndex: 5, workOrderId: wo.id };

    const masked = await j(track(admin, `/api/olt/subscriptions/${sub.id}/provision/preview`, { method: "POST", body }));
    expect(masked).toMatchObject({ revealed: false, sn: SN, onuIndex: 5, ponCode: "1.1.1", effective: { mode: "dry_run" } });
    const text = JSON.stringify(masked.commands);
    expect(text).not.toContain(PPPOE_PASSWORD);
    expect(text).toContain("onu 5 type");
    expect(masked.commands.at(-1)).toBe("write");

    // admin tidak boleh membuka password
    expect((await admin(`/api/olt/subscriptions/${sub.id}/provision/preview`, { method: "POST", body: { ...body, reveal: true } })).status).toBe(403);
    expect((await audits(sub.id, "reveal_pppoe_password")).length).toBe(0);

    const revealRes = await noc(`/api/olt/subscriptions/${sub.id}/provision/preview`, { method: "POST", body: { ...body, reveal: true } });
    expect(revealRes.status).toBe(200);
    expect(revealRes.headers.get("cache-control")).toContain("no-store");
    const revealed = await j(revealRes);
    expect(revealed.revealed).toBe(true);
    expect(JSON.stringify(revealed.commands)).toContain(PPPOE_PASSWORD);
    expect((await audits(sub.id, "reveal_pppoe_password")).length).toBe(1);
    expect(oltQueue.jobs).toHaveLength(0); // pratinjau tidak mengantre apa pun
  });

  it("validasi: SN, nomor ONU, nomor bentrok, ONU sudah ada, tanpa password PPPoE, WO bukan milik layanan", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx);
    const url = `/api/olt/subscriptions/${sub.id}/provision/preview`;
    expect((await noc(url, { method: "POST", body: { sn: "bukan sn", onuIndex: 5 } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 0 } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 129 } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 1.5 } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { sn: SN } })).status).toBe(400);

    await addSub(fx, { onuIndex: 7 });
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 7 } })).status).toBe(409);

    const other = await addSub(fx);
    const foreignWo = await addWo(other.sub.id, other.customer.id, "psb");
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 8, workOrderId: foreignWo.id } })).status).toBe(409);
    const dismantle = await addWo(sub.id, customer.id, "dismantle");
    expect((await noc(url, { method: "POST", body: { sn: SN, onuIndex: 8, workOrderId: dismantle.id } })).status).toBe(409);

    const nopass = await addSub(fx, { pppoePasswordEnc: null });
    expect((await noc(`/api/olt/subscriptions/${nopass.sub.id}/provision/preview`, { method: "POST", body: { sn: SN, onuIndex: 9 } })).status).toBe(409);

    const hasOnu = await addSub(fx, { onuIndex: 3 });
    expect((await noc(`/api/olt/subscriptions/${hasOnu.sub.id}/provision/preview`, { method: "POST", body: { sn: SN, onuIndex: 9 } })).status).toBe(409);
  });

  it("jalankan: run antre dengan perintah tersamarkan; perintah asli hanya terenkripsi; aksi tulis tidak diulang otomatis", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx);
    const wo = await addWo(sub.id, customer.id, "psb");
    const res = await track(noc, `/api/olt/subscriptions/${sub.id}/provision`, { method: "POST", body: { sn: SN, onuIndex: 5, workOrderId: wo.id } });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run).toMatchObject({ action: "provision", status: "queued", subscriptionId: sub.id, workOrderId: wo.id, params: { onuIndex: 5, sn: SN, pon: "1/1/1" } });
    expect(JSON.stringify(run)).not.toContain(PPPOE_PASSWORD);
    expect(run.commands.some((c: string) => c.startsWith("onu 5 type"))).toBe(true);
    expect(oltQueue.jobs.at(-1)).toMatchObject({ data: { runId: run.id }, options: { attempts: 1 } });

    const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, run.id));
    expect(row!.secretPayloadEnc).toBeTruthy();
    expect(JSON.stringify(row!.commands)).not.toContain(PPPOE_PASSWORD);
    const payload = JSON.parse(box.decrypt(row!.secretPayloadEnc!));
    expect(payload.commands.join("\n")).toContain(PPPOE_PASSWORD);
    expect(payload.pppoePassword).toBe(PPPOE_PASSWORD);

    const [audit] = await audits(sub.id, "olt.request.provision");
    expect(JSON.stringify(audit)).not.toContain(PPPOE_PASSWORD);

    // Layanan yang sama tidak boleh punya dua aksi tulis berjalan bersamaan
    expect((await noc(`/api/olt/subscriptions/${sub.id}/provision`, { method: "POST", body: { sn: SN, onuIndex: 6 } })).status).toBe(409);

    const detail = await j(track(noc, `/api/olt/runs/${run.id}`));
    expect(detail).not.toHaveProperty("secretPayloadEnc");
    const list = await j(track(admin, `/api/olt/runs?subscriptionId=${sub.id}`));
    expect(list.map((r: { id: string }) => r.id)).toContain(run.id);
    const overview = await j(track(noc, `/api/olt/subscriptions/${sub.id}`));
    expect(overview).toMatchObject({ subscriptionId: sub.id, ponCode: "1.1.1", olt: { id: fx.olt.id, effective: { mode: "dry_run" } } });
    expect(overview.runs[0].id).toBe(run.id);
  });

  it("riwayat: filter aksi, id tidak valid 400, tidak ada 404", async () => {
    expect((await noc("/api/olt/runs?action=ngawur")).status).toBe(400);
    expect((await noc("/api/olt/runs/bukan-uuid")).status).toBe(400);
    expect((await noc(`/api/olt/runs/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await noc("/api/olt/runs?action=provision&limit=5")).status).toBe(200);
  });
});

describe("aksi jarak jauh ONU", () => {
  it("butuh ONU terdaftar; reboot/detail/wifi membuat run", async () => {
    const fx = await addOlt();
    const empty = await addSub(fx);
    for (const path of ["detail", "reboot"]) {
      expect((await noc(`/api/olt/subscriptions/${empty.sub.id}/onu/${path}`, { method: "POST" })).status, path).toBe(409);
    }
    const { sub } = await addSub(fx, { onuIndex: 5 });

    const reboot = await track(noc, `/api/olt/subscriptions/${sub.id}/onu/reboot`, { method: "POST" });
    expect(reboot.status).toBe(202);
    const rebootRun = await j(reboot);
    expect(rebootRun).toMatchObject({ action: "onu_reboot", params: { pon: "1/1/1", onuIndex: 5 } });
    expect(rebootRun.commands).toContain("reboot");
    expect((await audits(sub.id, "olt.request.onu_reboot")).length).toBe(1);
    // aksi tulis kedua selagi yang pertama belum selesai ditolak
    expect((await noc(`/api/olt/subscriptions/${sub.id}/onu/wifi`, { method: "POST", body: { ssid: "WiFi_Contoh" } })).status).toBe(409);

    const detail = await track(noc, `/api/olt/subscriptions/${sub.id}/onu/detail`, { method: "POST" });
    expect(detail.status).toBe(202);
    expect(oltQueue.jobs.at(-1)?.options.attempts).toBeGreaterThan(1);
  });

  it("WiFi: validasi dan password tidak pernah tersimpan di perintah/riwayat", async () => {
    const fx = await addOlt();
    const { sub } = await addSub(fx, { onuIndex: 5 });
    const url = `/api/olt/subscriptions/${sub.id}/onu/wifi`;
    expect((await noc(url, { method: "POST", body: {} })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { ssid: "Ada Spasi" } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { ssid: "WiFi_Contoh", password: "pendek" } })).status).toBe(400);
    expect((await noc(url, { method: "POST", body: { password: "sandi?bantuan1" } })).status).toBe(400);

    const wifiPassword = "WifiSandi-Uji9";
    const res = await track(noc, url, { method: "POST", body: { ssid: "WiFi_Contoh", password: wifiPassword } });
    expect(res.status).toBe(202);
    const run = await j(res);
    expect(run.params).toMatchObject({ ssid: "WiFi_Contoh", passwordChanged: true });
    expect(JSON.stringify(run)).not.toContain(wifiPassword);
    const [audit] = await audits(sub.id, "olt.request.onu_wifi");
    expect(JSON.stringify(audit)).not.toContain(wifiPassword);
    const [row] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, run.id));
    expect(box.decrypt(row!.secretPayloadEnc!)).toContain(wifiPassword);
  });

  it("SN ONU yang tercatat ikut ke run (inventaris > provisioning terakhir > WO PSB); tanpa catatan = null", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx, { onuIndex: 5 });
    const paramsOf = async (path: string) => (await j(noc(`/api/olt/subscriptions/${sub.id}/onu/${path}`, { method: "POST" }))).params;
    const finishRuns = () =>
      db.update(oltActionRuns).set({ status: "failed", finishedAt: new Date() }).where(and(eq(oltActionRuns.subscriptionId, sub.id), eq(oltActionRuns.status, "queued")));

    expect((await paramsOf("reboot")).expectedSn).toBeNull();
    await finishRuns();

    // WO PSB: isian SN tahap 1 (huruf kecil dinormalkan)
    const psb = await addWo(sub.id, customer.id, "psb");
    await db.update(workOrders).set({ submission: { stage1: { ontSn: "zteg00000201" }, stage2: {} } }).where(eq(workOrders.id, psb.id));
    expect((await paramsOf("reboot")).expectedSn).toBe("ZTEG00000201");
    await finishRuns();

    // provisioning live terakhir yang berhasil mengalahkan WO
    await db
      .insert(oltActionRuns)
      .values({ action: "provision", oltId: fx.olt.id, subscriptionId: sub.id, status: "ok", params: { sn: "ZTEG00000202" }, actorLabel: "Penguji" });
    expect((await paramsOf("reboot")).expectedSn).toBe("ZTEG00000202");
    await finishRuns();

    // ONT terpasang di inventaris adalah sumber utama; ikut ke wifi, rotasi, dan hapus ONU
    // Model sendiri supaya tidak mengganggu tes inventaris yang berjalan paralel
    const tag = `${Date.now() % 1_000_000}${++n}`;
    const [model] = await db.insert(ontModels).values({ name: `Model Uji OLT ${tag}`, prefix: `UJIOLT${tag}` }).returning();
    created.models.push(model!.id);
    const [device] = await db.insert(onuDevices).values({ assetCode: `UJIOLT${tag}-001`, modelId: model!.id, gponSn: "ZTEG0000F203", status: "installed" }).returning();
    created.devices.push(device!.id);
    await db.update(subscriptions).set({ onuDeviceId: device!.id }).where(eq(subscriptions.id, sub.id));
    const wifi = await j(noc(`/api/olt/subscriptions/${sub.id}/onu/wifi`, { method: "POST", body: { ssid: "WiFi_Contoh" } }));
    expect(wifi.params.expectedSn).toBe("ZTEG0000F203");
    await finishRuns();
    const dismantle = await addWo(sub.id, customer.id, "dismantle");
    const remove = await j(noc(`/api/olt/subscriptions/${sub.id}/onu/remove`, { method: "POST", body: { workOrderId: dismantle.id, confirm: customer.code } }));
    expect(remove.params.expectedSn).toBe("ZTEG0000F203");
    await finishRuns();
    const rotate = await j(noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" }));
    expect(rotate.run.params.expectedSn).toBe("ZTEG0000F203");
    expect(JSON.stringify(rotate)).not.toContain(PPPOE_PASSWORD);
  });

  it("hapus ONU: hanya dari WO dismantle milik layanan + ketik ID pelanggan", async () => {
    const fx = await addOlt();
    const { sub, customer } = await addSub(fx, { onuIndex: 5 });
    const url = `/api/olt/subscriptions/${sub.id}/onu/remove`;
    const psb = await addWo(sub.id, customer.id, "psb");
    const dismantle = await addWo(sub.id, customer.id, "dismantle");
    const closed = await addWo(sub.id, customer.id, "dismantle", "closed");
    const foreign = await addSub(fx, { onuIndex: 6 });
    const foreignWo = await addWo(foreign.sub.id, foreign.customer.id, "dismantle");

    expect((await noc(url, { method: "POST", body: { confirm: customer.code } })).status).toBe(400); // tanpa WO
    expect((await noc(url, { method: "POST", body: { workOrderId: psb.id, confirm: customer.code } })).status).toBe(409);
    expect((await noc(url, { method: "POST", body: { workOrderId: closed.id, confirm: customer.code } })).status).toBe(409);
    expect((await noc(url, { method: "POST", body: { workOrderId: foreignWo.id, confirm: customer.code } })).status).toBe(409);
    expect((await noc(url, { method: "POST", body: { workOrderId: crypto.randomUUID(), confirm: customer.code } })).status).toBe(404);
    expect((await noc(url, { method: "POST", body: { workOrderId: dismantle.id, confirm: "SALAH" } })).status).toBe(400);
    expect(oltQueue.jobs).toHaveLength(0);

    const ok = await track(noc, url, { method: "POST", body: { workOrderId: dismantle.id, confirm: customer.code.toLowerCase() } });
    expect(ok.status).toBe(202);
    const run = await j(ok);
    expect(run).toMatchObject({ action: "onu_remove", workOrderId: dismantle.id });
    expect(run.commands).toContain("no onu 5");
    expect(run.commands.every((c: string) => !/\b(erase|reload)\b/.test(c))).toBe(true);

    const overview = await j(noc(`/api/olt/subscriptions/${sub.id}`));
    expect(overview.dismantleOrders.map((w: { id: string }) => w.id)).toContain(dismantle.id);
    expect(overview.dismantleOrders.map((w: { id: string }) => w.id)).not.toContain(closed.id);
  });
});

describe("rotasi password PPPoE", () => {
  async function setup(over: Partial<typeof subscriptions.$inferInsert> = {}) {
    const fx = await addOlt();
    const s = await addSub(fx, { onuIndex: 5, ...over });
    return { ...fx, ...s };
  }

  it("rotasi: password baru tersimpan terenkripsi sebagai pending, password aktif tidak berubah, hanya satu rotasi terbuka", async () => {
    const { sub } = await setup();
    const res = await track(noc, `/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" });
    expect(res.status).toBe(202);
    const body = await j(res);
    expect(body.rotation).toMatchObject({ status: "pending", hasNewPassword: true, open: true, subscriptionId: sub.id });
    expect(body.run).toMatchObject({ action: "rotate_pppoe", status: "queued", rotationId: body.rotation.id });
    expect(oltQueue.jobs.at(-1)?.options.attempts).toBe(1);

    const [row] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, body.rotation.id));
    const newPassword = box.decrypt(row!.newPasswordEnc!);
    expect(newPassword).not.toBe(PPPOE_PASSWORD);
    expect(newPassword.length).toBeGreaterThanOrEqual(12);
    const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, sub.id));
    expect(box.decrypt(after!.pppoePasswordEnc!)).toBe(PPPOE_PASSWORD);
    expect(after!.pppoePasswordRotatedAt).toBeNull();
    // password baru tidak ada di respons, perintah tersimpan, maupun audit
    expect(JSON.stringify(body)).not.toContain(newPassword);
    const [run] = await db.select().from(oltActionRuns).where(eq(oltActionRuns.id, body.run.id));
    expect(JSON.stringify(run!.commands)).not.toContain(newPassword);
    expect(box.decrypt(run!.secretPayloadEnc!)).toContain(newPassword);
    expect(JSON.stringify(await audits(sub.id, "olt.request.rotate_pppoe"))).not.toContain(newPassword);

    // satu rotasi terbuka per layanan
    expect((await noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(409);
  });

  it("beralih ke mode bersama: rotasi pending/gagal dibatalkan otomatis; yang sudah menyentuh ONU tetap bisa diselesaikan", async () => {
    const pendingSub = (await setup()).sub;
    const failedSub = (await setup()).sub;
    const doneSub = (await setup()).sub;
    const unsureSub = (await setup()).sub;
    const rotationFor = async (subId: string) => {
      const start = await j(noc(`/api/olt/subscriptions/${subId}/rotate-pppoe`, { method: "POST" }));
      await db.update(oltActionRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(oltActionRuns.id, start.run.id));
      return start.rotation.id as string;
    };
    const pendingId = await rotationFor(pendingSub.id);
    const failedId = await rotationFor(failedSub.id);
    const doneId = await rotationFor(doneSub.id);
    const unsureId = await rotationFor(unsureSub.id);
    await db.update(pppoeRotations).set({ status: "failed", error: "ONU tidak merespons" }).where(eq(pppoeRotations.id, failedId));
    await db.update(pppoeRotations).set({ status: "onu_done", onuDoneAt: new Date() }).where(eq(pppoeRotations.id, doneId));
    await db.update(pppoeRotations).set({ status: "onu_unsure" }).where(eq(pppoeRotations.id, unsureId));
    netQueue.jobs.length = 0;

    expect((await owner("/api/settings/pppoe", { method: "PUT", body: { mode: "shared" } })).status).toBe(200);
    try {
      const statusOf = async (id: string) => (await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, id)))[0]!;
      expect(await statusOf(pendingId)).toMatchObject({ status: "cancelled", newPasswordEnc: null });
      expect(await statusOf(failedId)).toMatchObject({ status: "cancelled", newPasswordEnc: null });
      expect((await statusOf(doneId)).status).toBe("onu_done");
      expect((await statusOf(unsureId)).status).toBe("onu_unsure");
      const cancelAudits = await db.select().from(auditLogs).where(eq(auditLogs.action, "pppoe.rotations_cancelled"));
      expect(cancelAudits.length).toBeGreaterThanOrEqual(1);

      // rotasi baru ditolak; mengulang rotasi yang sudah dibatalkan juga (dan tidak menulis ke ONU)
      expect((await noc(`/api/olt/subscriptions/${pendingSub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(409);
      expect((await noc(`/api/olt/rotations/${pendingId}/retry`, { method: "POST" })).status).toBe(409);

      // ONU sudah memakai password baru: langkah router boleh diselesaikan walau mode bersama
      const retry = await noc(`/api/olt/rotations/${doneId}/retry`, { method: "POST" });
      expect(retry.status).toBe(202);
      expect(netQueue.jobs).toHaveLength(1);
      expect(netQueue.jobs[0]).toMatchObject({ action: "sync_secret", subscriptionId: doneSub.id, rotationId: doneId });
      // hasil ONU tidak pasti: boleh diulang supaya bisa diselesaikan
      expect((await noc(`/api/olt/rotations/${unsureId}/retry`, { method: "POST" })).status).toBe(202);
    } finally {
      await setPppoeMode("unique");
    }
  });

  it("tidak layak: ONU belum terdaftar, layanan berhenti/pending", async () => {
    const fx = await addOlt();
    const noOnu = await addSub(fx);
    expect((await noc(`/api/olt/subscriptions/${noOnu.sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(409);
    const stopped = await addSub(fx, { onuIndex: 3, status: "terminated" });
    expect((await noc(`/api/olt/subscriptions/${stopped.sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(409);
    const pending = await addSub(fx, { onuIndex: 4, status: "pending_install" });
    expect((await noc(`/api/olt/subscriptions/${pending.sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(409);
  });

  it("gagal di ONU: batalkan atau ulangi (langkah ONU) dengan password baru yang sama", async () => {
    const { sub } = await setup();
    const start = await j(noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" }));
    const rotationId = start.rotation.id as string;
    // worker menandai gagal di ONU dan menyelesaikan run
    await db.update(pppoeRotations).set({ status: "failed", error: "ONU tidak merespons" }).where(eq(pppoeRotations.id, rotationId));
    await db.update(oltActionRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(oltActionRuns.id, start.run.id));

    const retry = await track(noc, `/api/olt/rotations/${rotationId}/retry`, { method: "POST" });
    expect(retry.status).toBe(202);
    const retried = await j(retry);
    expect(retried.rotation).toMatchObject({ status: "pending", error: null });
    expect(retried.run).toMatchObject({ action: "rotate_pppoe", rotationId, params: { retry: true } });
    expect(netQueue.jobs).toHaveLength(0); // router belum disentuh

    // pending tidak bisa dicoba ulang (sedang berjalan), tetapi bisa dibatalkan setelah worker menyelesaikan
    await db.update(oltActionRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(oltActionRuns.id, retried.run.id));
    await db.update(pppoeRotations).set({ status: "failed", error: "gagal lagi" }).where(eq(pppoeRotations.id, rotationId));
    const cancel = await track(noc, `/api/olt/rotations/${rotationId}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(200);
    expect(await j(cancel)).toMatchObject({ status: "cancelled", hasNewPassword: false, open: false });
    expect((await audits(sub.id, "olt.rotation_cancel")).length).toBe(1);
    expect((await noc(`/api/olt/rotations/${rotationId}/retry`, { method: "POST" })).status).toBe(409);
    expect((await noc(`/api/olt/rotations/${rotationId}/cancel`, { method: "POST" })).status).toBe(409);
    // setelah dibatalkan rotasi baru boleh dimulai
    expect((await noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" })).status).toBe(202);
  });

  it("hasil ONU tidak pasti (onu_unsure): boleh Ulangi dengan password yang sama, TIDAK boleh dibatalkan, tetap terbuka", async () => {
    const { sub, customer } = await setup();
    const start = await j(noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" }));
    const rotationId = start.rotation.id as string;
    await db.update(oltActionRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(oltActionRuns.id, start.run.id));
    await db.update(pppoeRotations).set({ status: "onu_unsure", error: "Hasil di ONU tidak pasti" }).where(eq(pppoeRotations.id, rotationId));

    const cancel = await noc(`/api/olt/rotations/${rotationId}/cancel`, { method: "POST" });
    expect(cancel.status).toBe(409);
    expect((await j(cancel)).error).toContain("jangan dibatalkan");
    const [kept] = await db.select().from(pppoeRotations).where(eq(pppoeRotations.id, rotationId));
    expect(kept).toMatchObject({ status: "onu_unsure" });
    expect(kept!.newPasswordEnc).not.toBeNull();
    // rotasi terbuka: tidak bisa memulai rotasi lain
    expect((await noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" })).status).toBeGreaterThanOrEqual(400);
    // tampil di daftar tindakan
    const rows = await j(noc(`/api/olt/rotations?q=${customer.code}`));
    expect(rows[0]).toMatchObject({ rotationStatus: "onu_unsure", rotationId });

    const retry = await noc(`/api/olt/rotations/${rotationId}/retry`, { method: "POST" });
    expect(retry.status).toBe(202);
    const retried = await j(retry);
    expect(retried.rotation).toMatchObject({ status: "pending", hasNewPassword: true });
    expect(retried.run).toMatchObject({ action: "rotate_pppoe", rotationId, params: { retry: true } });
    expect(netQueue.jobs).toHaveLength(0);
  });

  it("ONU sudah, router belum: Ulangi hanya mengantre langkah router (sync_secret + rotationId); tidak boleh dibatalkan", async () => {
    const { sub } = await setup();
    const start = await j(noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" }));
    const rotationId = start.rotation.id as string;
    await db.update(oltActionRuns).set({ status: "ok", finishedAt: new Date() }).where(eq(oltActionRuns.id, start.run.id));
    await db
      .update(pppoeRotations)
      .set({ status: "onu_done", onuDoneAt: new Date(), error: "ONU sudah, router belum: router tidak terjangkau" })
      .where(eq(pppoeRotations.id, rotationId));
    const oltJobsBefore = oltQueue.jobs.length;

    expect((await noc(`/api/olt/rotations/${rotationId}/cancel`, { method: "POST" })).status).toBe(409);

    const retry = await track(noc, `/api/olt/rotations/${rotationId}/retry`, { method: "POST" });
    expect(retry.status).toBe(202);
    const body = await j(retry);
    expect(body.run).toBeNull();
    expect(body.rotation).toMatchObject({ status: "onu_done", error: null });
    expect(oltQueue.jobs).toHaveLength(oltJobsBefore); // ONU tidak disentuh lagi
    expect(netQueue.jobs).toHaveLength(1);
    expect(netQueue.jobs[0]).toMatchObject({ action: "sync_secret", subscriptionId: sub.id, rotationId, syncPassword: true });
    expect((await audits(sub.id, "olt.rotation_retry_router")).length).toBe(1);

    // antrean jaringan gagal -> 503 dengan pesan jelas, status rotasi tetap
    netQueue.failWith = "valkey mati";
    expect((await noc(`/api/olt/rotations/${rotationId}/retry`, { method: "POST" })).status).toBe(503);

    // rotasi selesai tidak bisa diulang
    await db.update(pppoeRotations).set({ status: "completed", newPasswordEnc: null }).where(eq(pppoeRotations.id, rotationId));
    expect((await noc(`/api/olt/rotations/${rotationId}/retry`, { method: "POST" })).status).toBe(409);
  });

  it("daftar migrasi: yang belum pernah dirotasi muncul dengan aksi per baris; filter dan cakupan", async () => {
    const { sub, customer } = await setup();
    const rows = await j(track(noc, `/api/olt/rotations?q=${customer.code}`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subscriptionId: sub.id, customerCode: customer.code, rotatedAt: null, rotationStatus: null, ponCode: "1.1.1" });

    // sudah dirotasi -> hanya di cakupan "all"
    await db.update(subscriptions).set({ pppoePasswordRotatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
    expect(await j(noc(`/api/olt/rotations?q=${customer.code}`))).toHaveLength(0);
    expect(await j(noc(`/api/olt/rotations?scope=all&q=${customer.code}`))).toHaveLength(1);
    // karakter khusus pada pencarian tidak menjadi pola
    expect(await j(noc("/api/olt/rotations?scope=all&q=%25"))).toHaveLength(0);
    expect((await noc("/api/olt/rotations?scope=semua")).status).toBe(400);

    // rotasi "ONU sudah, router belum" selalu tampil di cakupan pending
    const start = await j(noc(`/api/olt/subscriptions/${sub.id}/rotate-pppoe`, { method: "POST" }));
    await db.update(pppoeRotations).set({ status: "onu_done" }).where(eq(pppoeRotations.id, start.rotation.id));
    const pending = await j(noc(`/api/olt/rotations?q=${customer.code}`));
    expect(pending[0]).toMatchObject({ rotationStatus: "onu_done", rotationId: start.rotation.id });
  });

  it("rotasi tidak ada -> 404; id tidak valid -> 400", async () => {
    expect((await noc(`/api/olt/rotations/${crypto.randomUUID()}/retry`, { method: "POST" })).status).toBe(404);
    expect((await noc(`/api/olt/rotations/${crypto.randomUUID()}/cancel`, { method: "POST" })).status).toBe(404);
    expect((await noc("/api/olt/rotations/xyz/retry", { method: "POST" })).status).toBe(400);
  });
});
