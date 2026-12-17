/**
 * Uji validasi work order oleh super admin (services/work-order-validation.ts) terhadap database uji `<db>_test`.
 * Data fiktif: area "TSTVL"/"TSTVM"/"TSTVN" (PON 1.12.x), "Pelanggan Contoh VL n", SN ZTEG0000Axxx,
 * email *@test.local, nomor 62812000xxxx, koordinat sekitar Monas. Semua data dihapus lagi di akhir.
 * Antrean aksi jaringan memakai transport memori (tidak ada router yang dihubungi); pesan WhatsApp hanya masuk outbox.
 */
import { addDays, buildOdpCode, buildRkCode, ODP_PORT_COUNT, PPPOE_SHARED_KEY, RK_PORT_COUNT, todayLocal } from "@omvi/core";
import { and, eq, inArray, like, sql } from "@omvi/db";
import {
  areas,
  attachments,
  auditLogs,
  cashAccounts,
  cashTransactions,
  commissions,
  customers,
  items,
  leads,
  messageOutbox,
  odpPorts,
  odps,
  olts,
  onuDevices,
  ontModels,
  packages,
  payments,
  ponPorts,
  powerReadings,
  rkPorts,
  rks,
  settings,
  staff,
  staffRoles,
  stockMovements,
  subscriptions,
  ticketEvents,
  tickets,
  workOrderAssignees,
  workOrderEvents,
  workOrders,
} from "@omvi/db/schema";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env, webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { storage } from "../src/lib/attachments";
import { createSecretBox } from "../src/lib/secrets";
import { createMemoryNetworkTransport, setNetworkJobTransport, type MemoryNetworkTransport } from "../src/services/network-actions";
import { stockBalances } from "../src/services/inventory";
import { registerWorkOrderValidationHooks } from "../src/services/validation-hooks";
import { clearValidatedHooks, registerValidatedHook } from "../src/services/work-order-validation";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown }) => Promise<Response>;
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

async function makeUser(email: string, name: string, roles: StaffRole[]) {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name, email, password });
  const [row] = await db.insert(staff).values({ name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return { email, password, staffId: row!.id };
}

async function login(email: string, password: string): Promise<Client> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return async (path, init = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const today = todayLocal();
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000099";
const P = { lat: -6.1712, lng: 106.8213 };
const P2 = { lat: -6.1745, lng: 106.8277 };

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

let owner: Client;
let superAdmin: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let techA = "";
let techB = "";
let salesStaff = "";
let transport: MemoryNetworkTransport;

let oltId = "";
let areaMain = "";
let areaBuild = "";
let areaFull = "";
let rkMain: { id: string; code: string; port: (n: number) => string };
let odpA: { id: string; code: string; port: (n: number) => string };
let odpB: { id: string; code: string; port: (n: number) => string };
/** Port ODP cadangan untuk pelanggan default (ODP di port RK 5-8, masing-masing 8 port). */
const portPool: string[] = [];
let pkgId = "";
let pkgPrice = 0;
let cashId = "";
let bankId = "";
let modelId = "";
let itemKabel = "";
let itemKonektor = "";
let itemLangka = "";
let cycleDays = 30;
let originalCommissions: unknown;
let hadCommissions = false;
let originalWoSetting: unknown;
let hadWoSetting = false;

const madeWo: string[] = [];
const madeCustomers = new Set<string>();
const madeLeads: string[] = [];
const madeFiles: string[] = [];
let seq = 0;

async function buildTopology() {
  const [olt] = await db.insert(olts).values({ name: "OLT Uji Validasi" }).returning();
  oltId = olt!.id;
  const pons = await db
    .insert(ponPorts)
    .values([
      { oltId, shelf: 1, slot: 12, port: 1, code: "1.12.1" },
      { oltId, shelf: 1, slot: 12, port: 2, code: "1.12.2" },
      { oltId, shelf: 1, slot: 12, port: 3, code: "1.12.3" },
    ])
    .returning();
  const [a1] = await db.insert(areas).values({ name: "Zona Uji Validasi", shortCode: "TSTVL", ponPortId: pons[0]!.id }).returning();
  const [a2] = await db.insert(areas).values({ name: "Zona Uji Validasi Bangun", shortCode: "TSTVM", ponPortId: pons[1]!.id }).returning();
  const [a3] = await db.insert(areas).values({ name: "Zona Uji Validasi Penuh", shortCode: "TSTVN", ponPortId: pons[2]!.id }).returning();
  areaMain = a1!.id;
  areaBuild = a2!.id;
  areaFull = a3!.id;

  const mkRk = async (areaId: string, shortCode: string, pon: string, rkNo: number) => {
    const [rk] = await db.insert(rks).values({ areaId, rkNo, code: buildRkCode(shortCode, pon, rkNo) }).returning();
    const ports = await db.insert(rkPorts).values(range(RK_PORT_COUNT).map((portNo) => ({ rkId: rk!.id, portNo }))).returning();
    return { id: rk!.id, code: rk!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  };
  rkMain = await mkRk(areaMain, "TSTVL", "1.12.1", 1);
  await mkRk(areaFull, "TSTVN", "1.12.3", 1);
  await mkRk(areaFull, "TSTVN", "1.12.3", 2);

  const mkOdp = async (rkPort: number) => {
    const [odp] = await db.insert(odps).values({ rkPortId: rkMain.port(rkPort), code: buildOdpCode(rkMain.code, rkPort), status: "active" }).returning();
    const ports = await db.insert(odpPorts).values(range(ODP_PORT_COUNT).map((portNo) => ({ odpId: odp!.id, portNo }))).returning();
    return { id: odp!.id, code: odp!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  };
  odpA = await mkOdp(1);
  odpB = await mkOdp(2);
  for (const rkPort of [5, 6, 7, 8]) {
    const o = await mkOdp(rkPort);
    for (const n of range(ODP_PORT_COUNT)) portPool.push(o.port(n));
  }
}

async function buildReference() {
  const [pkg] = await db.select().from(packages).where(eq(packages.name, "15 Mbps"));
  pkgId = pkg!.id;
  pkgPrice = pkg!.price;
  cashId = (await db.select().from(cashAccounts).where(eq(cashAccounts.name, "Kas Tunai")))[0]!.id;
  bankId = (await db.select().from(cashAccounts).where(eq(cashAccounts.name, "Rekening Transfer")))[0]!.id;
  modelId = (await db.select().from(ontModels).limit(1))[0]!.id;
  const [billing] = await db.select().from(settings).where(eq(settings.key, "billing"));
  cycleDays = (billing?.value as { cycleDays?: number } | undefined)?.cycleDays ?? 30;

  const mkItem = async (name: string, unit: string, stock: number) => {
    const [item] = await db.insert(items).values({ name, category: "Uji", unit }).returning();
    if (stock > 0) await db.insert(stockMovements).values({ itemId: item!.id, type: "in", qty: stock, refType: "manual", notes: "Stok awal uji validasi" });
    return item!.id;
  };
  itemKabel = await mkItem("Kabel Drop Uji Validasi", "m", 500);
  itemKonektor = await mkItem("Konektor Uji Validasi", "pcs", 20);
  itemLangka = await mkItem("Barang Langka Uji Validasi", "pcs", 1);

  const [com] = await db.select().from(settings).where(eq(settings.key, "commissions"));
  hadCommissions = Boolean(com);
  originalCommissions = com?.value;
  await setSetting("commissions", { psbFeePerInstall: 50_000, aeFeePerClosing: 20_000, defaultCashback: 0 });
  // Mode password PPPoE bersama (bawaan): aktivasi PSB butuh password bersama yang sudah diisi
  await setSetting(PPPOE_SHARED_KEY, { passwordEnc: sharedBox.encrypt(SHARED_PASSWORD), updatedAt: new Date().toISOString() });
  const [wo] = await db.select().from(settings).where(eq(settings.key, "work_orders"));
  hadWoSetting = Boolean(wo);
  originalWoSetting = wo?.value;
}

const sharedBox = createSecretBox(env.OMVI_ENCRYPTION_KEY);
const SHARED_PASSWORD = "contoh-bersama-123";

async function setSetting(key: string, value: unknown) {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

async function cleanup() {
  const woIds = madeWo.length ? madeWo : [UNKNOWN_ID];
  const custIds = [...madeCustomers];
  const subs = custIds.length ? await db.select({ id: subscriptions.id }).from(subscriptions).where(inArray(subscriptions.customerId, custIds)) : [];
  const subIds = subs.length ? subs.map((s) => s.id) : [UNKNOWN_ID];
  const ownerIds = [...woIds, ...subIds, ...(custIds.length ? custIds : [UNKNOWN_ID])];
  await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "work_order"), inArray(messageOutbox.refId, woIds)));
  await db.delete(commissions).where(inArray(commissions.workOrderId, woIds));
  await db.delete(powerReadings).where(inArray(powerReadings.workOrderId, woIds));
  const cashTx = await db.select({ id: payments.id }).from(payments).where(inArray(payments.subscriptionId, subIds));
  if (cashTx.length) await db.delete(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), inArray(cashTransactions.refId, cashTx.map((p) => p.id))));
  await db.delete(payments).where(inArray(payments.subscriptionId, subIds));
  // Lampiran: milik WO, hasil salinan ke pelanggan/layanan/RK/ODP
  const nodes = await db.select({ id: rks.id }).from(rks).where(inArray(rks.areaId, [areaMain, areaBuild, areaFull].filter(Boolean)));
  const odpRows = await db.select({ id: odps.id }).from(odps).where(like(odps.code, "TSTV% %"));
  const att = await db
    .select()
    .from(attachments)
    .where(inArray(attachments.ownerId, [...ownerIds, ...nodes.map((n) => n.id), ...odpRows.map((o) => o.id)]));
  for (const a of att) if (a.storageKey) await storage.delete(a.storageKey).catch(() => undefined);
  if (att.length) await db.delete(attachments).where(inArray(attachments.id, att.map((a) => a.id)));
  for (const key of madeFiles) await storage.delete(key).catch(() => undefined);
  const itemIds = [itemKabel, itemKonektor, itemLangka].filter(Boolean);
  if (itemIds.length) await db.delete(stockMovements).where(inArray(stockMovements.itemId, itemIds));
  await db.delete(workOrders).where(inArray(workOrders.id, woIds));
  if (custIds.length) await db.delete(subscriptions).where(inArray(subscriptions.customerId, custIds));
  if (madeLeads.length) await db.delete(leads).where(inArray(leads.id, madeLeads));
  if (custIds.length) await db.delete(customers).where(inArray(customers.id, custIds));
  await db.delete(onuDevices).where(like(onuDevices.gponSn, "ZTEG0000A%"));
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  await db.delete(odps).where(like(odps.code, "TSTV% %"));
  await db.delete(rks).where(inArray(rks.areaId, [areaMain, areaBuild, areaFull].filter(Boolean)));
  await db.delete(areas).where(inArray(areas.shortCode, ["TSTVL", "TSTVM", "TSTVN"]));
  if (oltId) {
    await db.delete(ponPorts).where(eq(ponPorts.oltId, oltId));
    await db.delete(olts).where(eq(olts.id, oltId));
  }
  await db.delete(settings).where(eq(settings.key, PPPOE_SHARED_KEY));
  if (hadCommissions) await setSetting("commissions", originalCommissions);
  else await db.delete(settings).where(eq(settings.key, "commissions"));
  if (hadWoSetting) await setSetting("work_orders", originalWoSetting);
  else await db.delete(settings).where(eq(settings.key, "work_orders"));
}

beforeAll(async () => {
  const [o, sa, a, k, n, t, s, tb] = await Promise.all([
    makeUser("val-owner@test.local", "Uji Validasi Owner", ["owner"]),
    makeUser("val-superadmin@test.local", "Uji Validasi Super Admin", ["super_admin"]),
    makeUser("val-admin@test.local", "Uji Validasi Admin", ["admin"]),
    makeUser("val-kasir@test.local", "Uji Validasi Kasir", ["kasir"]),
    makeUser("val-noc@test.local", "Uji Validasi NOC", ["noc"]),
    makeUser("val-teknisi-a@test.local", "Teknisi Contoh VA", ["teknisi"]),
    makeUser("val-sales@test.local", "Sales Contoh VL", ["sales"]),
    makeUser("val-teknisi-b@test.local", "Teknisi Contoh VB", ["teknisi"]),
  ]);
  techA = t.staffId;
  techB = tb.staffId;
  salesStaff = s.staffId;
  [owner, superAdmin, admin, kasir, noc, teknisi, sales] = await Promise.all([
    login(o.email, o.password),
    login(sa.email, sa.password),
    login(a.email, a.password),
    login(k.email, k.password),
    login(n.email, n.password),
    login(t.email, t.password),
    login(s.email, s.password),
  ]);
  await buildTopology();
  await buildReference();
  transport = createMemoryNetworkTransport();
  setNetworkJobTransport(transport);
});

afterEach(() => {
  clearValidatedHooks();
  transport.jobs.length = 0;
});

afterAll(async () => {
  setNetworkJobTransport(null);
  try {
    await cleanup();
  } finally {
    await pool.end();
  }
});

const post = (client: Client, path: string, body?: unknown) => client(path, { method: "POST", body: body ?? {} });

/** Foto uji: lampiran milik WO (tautan eksternal, atau berkas sungguhan bila `file`). */
async function addPhoto(woId: string, kind = "house", file = false): Promise<string> {
  let storageKey: string | null = null;
  if (file) {
    const stored = await storage.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { ext: "jpg", contentType: "image/jpeg" });
    storageKey = stored.key;
    madeFiles.push(stored.key);
  }
  const [row] = await db
    .insert(attachments)
    .values({
      ownerType: "work_order",
      ownerId: woId,
      kind,
      storageKey,
      externalUrl: file ? null : "https://contoh.test/foto-uji",
      mimeType: file ? "image/jpeg" : null,
      sizeBytes: file ? 7 : null,
    })
    .returning();
  return row!.id;
}

interface WoOpts {
  type: "psb" | "gangguan" | "dismantle" | "relocate" | "device_swap" | "build_rk" | "build_odp" | "open_area";
  payload?: Record<string, unknown>;
  submission?: Record<string, unknown> | null;
  status?: "submitted" | "in_progress";
  subscriptionId?: string | null;
  customerId?: string | null;
  areaId?: string | null;
  leadId?: string | null;
  technicians?: string[];
  submittedAt?: Date;
}

async function makeWo(o: WoOpts): Promise<string> {
  seq++;
  const [wo] = await db
    .insert(workOrders)
    .values({
      code: `WO-UJIVAL-${String(seq).padStart(4, "0")}-${Date.now() % 100000}`,
      type: o.type,
      status: o.status ?? "submitted",
      title: `WO uji validasi ${seq}`,
      payload: o.payload ?? {},
      submission: o.submission ?? null,
      subscriptionId: o.subscriptionId ?? null,
      customerId: o.customerId ?? null,
      areaId: o.areaId ?? null,
      leadId: o.leadId ?? null,
      submittedAt: o.submittedAt ?? new Date(),
    })
    .returning();
  madeWo.push(wo!.id);
  const techs = o.technicians ?? [techA];
  await db.insert(workOrderAssignees).values(techs.map((staffId, i) => ({ workOrderId: wo!.id, staffId, isLead: i === 0 })));
  return wo!.id;
}

let custSeq = 0;
/** Pelanggan fiktif + layanan. */
async function makeCustomer(opts: { status?: "pending_install" | "active"; port?: string | null; fasum?: boolean; withPhone?: boolean; closing?: string | null } = {}) {
  custSeq++;
  const [cu] = await db
    .insert(customers)
    .values({
      code: `TSTVL-${String(custSeq).padStart(2, "0")}`,
      name: `Pelanggan Contoh VL ${custSeq}`,
      phone: opts.withPhone === false ? null : `6281200000${String(400 + custSeq)}`,
      address: "Jl. Contoh No. 1",
      location: P,
      closingByStaffId: opts.closing ?? null,
    })
    .returning();
  madeCustomers.add(cu!.id);
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: cu!.id,
      packageId: pkgId,
      status: opts.status ?? "pending_install",
      isFasum: opts.fasum ?? false,
      odpPortId: opts.port === undefined ? portPool[custSeq - 1]! : opts.port,
      pppoeUsername: `uji-vl-${custSeq}`,
      nextDueDate: opts.status === "active" ? addDays(today, 10) : null,
      psbDate: opts.status === "active" ? addDays(today, -20) : null,
    })
    .returning();
  return { customerId: cu!.id, subscriptionId: sub!.id, code: cu!.code, name: cu!.name };
}

let snSeq = 0;
const nextSn = () => `ZTEG0000A${String(++snSeq).padStart(3, "0")}`;

/** Hasil kerja PSB lengkap. */
async function psbSubmission(woId: string, over: { sn?: string; onuIndex?: number; amount?: number; method?: "cash" | "transfer"; account?: string; materials?: { itemId: string; qty: number }[]; installDate?: string | null; file?: boolean } = {}) {
  return {
    stage1: { oltPonCode: "1.12.1", ontSn: over.sn ?? nextSn(), ontModelId: modelId, onuIndex: over.onuIndex ?? 10 + custSeq },
    stage2: { onuTxDbm: 2.5, onuRxDbm: -20.1 },
    final: {
      photoHouseIds: [await addPhoto(woId, "house", over.file)],
      photoModemIds: [await addPhoto(woId, "ont", over.file)],
      photoSpeedtestIds: [await addPhoto(woId, "other", over.file)],
      odpPortPowerDbm: -18.2,
      dropCableLengthM: 45,
      installDate: over.installDate ?? null,
      firstPayment: { amount: over.amount ?? pkgPrice, method: over.method ?? "cash", cashAccountId: over.account ?? (over.method === "transfer" ? bankId : cashId) },
    },
    materials: over.materials ?? [
      { itemId: itemKabel, qty: 45 },
      { itemId: itemKonektor, qty: 2 },
    ],
  };
}

/** WO PSB lengkap siap validasi. */
async function makePsb(opts: { fasum?: boolean; withLead?: boolean; over?: Parameters<typeof psbSubmission>[1]; technicians?: string[] } = {}) {
  let leadId: string | null = null;
  if (opts.withLead) {
    const [lead] = await db.insert(leads).values({ source: "admin", name: "Calon Contoh VL", status: "converted", closingByStaffId: salesStaff }).returning();
    madeLeads.push(lead!.id);
    leadId = lead!.id;
  }
  const c = await makeCustomer({ fasum: opts.fasum });
  const woId = await makeWo({
    type: "psb",
    payload: { subscriptionId: c.subscriptionId },
    subscriptionId: c.subscriptionId,
    customerId: c.customerId,
    areaId: areaMain,
    leadId,
    technicians: opts.technicians,
  });
  await db.update(workOrders).set({ submission: await psbSubmission(woId, opts.over) }).where(eq(workOrders.id, woId));
  return { woId, ...c };
}

const validate = (client: Client, id: string, body: unknown = {}) => post(client, `/api/work-orders/${id}/validate`, body);
const preview = (client: Client, id: string, body: unknown = {}) => post(client, `/api/work-orders/${id}/validation/preview`, body);

const woRow = async (id: string) => (await db.select().from(workOrders).where(eq(workOrders.id, id)))[0]!;
const subRow = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
const eventsOf = async (id: string) => db.select().from(workOrderEvents).where(eq(workOrderEvents.workOrderId, id)).orderBy(workOrderEvents.id);
const balanceOf = async (itemId: string) => (await stockBalances(db, [itemId])).get(itemId) ?? 0;

// ---------------------------------------------------------------------------

describe("validasi WO: hak akses & syarat", () => {
  it("owner, super admin dan (bawaan #73) admin; admin dicabut lewat pengaturan; role lain tidak pernah", async () => {
    const id = await makeWo({ type: "open_area", submission: { summary: "Survei contoh" } });
    for (const [who, client] of [
      ["kasir", kasir],
      ["noc", noc],
      ["teknisi", teknisi],
      ["sales", sales],
    ] as const) {
      expect((await validate(client, id)).status, who).toBe(403);
      expect((await preview(client, id)).status, who).toBe(403);
    }
    expect((await app.request(`/api/work-orders/${id}/validate`, { method: "POST" })).status).toBe(401);
    expect((await woRow(id)).status).toBe("submitted");

    // Detail: tombol validasi hanya untuk yang berhak
    expect((await j(superAdmin(`/api/work-orders/${id}`))).actions.validate).toBe(true);
    expect((await j(owner(`/api/work-orders/${id}`))).actions.validate).toBe(true);
    // Bawaan #73: admin juga boleh memvalidasi
    expect((await j(admin(`/api/work-orders/${id}`))).actions.validate).toBe(true);

    // Pemilik mencabut hak admin di pengaturan
    const put = await owner("/api/settings/work_orders", {
      method: "PUT",
      body: { technicianGroupKey: "technician_group", dispatchOnAssign: true, validatorRoles: ["super_admin"] },
    });
    expect(put.status, await put.clone().text()).toBe(200);
    expect((await j(admin(`/api/work-orders/${id}`))).actions.validate).toBe(false);
    expect((await validate(admin, id)).status).toBe(403);
    expect((await preview(admin, id)).status).toBe(403);
    // Dikembalikan: admin boleh lagi
    await owner("/api/settings/work_orders", { method: "PUT", body: { technicianGroupKey: "technician_group", dispatchOnAssign: true, validatorRoles: ["super_admin", "admin"] } });
    expect((await j(admin(`/api/work-orders/${id}`))).actions.validate).toBe(true);
    expect((await preview(admin, id)).status).toBe(200);
    expect((await validate(kasir, id)).status).toBe(403);
    const ok = await validate(admin, id);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await woRow(id)).status).toBe("closed");

    // Role di pengaturan harus super_admin/admin
    const bad = await owner("/api/settings/work_orders", {
      method: "PUT",
      body: { technicianGroupKey: "technician_group", dispatchOnAssign: true, validatorRoles: ["kasir"] },
    });
    expect(bad.status).toBe(400);
    // Kembalikan ke bawaan agar tes lain tidak terpengaruh
    await owner("/api/settings/work_orders", { method: "PUT", body: { technicianGroupKey: "technician_group", dispatchOnAssign: true, validatorRoles: ["super_admin", "admin"] } });
  });

  it("WO tidak ada = 404; status bukan 'submitted' = 409; alasan tanpa potong stok wajib diisi", async () => {
    expect((await validate(superAdmin, UNKNOWN_ID)).status).toBe(404);
    expect((await preview(superAdmin, UNKNOWN_ID)).status).toBe(404);
    const wip = await makeWo({ type: "open_area", status: "in_progress", submission: { summary: "Belum dikirim" } });
    const res = await validate(superAdmin, wip);
    expect(res.status).toBe(409);
    expect((await woRow(wip)).status).toBe("in_progress");
    const pv = await j(preview(superAdmin, wip));
    expect(pv.ready).toBe(false);
    expect(pv.blockers.join(" ")).toContain("in_progress");

    const id = await makeWo({ type: "open_area", submission: { summary: "Survei" } });
    expect((await validate(superAdmin, id, { skipStock: { reason: "   " } })).status).toBe(400);
    expect((await validate(superAdmin, id, { installDate: "bukan-tanggal" })).status).toBe(400);
  });

  it("checklist tidak lengkap menahan validasi (400) dan WO tetap menunggu validasi", async () => {
    const c = await makeCustomer();
    const id = await makeWo({ type: "psb", payload: { subscriptionId: c.subscriptionId }, subscriptionId: c.subscriptionId, customerId: c.customerId, submission: { stage1: { ontSn: "ZTEG0000A999" } } });
    const res = await validate(superAdmin, id);
    expect(res.status).toBe(400);
    expect((await j(res)).error).toContain("Data belum lengkap");
    const pv = await j(preview(superAdmin, id));
    expect(pv.ready).toBe(false);
    expect(pv.effects).toBeNull();
    expect(pv.blockers.length).toBeGreaterThan(3);
    expect(pv.checklist.some((x: { done: boolean }) => !x.done)).toBe(true);
    expect((await woRow(id)).status).toBe("submitted");
    expect((await subRow(c.subscriptionId)).status).toBe("pending_install");
  });
});

describe("validasi PSB", () => {
  it("aktivasi penuh: layanan aktif, pembayaran + kas, ONT, stok, redaman, fee, foto, router & pesan setelah commit", async () => {
    const c0 = custSeq;
    const psb = await makePsb({ withLead: true, over: { file: true }, technicians: [techA, techB] });
    const kabelBefore = await balanceOf(itemKabel);

    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.ready, JSON.stringify(pv.blockers)).toBe(true);
    expect(pv.effects.activation).toMatchObject({ psbDate: today, nextDueDate: addDays(today, cycleDays), isFasum: false });
    expect(pv.effects.payment).toMatchObject({ amount: pkgPrice, overridden: false, accountName: "Kas Tunai" });
    expect(pv.effects.stock.lines).toHaveLength(2);
    expect(pv.effects.fees.map((f: { type: string }) => f.type).sort()).toEqual(["ae_fee", "psb_fee", "psb_fee"]);
    expect(pv.effects.network).toMatchObject({ action: "sync_secret", mode: "dry_run" });
    // Pratinjau tidak mengubah apa pun
    expect((await subRow(psb.subscriptionId)).status).toBe("pending_install");
    expect(await balanceOf(itemKabel)).toBe(kabelBefore);
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
    expect((await db.select().from(onuDevices).where(like(onuDevices.gponSn, "ZTEG0000A%"))).length).toBe(0);
    expect(transport.jobs).toHaveLength(0);

    const res = await validate(superAdmin, psb.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("closed");
    expect(body.validation.effects.activation.psbDate).toBe(today);

    // WO: validated lalu closed otomatis, keduanya di timeline
    const wo = await woRow(psb.woId);
    expect(wo.status).toBe("closed");
    expect(wo.validatedBy).not.toBeNull();
    expect(wo.validatedAt).not.toBeNull();
    expect(wo.closedAt).not.toBeNull();
    const ev = await eventsOf(psb.woId);
    expect(ev.map((e) => `${e.fromStatus}>${e.toStatus}`)).toEqual(["submitted>validated", "validated>closed"]);
    expect(ev[0]!.note).toContain("Divalidasi oleh Uji Validasi Super Admin");

    // Layanan aktif + jatuh tempo + PON/ONU
    const sub = await subRow(psb.subscriptionId);
    expect(sub).toMatchObject({ status: "active", psbDate: today, nextDueDate: addDays(today, cycleDays), onuIndex: 10 + c0 + 1 });
    expect(sub.activatedAt).not.toBeNull();
    expect(sub.ponPortId).not.toBeNull();

    // Pembayaran pertama + kas
    const pays = await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId));
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ amount: pkgPrice, source: "psb", method: "cash", cashAccountId: cashId, periodStart: today, periodEnd: addDays(today, cycleDays) });
    expect(pays[0]!.idempotencyKey).toBe(`wo-validate:${psb.woId}:first-payment`);
    const cash = await db.select().from(cashTransactions).where(and(eq(cashTransactions.refType, "payment"), eq(cashTransactions.refId, pays[0]!.id)));
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({ direction: "in", amount: pkgPrice, accountId: cashId });

    // ONT terdaftar (SN belum ada di stok) lalu terpasang ke layanan
    const [device] = await db.select().from(onuDevices).where(eq(onuDevices.id, sub.onuDeviceId!));
    expect(device).toMatchObject({ status: "installed", modelId });
    expect(device!.gponSn).toMatch(/^ZTEG0000A/);

    // Stok keluar atas nama teknisi pertama
    const moves = await db.select().from(stockMovements).where(and(eq(stockMovements.refType, "work_order"), eq(stockMovements.refId, psb.woId)));
    expect(moves.map((m) => [m.type, m.qty]).sort()).toEqual([["out", 2], ["out", 45]]);
    expect(moves.every((m) => m.staffId === techA && m.customerId === psb.customerId)).toBe(true);
    expect(await balanceOf(itemKabel)).toBe(kabelBefore - 45);

    // Redaman: ONU TX/RX + port ODP (baseline port juga diperbarui)
    const readings = await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, psb.woId));
    expect(readings.map((r) => `${r.nodeType}:${r.kind}:${r.valueDbm}:${r.source}`).sort()).toEqual(
      ["odp:output:-18.2:install", "subscription:onu_rx:-20.1:install", "subscription:onu_tx:2.5:install"].sort(),
    );
    const [port] = await db.select().from(odpPorts).where(eq(odpPorts.id, sub.odpPortId!));
    expect(port!.outputPowerDbm).toBeCloseTo(-18.2, 1);

    // Fee: total fee PSB dibagi dua teknisi (ketua dulu) + fee AE untuk closing lead
    const fees = await db.select().from(commissions).where(eq(commissions.workOrderId, psb.woId));
    const psbFees = fees.filter((f) => f.type === "psb_fee");
    expect(psbFees.map((f) => f.staffId).sort()).toEqual([techA, techB].sort());
    expect(psbFees.reduce((s, f) => s + f.amount, 0)).toBe(50_000);
    expect(fees.find((f) => f.type === "ae_fee")).toMatchObject({ staffId: salesStaff, amount: 20_000 });

    // Foto ditautkan ke pelanggan/layanan sebagai salinan berkas (menghapus satu tidak merusak yang lain)
    const custAtt = await db.select().from(attachments).where(and(eq(attachments.ownerType, "customer"), eq(attachments.ownerId, psb.customerId)));
    expect(custAtt.map((a) => a.kind).sort()).toEqual(["house", "ont"]);
    const subAtt = await db.select().from(attachments).where(and(eq(attachments.ownerType, "subscription"), eq(attachments.ownerId, psb.subscriptionId)));
    expect(subAtt.map((a) => a.kind)).toEqual(["speedtest"]);
    const woAtt = await db.select().from(attachments).where(and(eq(attachments.ownerType, "work_order"), eq(attachments.ownerId, psb.woId)));
    const woKeys = new Set(woAtt.map((a) => a.storageKey));
    for (const a of [...custAtt, ...subAtt]) {
      expect(a.storageKey).toBeTruthy();
      expect(woKeys.has(a.storageKey)).toBe(false);
      expect(await storage.stream(a.storageKey!)).not.toBeNull();
    }

    // Setelah commit: satu aksi router, satu pesan AKTIVASI (manual -> wa.me/teks)
    expect(transport.jobs).toHaveLength(1);
    expect(transport.jobs[0]).toMatchObject({ action: "sync_secret", subscriptionId: psb.subscriptionId, reason: "manual" });
    expect(body.validation.afterCommit.network).toEqual([expect.objectContaining({ action: "sync_secret", mode: "dry_run", queued: true })]);
    const msg = body.validation.afterCommit.activationMessage;
    expect(msg).toMatchObject({ ok: true, mode: "manual" });
    expect(msg.text).toContain(psb.code);
    expect(msg.waMeLink).toContain("https://wa.me/");
    const outbox = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "work_order"), eq(messageOutbox.refId, psb.woId)));
    expect(outbox.filter((m) => m.templateKey === "AKTIVASI")).toHaveLength(1);

    // Audit
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "work_order"), eq(auditLogs.entityId, psb.woId)));
    expect(audits.map((a) => a.action)).toContain("work_order.validate");

    // Validasi ganda ditolak; tidak ada efek ganda
    const again = await validate(superAdmin, psb.woId);
    expect(again.status).toBe(409);
    expect((await j(again)).error).toContain("sudah divalidasi");
    expect(transport.jobs).toHaveLength(1);
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(1);
    expect((await db.select().from(commissions).where(eq(commissions.workOrderId, psb.woId))).length).toBe(fees.length);
  });

  it("tanggal pemasangan lampau: layanan aktif sejak tanggal itu, jatuh tempo = tanggal pasang + siklus, bayar dicatat di tanggal itu", async () => {
    const installDate = addDays(today, -4);
    const psb = await makePsb({ over: { installDate } });
    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.effects.activation).toMatchObject({ psbDate: installDate, nextDueDate: addDays(installDate, cycleDays) });
    expect((await j(preview(superAdmin, psb.woId, { installDate: today }))).effects.activation.psbDate).toBe(today);
    // Di masa depan ditolak
    const future = await preview(superAdmin, psb.woId, { installDate: addDays(today, 1) });
    expect((await j(future)).blockers.join(" ")).toContain("masa depan");

    const res = await validate(superAdmin, psb.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(psb.subscriptionId)).toMatchObject({ status: "active", psbDate: installDate, nextDueDate: addDays(installDate, cycleDays) });
    const [pay] = await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId));
    expect(pay).toMatchObject({ periodStart: installDate, periodEnd: addDays(installDate, cycleDays) });
  });

  it("tanggal pemasangan kosong: memakai tanggal hasil kerja diterima (WIB), bukan tanggal validasi (#74)", async () => {
    // Tanpa material supaya stok bersama tes lain tidak terpakai
    const psb = await makePsb({ over: { materials: [] } });
    const received = addDays(today, -5);
    await db.update(workOrders).set({ submittedAt: new Date(`${received}T10:00:00+07:00`) }).where(eq(workOrders.id, psb.woId));
    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.effects.installDate).toBe(received);
    expect(pv.effects.activation).toMatchObject({ psbDate: received, nextDueDate: addDays(received, cycleDays) });
    // Pilihan validator tetap menimpa
    expect((await j(preview(superAdmin, psb.woId, { installDate: addDays(today, -1) }))).effects.activation.psbDate).toBe(addDays(today, -1));
    const res = await validate(superAdmin, psb.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(psb.subscriptionId)).toMatchObject({ status: "active", psbDate: received, nextDueDate: addDays(received, cycleDays) });
    const [pay] = await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId));
    expect(pay).toMatchObject({ periodStart: received, periodEnd: addDays(received, cycleDays) });
  });

  it("tanggal pemasangan kosong dan WO tanpa waktu kirim: jatuh ke tanggal validasi (#74)", async () => {
    const psb = await makePsb({ over: { materials: [] } });
    await db.update(workOrders).set({ submittedAt: null }).where(eq(workOrders.id, psb.woId));
    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.effects.installDate).toBe(today);
    // Divalidasi supaya WO tanpa waktu kirim tidak tertinggal di antrean tes lain
    expect((await validate(superAdmin, psb.woId)).status).toBe(200);
    expect(await subRow(psb.subscriptionId)).toMatchObject({ status: "active", psbDate: today });
  });

  it("pilihan validator menimpa tanggal dari teknisi; transfer ke rekening & nominal beda dari harga paket = nominal manual", async () => {
    const psb = await makePsb({ over: { method: "transfer", amount: pkgPrice - 20_000, installDate: addDays(today, -10) } });
    const override = addDays(today, -1);
    const res = await validate(superAdmin, psb.woId, { installDate: override });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(psb.subscriptionId)).toMatchObject({ psbDate: override, nextDueDate: addDays(override, cycleDays) });
    const [pay] = await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId));
    expect(pay).toMatchObject({ amount: pkgPrice - 20_000, normalAmount: pkgPrice, method: "transfer", cashAccountId: bankId });
    expect(pay!.amountOverrideReason).toContain("berbeda dari harga paket");
  });

  it("layanan fasum: aktif tanpa pembayaran dan tanpa jatuh tempo", async () => {
    const psb = await makePsb({ fasum: true });
    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.effects.payment).toBeNull();
    expect(pv.effects.paymentNote).toContain("fasum");
    const res = await validate(superAdmin, psb.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    const sub = await subRow(psb.subscriptionId);
    expect(sub).toMatchObject({ status: "active", isFasum: true, nextDueDate: null, psbDate: today });
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
    expect(transport.jobs).toHaveLength(1);
  });

  it("nominal pembayaran 0: aktif tanpa pembayaran, jatuh tempo = tanggal pasang + siklus", async () => {
    const psb = await makePsb({ over: { amount: 0 } });
    const res = await validate(superAdmin, psb.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(psb.subscriptionId)).toMatchObject({ status: "active", nextDueDate: addDays(today, cycleDays) });
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
  });

  it("ONT yang sudah terdaftar di stok dipasang tanpa didaftarkan ulang", async () => {
    const sn = nextSn();
    const [stockOnu] = await db.insert(onuDevices).values({ assetCode: `UJIVAL-${sn}`, modelId, gponSn: sn, status: "stock" }).returning();
    const psb = await makePsb({ over: { sn } });
    expect((await validate(superAdmin, psb.woId)).status).toBe(200);
    expect((await subRow(psb.subscriptionId)).onuDeviceId).toBe(stockOnu!.id);
    expect((await db.select().from(onuDevices).where(eq(onuDevices.gponSn, sn))).map((d) => d.status)).toEqual(["installed"]);
  });

  it("bentrok nomor ONU / PON tidak cocok: ditolak, semuanya batal, kegagalan tercatat di timeline", async () => {
    const takenIndex = 77;
    const other = await makeCustomer({ status: "active" });
    const [pon] = await db.select().from(ponPorts).where(and(eq(ponPorts.oltId, oltId), eq(ponPorts.code, "1.12.1")));
    await db.update(subscriptions).set({ ponPortId: pon!.id, onuIndex: takenIndex }).where(eq(subscriptions.id, other.subscriptionId));

    const psb = await makePsb({ over: { onuIndex: takenIndex } });
    const res = await validate(superAdmin, psb.woId);
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("sudah dipakai");
    expect((await woRow(psb.woId)).status).toBe("submitted");
    expect((await subRow(psb.subscriptionId)).status).toBe("pending_install");
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
    const ev = await eventsOf(psb.woId);
    expect(ev.at(-1)).toMatchObject({ fromStatus: "submitted", toStatus: "submitted" });
    expect(ev.at(-1)!.note).toContain("Validasi gagal");
    expect(transport.jobs).toHaveLength(0);

    // Kode PON yang dikirim teknisi harus sama dengan PON area
    const wrongPon = await makePsb();
    const sub = (await woRow(wrongPon.woId)).submission as { stage1: Record<string, unknown> };
    await db.update(workOrders).set({ submission: { ...sub, stage1: { ...sub.stage1, oltPonCode: "1.12.2" } } }).where(eq(workOrders.id, wrongPon.woId));
    const bad = await validate(superAdmin, wrongPon.woId);
    expect(bad.status).toBe(409);
    expect((await j(bad)).error).toContain("tidak sama dengan PON area");
  });

  it("stok kurang tanpa pengecualian: ditolak dan SEMUA efek (pembayaran, ONT, aktivasi, fee) dibatalkan; stok tidak minus", async () => {
    const psb = await makePsb({ withLead: true, over: { materials: [{ itemId: itemKabel, qty: 10 }, { itemId: itemLangka, qty: 3 }] } });
    const langkaBefore = await balanceOf(itemLangka);
    const kabelBefore = await balanceOf(itemKabel);

    const pv = await j(preview(superAdmin, psb.woId));
    expect(pv.ready).toBe(false);
    expect(pv.blockers.join(" ")).toContain("Stok tidak cukup");
    expect(pv.blockers.join(" ")).toContain("Barang Langka Uji Validasi kurang 2");
    expect(pv.effects.stock.shortages).toEqual([expect.objectContaining({ name: "Barang Langka Uji Validasi", shortage: 2 })]);
    // Efek lain tetap ditampilkan di pratinjau
    expect(pv.effects.activation).toBeTruthy();

    const res = await validate(superAdmin, psb.woId);
    expect(res.status).toBe(409);
    expect((await j(res)).error).toContain("Stok tidak cukup");
    expect((await woRow(psb.woId)).status).toBe("submitted");
    const sub = await subRow(psb.subscriptionId);
    expect(sub).toMatchObject({ status: "pending_install", nextDueDate: null, onuDeviceId: null, onuIndex: null });
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
    expect((await db.select().from(commissions).where(eq(commissions.workOrderId, psb.woId))).length).toBe(0);
    expect((await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, psb.woId))).length).toBe(0);
    expect((await db.select().from(attachments).where(and(eq(attachments.ownerType, "customer"), eq(attachments.ownerId, psb.customerId)))).length).toBe(0);
    expect(await balanceOf(itemLangka)).toBe(langkaBefore);
    expect(await balanceOf(itemKabel)).toBe(kabelBefore);
    expect(transport.jobs).toHaveLength(0);
    expect((await eventsOf(psb.woId)).at(-1)!.note).toContain("Validasi gagal: Stok tidak cukup");

    // Coba lagi dengan "Validasi tanpa potong stok": berhasil, stok tidak disentuh, baris tercatat di event, tanpa pembayaran ganda
    const retry = await validate(superAdmin, psb.woId, { skipStock: { reason: "Stok awal belum dimigrasi" } });
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect(await balanceOf(itemLangka)).toBe(langkaBefore);
    expect(await balanceOf(itemKabel)).toBe(kabelBefore);
    expect((await db.select().from(stockMovements).where(and(eq(stockMovements.refType, "work_order"), eq(stockMovements.refId, psb.woId)))).length).toBe(0);
    const notes = (await eventsOf(psb.woId)).map((e) => e.note ?? "");
    const skipped = notes.find((n) => n.startsWith("Validasi tanpa potong stok"));
    expect(skipped).toContain("Stok awal belum dimigrasi");
    expect(skipped).toContain("Kabel Drop Uji Validasi 10 m");
    expect(skipped).toContain("Barang Langka Uji Validasi 3 pcs");
    expect(await subRow(psb.subscriptionId)).toMatchObject({ status: "active" });
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(1);
    expect((await db.select().from(commissions).where(eq(commissions.workOrderId, psb.woId))).length).toBe(2);
    expect(transport.jobs).toHaveLength(1);
  });

  it("dua permintaan validasi bersamaan: hanya satu berhasil (WO terkunci), tanpa pembayaran/fee ganda", async () => {
    const psb = await makePsb({ withLead: true });
    const [a, b] = await Promise.all([validate(superAdmin, psb.woId), validate(owner, psb.woId)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(1);
    expect((await db.select().from(commissions).where(and(eq(commissions.workOrderId, psb.woId), eq(commissions.type, "ae_fee")))).length).toBe(1);
    expect(transport.jobs).toHaveLength(1);
  });

  it("password PPPoE bersama (#40a): belum diisi menahan aktivasi dan membatalkan semua efek; terisi menjadi password layanan", async () => {
    const psb = await makePsb({ over: { file: true, materials: [] } });
    const kabelBefore = await balanceOf(itemKabel);
    const secretBox = sharedBox;
    // Password bersama dikosongkan sementara
    const [saved] = await db.select().from(settings).where(eq(settings.key, PPPOE_SHARED_KEY));
    await db.delete(settings).where(eq(settings.key, PPPOE_SHARED_KEY));
    try {
      const blocked = await validate(superAdmin, psb.woId);
      expect(blocked.status).toBe(409);
      expect((await blocked.json() as { error: string }).error).toContain("Pengaturan > Password PPPoE");
      expect((await subRow(psb.subscriptionId)).status).toBe("pending_install");
      expect((await db.select().from(payments).where(eq(payments.subscriptionId, psb.subscriptionId))).length).toBe(0);
      expect(await balanceOf(itemKabel)).toBe(kabelBefore);
      expect((await woRow(psb.woId)).status).toBe("submitted");
    } finally {
      await setSetting(PPPOE_SHARED_KEY, saved!.value);
    }
    // Layanan lama dengan password acak (mode unik dulu) diselaraskan ke password bersama saat aktivasi
    await db.update(subscriptions).set({ pppoePasswordEnc: secretBox.encrypt("AcakLama2345") }).where(eq(subscriptions.id, psb.subscriptionId));
    const ok = await validate(superAdmin, psb.woId);
    expect(ok.status, await ok.clone().text()).toBe(200);
    const sub = await subRow(psb.subscriptionId);
    expect(sub.status).toBe("active");
    expect(secretBox.decrypt(sub.pppoePasswordEnc!)).toBe(SHARED_PASSWORD);
    // Audit tidak memuat nilai password
    const audits = await db.select().from(auditLogs).where(eq(auditLogs.entityId, psb.subscriptionId));
    expect(JSON.stringify(audits)).not.toContain(SHARED_PASSWORD);
  });
});

describe("validasi bangun RK & ODP", () => {
  const nodeSubmission = async (woId: string, over: Record<string, unknown> = {}) => ({
    installLocation: P2,
    cableType: "2 Core Jeltube",
    cableLengthM: 120,
    photoInsideIds: [await addPhoto(woId, "install_inside", true)],
    photoFarIds: [await addPhoto(woId, "install_far", true)],
    inputPowerDbm: -3.2,
    outputPowerDbm: [-12, -12.1, -12.2, -12.3, -12.4, -12.5, -12.6, -12.7],
    personInChargeStaffId: techA,
    notes: "Catatan contoh",
    materials: [{ itemId: itemKabel, qty: 120 }],
    ...over,
  });

  it("RK: baris RK + 8 port + redaman + foto + stok, maksimal 2 RK per area", async () => {
    const id = await makeWo({ type: "build_rk", areaId: areaBuild, payload: { areaId: areaBuild, rkNo: 1, placement: "Tiang listrik contoh", cableType: "Rencana", distanceM: 150, plannedLocation: P } });
    await db.update(workOrders).set({ submission: await nodeSubmission(id) }).where(eq(workOrders.id, id));
    const kabelBefore = await balanceOf(itemKabel);
    const pv = await j(preview(superAdmin, id));
    expect(pv.ready, JSON.stringify(pv.blockers)).toBe(true);
    expect(pv.effects.topology[0]).toContain("RK TSTVM 1.12.2.1");

    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    const [rk] = await db.select().from(rks).where(and(eq(rks.areaId, areaBuild), eq(rks.rkNo, 1)));
    expect(rk).toMatchObject({ code: "TSTVM 1.12.2.1", status: "active", placement: "Tiang listrik contoh", cableType: "2 Core Jeltube", cableUsedM: 120, distanceM: 150, picStaffId: techA, builtAt: today });
    expect(rk!.location).toEqual(P2);
    expect(rk!.inputPowerDbm).toBeCloseTo(-3.2, 1);
    const ports = await db.select().from(rkPorts).where(eq(rkPorts.rkId, rk!.id)).orderBy(rkPorts.portNo);
    expect(ports).toHaveLength(RK_PORT_COUNT);
    expect(ports.map((p) => p.outputPowerDbm!.toFixed(1))).toEqual(["-12.0", "-12.1", "-12.2", "-12.3", "-12.4", "-12.5", "-12.6", "-12.7"]);
    const readings = await db.select().from(powerReadings).where(and(eq(powerReadings.workOrderId, id), eq(powerReadings.nodeType, "rk")));
    expect(readings).toHaveLength(9);
    expect(readings.filter((r) => r.kind === "input" && r.portNo === 0)).toHaveLength(1);
    const photos = await db.select().from(attachments).where(and(eq(attachments.ownerType, "rk"), eq(attachments.ownerId, rk!.id)));
    expect(photos.map((p) => p.kind).sort()).toEqual(["install_far", "install_inside"]);
    expect((await woRow(id)).rkId).toBe(rk!.id);
    expect((await woRow(id)).status).toBe("closed");
    expect(await balanceOf(itemKabel)).toBe(kabelBefore - 120);
    expect(transport.jobs).toHaveLength(0);

    // RK yang sama tidak bisa dibuat dua kali (rollback + kegagalan tercatat)
    const dup = await makeWo({ type: "build_rk", areaId: areaBuild, payload: { areaId: areaBuild, rkNo: 1 } });
    await db.update(workOrders).set({ submission: await nodeSubmission(dup) }).where(eq(workOrders.id, dup));
    const res2 = await validate(superAdmin, dup);
    expect(res2.status).toBe(409);
    expect((await j(res2)).error).toContain("RK 1 sudah ada");
    expect((await woRow(dup)).status).toBe("submitted");
    expect(await balanceOf(itemKabel)).toBe(kabelBefore - 120);
    expect((await eventsOf(dup)).at(-1)!.note).toContain("Validasi gagal");

    // Area sudah punya 2 RK
    const full = await makeWo({ type: "build_rk", areaId: areaFull, payload: { areaId: areaFull, rkNo: 3 } });
    await db.update(workOrders).set({ submission: await nodeSubmission(full) }).where(eq(workOrders.id, full));
    const res3 = await validate(superAdmin, full);
    expect(res3.status).toBe(409);
    expect((await j(res3)).error).toContain("2 RK");
    expect((await db.select().from(rks).where(eq(rks.areaId, areaFull))).length).toBe(2);
  });

  it("ODP: ODP di port RK + 8 port + redaman + foto; ODP terusan menyimpan induknya; port RK terpakai ditolak", async () => {
    const id = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 3, placement: "Dinding contoh" } });
    await db.update(workOrders).set({ submission: await nodeSubmission(id, { materials: [] }) }).where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    const code = buildOdpCode(rkMain.code, 3);
    const [odp] = await db.select().from(odps).where(eq(odps.code, code));
    expect(odp).toMatchObject({ status: "active", placement: "Dinding contoh", cableUsedM: 120, parentOdpId: null, rkPortId: rkMain.port(3) });
    const ports = await db.select().from(odpPorts).where(eq(odpPorts.odpId, odp!.id));
    expect(ports).toHaveLength(ODP_PORT_COUNT);
    expect((await db.select().from(powerReadings).where(and(eq(powerReadings.workOrderId, id), eq(powerReadings.nodeType, "odp")))).length).toBe(9);
    expect((await db.select().from(attachments).where(and(eq(attachments.ownerType, "odp"), eq(attachments.ownerId, odp!.id)))).length).toBe(2);
    expect((await woRow(id)).odpId).toBe(odp!.id);

    // ODP terusan di port RK 4 dengan induk odpA
    const term = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 4, parentOdpId: odpA.id } });
    await db.update(workOrders).set({ submission: await nodeSubmission(term, { materials: [], parentOdpPortNo: 7 }) }).where(eq(workOrders.id, term));
    expect((await validate(superAdmin, term)).status).toBe(200);
    const [child] = await db.select().from(odps).where(eq(odps.code, buildOdpCode(rkMain.code, 4)));
    expect(child!.parentOdpId).toBe(odpA.id);
    expect(child!.cableNote).toContain(odpA.code);
    expect(child!.cableNote).toContain("port 7");

    // Bebaskan sementara port RK 8 (dipakai ODP cadangan) untuk uji penolakan ODP terusan
    const spare = buildOdpCode(rkMain.code, 8);
    await db.update(odps).set({ rkPortId: null }).where(eq(odps.code, spare));

    // Port induk 7 sudah mencatu ODP terusan tadi: ODP terusan lain di port yang sama ditolak
    const dupPort = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 8, parentOdpId: odpA.id } });
    await db.update(workOrders).set({ submission: await nodeSubmission(dupPort, { materials: [], parentOdpPortNo: 7 }) }).where(eq(workOrders.id, dupPort));
    const resDup = await validate(superAdmin, dupPort);
    expect(resDup.status).toBe(409);
    expect((await j(resDup)).error).toContain("sudah mencatu ODP");

    // Port induk dipakai pelanggan aktif
    const occupant = await makeCustomer({ status: "active", port: odpA.port(4) });
    const usedPort = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 8, parentOdpId: odpA.id } });
    await db.update(workOrders).set({ submission: await nodeSubmission(usedPort, { materials: [], parentOdpPortNo: 4 }) }).where(eq(workOrders.id, usedPort));
    const resUsed = await validate(superAdmin, usedPort);
    expect(resUsed.status).toBe(409);
    expect((await j(resUsed)).error).toContain("sudah dipakai pelanggan");
    await db.update(subscriptions).set({ status: "terminated" }).where(eq(subscriptions.id, occupant.subscriptionId));

    // ODP induk nonaktif
    await db.update(odps).set({ status: "inactive" }).where(eq(odps.id, odpB.id));
    const inactive = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 8, parentOdpId: odpB.id } });
    await db.update(workOrders).set({ submission: await nodeSubmission(inactive, { materials: [] }) }).where(eq(workOrders.id, inactive));
    const resInactive = await validate(superAdmin, inactive);
    expect(resInactive.status).toBe(409);
    expect((await j(resInactive)).error).toContain("tidak aktif");
    await db.update(odps).set({ status: "active" }).where(eq(odps.id, odpB.id));

    // ODP induk di RK lain
    const [otherRk] = await db.select({ id: rks.id }).from(rks).where(eq(rks.areaId, areaFull)).limit(1);
    const [otherPort] = await db.select({ id: rkPorts.id }).from(rkPorts).where(eq(rkPorts.rkId, otherRk!.id)).limit(1);
    const [foreign] = await db.insert(odps).values({ rkPortId: otherPort!.id, code: "TSTVN-ODP-LAIN", status: "active" }).returning();
    const cross = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 8, parentOdpId: foreign!.id } });
    await db.update(workOrders).set({ submission: await nodeSubmission(cross, { materials: [] }) }).where(eq(workOrders.id, cross));
    const resCross = await validate(superAdmin, cross);
    expect(resCross.status).toBe(409);
    expect((await j(resCross)).error).toContain("RK lain");
    await db.delete(odps).where(eq(odps.id, foreign!.id));
    await db.update(odps).set({ rkPortId: rkMain.port(8) }).where(eq(odps.code, spare));

    // Port RK 1 sudah mencatu odpA
    const taken = await makeWo({ type: "build_odp", areaId: areaMain, payload: { rkId: rkMain.id, rkPort: 1 } });
    await db.update(workOrders).set({ submission: await nodeSubmission(taken, { materials: [] }) }).where(eq(workOrders.id, taken));
    const res3 = await validate(superAdmin, taken);
    expect(res3.status).toBe(409);
    expect((await j(res3)).error).toContain("sudah mencatu ODP");
    expect((await woRow(taken)).status).toBe("submitted");
  });
});

describe("validasi gangguan, cabut, pindah alamat & ganti perangkat", () => {
  async function activeWithOnu(port: number, sn: string) {
    const c = await makeCustomer({ status: "active", port: odpA.port(port) });
    const [dev] = await db.insert(onuDevices).values({ assetCode: `UJIVAL-${sn}`, modelId, gponSn: sn, status: "installed" }).returning();
    await db.update(subscriptions).set({ onuDeviceId: dev!.id }).where(eq(subscriptions.id, c.subscriptionId));
    return { ...c, deviceId: dev!.id };
  }

  it("gangguan: redaman setelah perbaikan + stok, layanan tidak berubah, tanpa aksi router", async () => {
    const c = await makeCustomer({ status: "active", port: odpA.port(7) });
    const id = await makeWo({
      type: "gangguan",
      payload: { subscriptionId: c.subscriptionId, complaint: "Internet putus" },
      subscriptionId: c.subscriptionId,
      customerId: c.customerId,
      submission: { causeCategory: "drop_cable", actionTaken: "Ganti kabel drop", photoIds: [], powerAfterDbm: -19.5, materials: [{ itemId: itemKonektor, qty: 2 }] },
    });
    await db.update(workOrders).set({ submission: { causeCategory: "drop_cable", actionTaken: "Ganti kabel drop", photoIds: [await addPhoto(id, "after")], powerAfterDbm: -19.5, materials: [{ itemId: itemKonektor, qty: 2 }] } }).where(eq(workOrders.id, id));
    const before = await balanceOf(itemKonektor);
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await woRow(id)).status).toBe("closed");
    expect(await balanceOf(itemKonektor)).toBe(before - 2);
    const [reading] = await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, id));
    expect(reading).toMatchObject({ nodeType: "subscription", nodeId: c.subscriptionId, kind: "onu_rx", source: "technician" });
    expect((await subRow(c.subscriptionId)).status).toBe("active");
    expect(transport.jobs).toHaveLength(0);
  });

  it("cabut layanan: layanan berhenti, port bebas, ONT ditarik, material kembali, secret dinonaktifkan setelah commit", async () => {
    const sn = nextSn();
    const c = await activeWithOnu(5, sn);
    // Teknisi pernah membawa 5 konektor (stok keluar atas namanya) sehingga 3 bisa dikembalikan
    await db.insert(stockMovements).values({ itemId: itemKonektor, type: "out", qty: 5, refType: "manual", staffId: techA, notes: "Bawaan teknisi uji" });
    const before = await balanceOf(itemKonektor);
    const id = await makeWo({
      type: "dismantle",
      payload: { subscriptionId: c.subscriptionId, reason: "Pindah kota" },
      subscriptionId: c.subscriptionId,
      customerId: c.customerId,
    });
    await db.update(workOrders).set({ submission: { ontReturned: true, ontSn: sn, photoIds: [await addPhoto(id, "after")], materials: [{ itemId: itemKonektor, qty: 3 }] } }).where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(c.subscriptionId)).toMatchObject({ status: "terminated", terminationReason: "Pindah kota", onuDeviceId: null });
    expect((await db.select().from(onuDevices).where(eq(onuDevices.id, c.deviceId)))[0]!.status).toBe("returned");
    expect(await balanceOf(itemKonektor)).toBe(before + 3);
    expect((await db.select().from(stockMovements).where(and(eq(stockMovements.refId, id), eq(stockMovements.type, "return")))).length).toBe(1);
    expect(transport.jobs).toEqual([expect.objectContaining({ action: "disable_secret", subscriptionId: c.subscriptionId })]);
    // Port ODP bebas lagi: layanan baru boleh memakainya
    const [reuse] = await db.insert(subscriptions).values({ customerId: c.customerId, packageId: pkgId, odpPortId: odpA.port(5), pppoeUsername: "uji-vl-pakai-ulang" }).returning();
    expect(reuse!.status).toBe("pending_install");
  });

  it("cabut layanan dengan SN ONT berbeda: layanan berhenti, ONT tidak diubah dan ditandai untuk ditinjau", async () => {
    const sn = nextSn();
    const c = await activeWithOnu(6, sn);
    const id = await makeWo({ type: "dismantle", payload: { subscriptionId: c.subscriptionId }, subscriptionId: c.subscriptionId, customerId: c.customerId });
    await db.update(workOrders).set({ submission: { ontReturned: true, ontSn: "ZTEG0000A998", photoIds: [await addPhoto(id, "after")] } }).where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await db.select().from(onuDevices).where(eq(onuDevices.id, c.deviceId)))[0]!.status).toBe("installed");
    expect((await subRow(c.subscriptionId)).status).toBe("terminated");
    const notes = (await eventsOf(id)).map((e) => e.note ?? "");
    expect(notes.some((n) => n.startsWith("Perlu ditinjau") && n.includes("ZTEG0000A998"))).toBe(true);
    expect((await j(res)).validation.effects.review).toHaveLength(1);
  });

  it("pindah alamat: port ODP & lokasi baru, port lama bebas, redaman port baru, sync_secret setelah commit", async () => {
    const sn = nextSn();
    const c = await activeWithOnu(3, sn);
    const oldPort = odpA.port(3);
    const id = await makeWo({
      type: "relocate",
      payload: { subscriptionId: c.subscriptionId, newLocation: P2, newAddress: "Jl. Baru Contoh No. 9", newOdpPortId: odpB.port(1) },
      subscriptionId: c.subscriptionId,
      customerId: c.customerId,
    });
    await db
      .update(workOrders)
      .set({
        submission: {
          stage1: { oltPonCode: "1.12.1", ontSn: sn, ontModelId: modelId, onuIndex: 33 },
          stage2: { onuTxDbm: 2.1, onuRxDbm: -21.2 },
          final: {
            photoHouseIds: [await addPhoto(id, "house")],
            photoModemIds: [await addPhoto(id, "ont")],
            photoSpeedtestIds: [await addPhoto(id, "other")],
            odpPortPowerDbm: -17.7,
            dropCableLengthM: 30,
          },
          materials: [],
        },
      })
      .where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    const sub = await subRow(c.subscriptionId);
    expect(sub).toMatchObject({ status: "active", odpPortId: odpB.port(1), onuIndex: 33 });
    expect((await db.select().from(subscriptions).where(and(eq(subscriptions.odpPortId, oldPort), sql`${subscriptions.status} <> 'terminated'`))).length).toBe(0);
    const [cu] = await db.select().from(customers).where(eq(customers.id, c.customerId));
    expect(cu).toMatchObject({ address: "Jl. Baru Contoh No. 9" });
    expect(cu!.location).toEqual(P2);
    expect((await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, id))).length).toBe(3);
    expect((await db.select().from(attachments).where(and(eq(attachments.ownerType, "customer"), eq(attachments.ownerId, c.customerId)))).length).toBe(2);
    expect(transport.jobs).toEqual([expect.objectContaining({ action: "sync_secret", subscriptionId: c.subscriptionId })]);
    // ONT yang sama tidak ditarik
    expect((await db.select().from(onuDevices).where(eq(onuDevices.id, c.deviceId)))[0]!.status).toBe("installed");
  });

  it("pindah alamat ke port yang sudah dipakai: ditolak dan layanan tidak berpindah", async () => {
    const c = await makeCustomer({ status: "active", port: odpA.port(8) });
    const busy = await makeCustomer({ status: "active", port: odpB.port(2) });
    const id = await makeWo({
      type: "relocate",
      payload: { subscriptionId: c.subscriptionId, newLocation: P2, newOdpPortId: odpB.port(2) },
      subscriptionId: c.subscriptionId,
      customerId: c.customerId,
    });
    await db
      .update(workOrders)
      .set({
        submission: {
          stage1: { oltPonCode: "1.12.1", ontSn: nextSn(), ontModelId: modelId, onuIndex: 44 },
          stage2: { onuTxDbm: 2, onuRxDbm: -20 },
          final: { photoHouseIds: [await addPhoto(id)], photoModemIds: [await addPhoto(id)], photoSpeedtestIds: [await addPhoto(id)], odpPortPowerDbm: -18, dropCableLengthM: 20 },
        },
      })
      .where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status).toBe(409);
    expect((await subRow(c.subscriptionId)).odpPortId).toBe(odpA.port(8));
    expect((await subRow(busy.subscriptionId)).odpPortId).toBe(odpB.port(2));
    expect(transport.jobs).toHaveLength(0);
  });

  it("ganti perangkat: ONT lama dilepas menurut kondisi, ONT baru didaftarkan & dipasang, redaman dicatat", async () => {
    const oldSn = nextSn();
    const c = await activeWithOnu(4, oldSn);
    const newSn = nextSn();
    const id = await makeWo({ type: "device_swap", payload: { subscriptionId: c.subscriptionId, oldOnuSn: oldSn }, subscriptionId: c.subscriptionId, customerId: c.customerId });
    await db.update(workOrders).set({ submission: { newOntSn: newSn, newOntModelId: modelId, oldDeviceCondition: "faulty", onuRxDbm: -19.9, photoIds: [] } }).where(eq(workOrders.id, id));
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await db.select().from(onuDevices).where(eq(onuDevices.id, c.deviceId)))[0]!.status).toBe("faulty");
    const sub = await subRow(c.subscriptionId);
    const [fresh] = await db.select().from(onuDevices).where(eq(onuDevices.id, sub.onuDeviceId!));
    expect(fresh).toMatchObject({ gponSn: newSn, status: "installed" });
    expect((await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, id))).map((r) => r.kind)).toEqual(["onu_rx"]);
    expect(transport.jobs).toHaveLength(0);

    // ONT lama masih normal -> status Ditarik; SN baru sama dengan yang terpasang ditolak
    const sn2 = nextSn();
    const c2 = await activeWithOnu(2, sn2);
    const same = await makeWo({ type: "device_swap", payload: { subscriptionId: c2.subscriptionId }, subscriptionId: c2.subscriptionId, customerId: c2.customerId });
    await db.update(workOrders).set({ submission: { newOntSn: sn2, newOntModelId: modelId, oldDeviceCondition: "good", onuRxDbm: -20, photoIds: [] } }).where(eq(workOrders.id, same));
    expect((await validate(superAdmin, same)).status).toBe(409);
    await db.update(workOrders).set({ submission: { newOntSn: nextSn(), newOntModelId: modelId, oldDeviceCondition: "good", onuRxDbm: -20, photoIds: [] } }).where(eq(workOrders.id, same));
    expect((await validate(superAdmin, same)).status).toBe(200);
    expect((await db.select().from(onuDevices).where(eq(onuDevices.id, c2.deviceId)))[0]!.status).toBe("returned");
  });

  it("buka area (survei): hanya stok material, tanpa efek topologi", async () => {
    const id = await makeWo({ type: "open_area", submission: { summary: "Survei contoh", materials: [{ itemId: itemKonektor, qty: 1 }] } });
    const before = await balanceOf(itemKonektor);
    expect((await validate(superAdmin, id)).status).toBe(200);
    expect(await balanceOf(itemKonektor)).toBe(before - 1);
    expect((await woRow(id)).status).toBe("closed");
  });
});

describe("titik perluasan & antrean validasi", () => {
  it("hook per jenis dan '*' dipanggil sekali di dalam transaksi dan sekali setelah commit; bisa dicabut", async () => {
    const calls: string[] = [];
    const off = registerValidatedHook("gangguan", {
      inTransaction: async ({ tx, workOrder, actor }) => {
        // tx yang sama: perubahan WO sudah terlihat (validated), pelaku dikenal
        const [row] = await tx.select({ status: workOrders.status }).from(workOrders).where(eq(workOrders.id, workOrder.id));
        calls.push(`tx:${workOrder.type}:${row!.status}:${actor.label}`);
      },
      afterCommit: async ({ workOrder }) => {
        const [row] = await db.select({ status: workOrders.status }).from(workOrders).where(eq(workOrders.id, workOrder.id));
        calls.push(`after:${row!.status}`);
      },
    });
    registerValidatedHook("*", { afterCommit: async ({ workOrder }) => void calls.push(`semua:${workOrder.type}`) });
    registerValidatedHook("psb", { inTransaction: async () => void calls.push("psb-tidak-boleh") });

    const mk = async () => {
      const c = await makeCustomer({ status: "active" });
      const id = await makeWo({ type: "gangguan", payload: { subscriptionId: c.subscriptionId, complaint: "Lambat" }, subscriptionId: c.subscriptionId, customerId: c.customerId });
      await db.update(workOrders).set({ submission: { causeCategory: "config", actionTaken: "Reset", photoIds: [await addPhoto(id)], powerAfterDbm: -19 } }).where(eq(workOrders.id, id));
      return id;
    };
    const id = await mk();
    const res = await validate(superAdmin, id);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(calls).toEqual(["tx:gangguan:validated:Uji Validasi Super Admin", "after:closed", "semua:gangguan"]);
    expect((await j(res)).validation.afterCommit.hooks).toEqual([{ ok: true }, { ok: true }]);

    // Dicabut: tidak dipanggil lagi
    off();
    calls.length = 0;
    expect((await validate(superAdmin, await mk())).status).toBe(200);
    expect(calls).toEqual(["semua:gangguan"]);
  });

  it("hook di dalam transaksi yang gagal membatalkan seluruh validasi; hook setelah commit yang gagal hanya dicatat", async () => {
    const c = await makeCustomer({ status: "active" });
    const id = await makeWo({ type: "gangguan", payload: { subscriptionId: c.subscriptionId, complaint: "Lambat" }, subscriptionId: c.subscriptionId, customerId: c.customerId });
    await db.update(workOrders).set({ submission: { causeCategory: "config", actionTaken: "Reset", photoIds: [await addPhoto(id)], powerAfterDbm: -19, materials: [{ itemId: itemKonektor, qty: 1 }] } }).where(eq(workOrders.id, id));
    const before = await balanceOf(itemKonektor);
    const off = registerValidatedHook("gangguan", {
      inTransaction: async () => {
        throw new Error("hook gagal");
      },
    });
    const res = await validate(superAdmin, id);
    expect(res.status).toBe(500);
    expect((await woRow(id)).status).toBe("submitted");
    expect(await balanceOf(itemKonektor)).toBe(before);
    expect((await db.select().from(powerReadings).where(eq(powerReadings.workOrderId, id))).length).toBe(0);
    expect((await eventsOf(id)).at(-1)!.note).toContain("Validasi gagal");
    off();

    registerValidatedHook("gangguan", {
      afterCommit: async () => {
        throw new Error("hook setelah commit gagal");
      },
    });
    const ok = await validate(superAdmin, id);
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await j(ok)).validation.afterCommit.hooks).toEqual([{ ok: false, error: "hook setelah commit gagal" }]);
    expect((await woRow(id)).status).toBe("closed");
  });

  it("antrean menunggu validasi: terlama dulu, filter jenis/area/teknisi, hitungan untuk badge, hanya yang berhak", async () => {
    const old = await makeWo({ type: "open_area", areaId: areaMain, technicians: [techB], submission: { summary: "Lama" }, submittedAt: new Date(Date.now() - 3 * 86_400_000) });
    const fresh = await makeWo({ type: "open_area", areaId: areaBuild, technicians: [techA], submission: { summary: "Baru" }, submittedAt: new Date() });
    const rkWo = await makeWo({ type: "build_rk", areaId: areaBuild, technicians: [techA], payload: { areaId: areaBuild, rkNo: 2 }, submission: {} });
    const progress = await makeWo({ type: "open_area", status: "in_progress", submission: { summary: "Belum" } });

    const list = await j(superAdmin("/api/work-orders/pending-validation"));
    const ids = list.items.map((x: { id: string }) => x.id);
    expect(ids).toContain(old);
    expect(ids).not.toContain(progress);
    expect(ids.indexOf(old)).toBeLessThan(ids.indexOf(fresh));
    const timestamps = list.items.map((x: { submittedAt: string }) => new Date(x.submittedAt).getTime());
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
    expect(list.items.find((x: { id: string }) => x.id === rkWo)).toMatchObject({ type: "build_rk", missing: expect.any(Number) });
    expect(list.items.find((x: { id: string }) => x.id === rkWo).missing).toBeGreaterThan(0);

    const byType = await j(superAdmin("/api/work-orders/pending-validation?type=build_rk"));
    expect(byType.items.map((x: { id: string }) => x.id)).toContain(rkWo);
    expect(byType.items.every((x: { type: string }) => x.type === "build_rk")).toBe(true);
    const byArea = await j(superAdmin(`/api/work-orders/pending-validation?areaId=${areaMain}`));
    expect(byArea.items.map((x: { id: string }) => x.id)).toContain(old);
    expect(byArea.items.map((x: { id: string }) => x.id)).not.toContain(fresh);
    const byTech = await j(superAdmin(`/api/work-orders/pending-validation?technicianId=${techA}`));
    expect(byTech.items.map((x: { id: string }) => x.id)).toContain(fresh);
    expect(byTech.items.map((x: { id: string }) => x.id)).not.toContain(old);
    expect((await superAdmin("/api/work-orders/pending-validation?type=ngawur")).status).toBe(400);
    expect((await superAdmin("/api/work-orders/pending-validation?areaId=bukan-uuid")).status).toBe(400);

    const count = await j(superAdmin("/api/work-orders/pending-validation/count"));
    expect(count.count).toBeGreaterThanOrEqual(3);
    // Admin boleh melihat antrean (untuk mengembalikan WO); role lain tidak
    expect((await admin("/api/work-orders/pending-validation")).status).toBe(200);
    for (const client of [kasir, noc, teknisi, sales]) {
      expect((await client("/api/work-orders/pending-validation")).status).toBe(403);
      expect((await client("/api/work-orders/pending-validation/count")).status).toBe(403);
    }
    expect((await app.request("/api/work-orders/pending-validation")).status).toBe(401);

    // Setelah divalidasi hilang dari antrean
    expect((await validate(superAdmin, old)).status).toBe(200);
    const after = await j(superAdmin("/api/work-orders/pending-validation"));
    expect(after.items.map((x: { id: string }) => x.id)).not.toContain(old);
    expect((await j(superAdmin("/api/work-orders/pending-validation/count"))).count).toBe(count.count - 1);
  });

  it("kembalikan untuk revisi tetap bekerja untuk WO yang menunggu validasi", async () => {
    const id = await makeWo({ type: "open_area", submission: { summary: "Perlu revisi" } });
    const res = await post(admin, `/api/work-orders/${id}/return`, { note: "Foto kurang jelas" });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await woRow(id)).status).toBe("in_progress");
    expect((await validate(superAdmin, id)).status).toBe(409);
  });
});

describe("sambungan helpdesk: WO gangguan tervalidasi menyelesaikan tiketnya", () => {
  const madeTickets: string[] = [];
  let ticketSeq = 0;

  async function makeTicket(o: { customerId: string; subscriptionId: string; workOrderId: string; status?: "open" | "in_progress" | "waiting_customer" | "cancelled" }) {
    const [t] = await db
      .insert(tickets)
      .values({
        code: `TKT-UJIVL-${String(++ticketSeq).padStart(4, "0")}`,
        customerId: o.customerId,
        subscriptionId: o.subscriptionId,
        workOrderId: o.workOrderId,
        category: "internet_mati",
        status: o.status ?? "in_progress",
        subject: "Internet putus (uji)",
        slaDueAt: new Date(Date.now() + 24 * 3_600_000),
      })
      .returning();
    madeTickets.push(t!.id);
    return t!.id;
  }

  async function gangguanWo() {
    const c = await makeCustomer({ status: "active", port: null });
    const id = await makeWo({
      type: "gangguan",
      payload: { subscriptionId: c.subscriptionId, complaint: "Internet putus" },
      subscriptionId: c.subscriptionId,
      customerId: c.customerId,
      submission: { causeCategory: "drop_cable", actionTaken: "Ganti kabel drop", photoIds: [], powerAfterDbm: -19.5, materials: [] },
    });
    await db.update(workOrders).set({ submission: { causeCategory: "drop_cable", actionTaken: "Ganti kabel drop", photoIds: [await addPhoto(id, "after")], powerAfterDbm: -19.5, materials: [] } }).where(eq(workOrders.id, id));
    return { ...c, woId: id };
  }

  afterAll(async () => {
    if (!madeTickets.length) return;
    await db.delete(messageOutbox).where(and(eq(messageOutbox.refType, "ticket"), inArray(messageOutbox.refId, madeTickets)));
    await db.delete(tickets).where(inArray(tickets.id, madeTickets));
  });

  it("tiket berjalan menjadi Selesai di transaksi validasi dan pesan TIKET_SELESAI diantrekan setelah commit", async () => {
    registerWorkOrderValidationHooks();
    const w = await gangguanWo();
    const open = await makeTicket({ customerId: w.customerId, subscriptionId: w.subscriptionId, workOrderId: w.woId });
    const cancelled = await makeTicket({ customerId: w.customerId, subscriptionId: w.subscriptionId, workOrderId: w.woId, status: "cancelled" });

    // Pratinjau tidak menyentuh tiket
    expect((await post(superAdmin, `/api/work-orders/${w.woId}/validation/preview`, {})).status).toBe(200);
    expect((await db.select().from(tickets).where(eq(tickets.id, open)))[0]!.status).toBe("in_progress");

    const res = await validate(superAdmin, w.woId);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await j(res);
    expect(body.validation.afterCommit.hooks.every((h: { ok: boolean }) => h.ok)).toBe(true);

    const [t] = await db.select().from(tickets).where(eq(tickets.id, open));
    expect(t!.status).toBe("resolved");
    expect(t!.resolvedAt).not.toBeNull();
    expect((await db.select().from(tickets).where(eq(tickets.id, cancelled)))[0]!.status).toBe("cancelled");
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, open));
    expect(events.some((e) => e.kind === "work_order" && e.workOrderId === w.woId)).toBe(true);
    const msgs = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "ticket"), eq(messageOutbox.refId, open)));
    expect(msgs.map((m) => m.templateKey)).toEqual(["TIKET_SELESAI"]);

    // Dialog hasil validasi menampilkan pesan tiket selesai seperti pesan aktivasi: teks + status (ditahan = kirim manual)
    const reported = body.validation.afterCommit.messages as { ok: boolean; templateKey: string; mode: string; status: string; text: string; messageId: string; waMeLink: string | null }[];
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ ok: true, templateKey: "TIKET_SELESAI", messageId: msgs[0]!.id, status: msgs[0]!.status });
    expect(reported[0]!.mode).toBe("manual"); // kirim otomatis WhatsApp masih mati: pesan ditahan, dikirim manusia lewat wa.me / salin
    expect(reported[0]!.text).toContain("TKT-UJIVL"); // teks sudah dirender (kode tiket terisi), bukan templat mentah
    expect(reported[0]!.text).not.toContain("{{");
  });

  it("validasi yang gagal membatalkan penyelesaian tiket", async () => {
    registerWorkOrderValidationHooks();
    registerValidatedHook("gangguan", {
      inTransaction: async () => {
        throw new Error("hook uji gagal");
      },
    });
    const w = await gangguanWo();
    const open = await makeTicket({ customerId: w.customerId, subscriptionId: w.subscriptionId, workOrderId: w.woId, status: "open" });
    const res = await validate(superAdmin, w.woId);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await woRow(w.woId)).status).toBe("submitted");
    expect((await db.select().from(tickets).where(eq(tickets.id, open)))[0]!.status).toBe("open");
    const msgs = await db.select().from(messageOutbox).where(and(eq(messageOutbox.refType, "ticket"), eq(messageOutbox.refId, open)));
    expect(msgs).toHaveLength(0);
  });
});
