/**
 * Uji API alarm NOC (/api/alarms/*) terhadap database uji `<db>_test`. Alarm ditulis langsung ke tabel (mesin alarm
 * apps/worker diuji di apps/worker/test/alarm-engine.test.ts). Data fiktif: email *@test.local, kode ABC/TSTM.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "@omvi/db";
import { alarmMaintenance, alarms, areas, auditLogs, customers, odpPorts, odps, olts, packages, ponPorts, rkPorts, rks, settings, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000099";
const MIN = 60_000;

let owner: Client;
let superAdmin: Client;
let admin: Client;
let noc: Client;
let kasir: Client;
let teknisi: Client;
let sales: Client;

const t = randomUUID().slice(0, 6).toUpperCase();
const made = { subs: [] as string[], customers: [] as string[], packages: [] as string[], olt: "" };
let net: { oltId: string; ponId: string; areaId: string; rkId: string; odpId: string; odpCode: string; subIds: string[]; customerIds: string[] };

beforeAll(async () => {
  owner = await loginAs("alarm-owner@test.local", ["owner"]);
  superAdmin = await loginAs("alarm-superadmin@test.local", ["super_admin"]);
  admin = await loginAs("alarm-admin@test.local", ["admin"]);
  noc = await loginAs("alarm-noc@test.local", ["noc"]);
  kasir = await loginAs("alarm-kasir@test.local", ["kasir"]);
  teknisi = await loginAs("alarm-teknisi@test.local", ["teknisi"]);
  sales = await loginAs("alarm-sales@test.local", ["sales"]);

  const [olt] = await db.insert(olts).values({ name: `OLT-ALM-${t}` }).returning();
  made.olt = olt!.id;
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: `Area Alarm ${t}`, shortCode: `AL${t}`, ponPortId: pon!.id }).returning();
  const [rk] = await db.insert(rks).values({ areaId: area!.id, rkNo: 1, code: `AL${t} 1.1.1.1` }).returning();
  const [rkPort] = await db.insert(rkPorts).values({ rkId: rk!.id, portNo: 1 }).returning();
  const [odp] = await db.insert(odps).values({ rkPortId: rkPort!.id, code: `AL${t} 1.1.1.1.1` }).returning();
  const ports = await db.insert(odpPorts).values(Array.from({ length: 3 }, (_, i) => ({ odpId: odp!.id, portNo: i + 1 }))).returning();
  const [pkg] = await db.insert(packages).values({ name: `Paket Alarm ${t}`, speedMbps: 10, price: 100_000, mikrotikProfile: `ALM-${t}` }).returning();
  made.packages.push(pkg!.id);
  const subIds: string[] = [];
  const customerIds: string[] = [];
  for (let i = 0; i < 3; i++) {
    const [c] = await db.insert(customers).values({ code: `ALM${t}${i}`, name: "Pelanggan Contoh", phone: `0812000099${i}${i}` }).returning();
    made.customers.push(c!.id);
    customerIds.push(c!.id);
    const [s] = await db
      .insert(subscriptions)
      .values({ customerId: c!.id, packageId: pkg!.id, status: "active", odpPortId: ports[i]!.id, ponPortId: pon!.id, onuIndex: i + 1, pppoeUsername: `alm-${t.toLowerCase()}-${i}` })
      .returning();
    made.subs.push(s!.id);
    subIds.push(s!.id);
  }
  net = { oltId: olt!.id, ponId: pon!.id, areaId: area!.id, rkId: rk!.id, odpId: odp!.id, odpCode: odp!.code, subIds, customerIds };
});

afterAll(async () => {
  await db.delete(alarmMaintenance);
  await db.delete(alarms);
  await db.delete(auditLogs).where(sql`${auditLogs.action} like 'alarm.%'`);
  if (made.subs.length) await db.delete(subscriptions).where(inArray(subscriptions.id, made.subs));
  if (made.customers.length) await db.delete(customers).where(inArray(customers.id, made.customers));
  if (made.packages.length) await db.delete(packages).where(inArray(packages.id, made.packages));
  await db.delete(odps).where(eq(odps.id, net.odpId));
  await db.delete(rks).where(eq(rks.id, net.rkId));
  await db.delete(areas).where(eq(areas.id, net.areaId));
  await db.delete(ponPorts).where(eq(ponPorts.id, net.ponId));
  await db.delete(olts).where(eq(olts.id, net.oltId));
  await pool.end();
});

async function insertAlarm(over: Partial<typeof alarms.$inferInsert> = {}) {
  const [row] = await db
    .insert(alarms)
    .values({ scopeType: "odp", scopeId: net.odpId, type: "los", severity: "major", title: `ODP ${net.odpCode} terputus`, affectedCount: 3, ...over })
    .returning();
  return row!;
}
const reset = async () => {
  await db.delete(alarms);
};

describe("RBAC", () => {
  const paths = ["/api/alarms", "/api/alarms/history", "/api/alarms/count", "/api/alarms/map", "/api/alarms/maintenance", `/api/alarms/${UNKNOWN_ID}`];
  it("tanpa login 401", async () => {
    const { app } = await import("../src/app");
    for (const p of paths) expect((await app.request(p)).status, p).toBe(401);
  });

  it("kasir, teknisi, dan sales ditolak 403 di semua endpoint (baca & tulis)", async () => {
    for (const [name, who] of [["kasir", kasir], ["teknisi", teknisi], ["sales", sales]] as const) {
      for (const p of paths) expect((await who(p)).status, `${name} ${p}`).toBe(403);
      expect((await who(`/api/alarms/by-subscription/${net.subIds[0]}`)).status).toBe(403);
      expect((await who(`/api/alarms/${UNKNOWN_ID}/ack`, { method: "POST", body: {} })).status, `${name} ack`).toBe(403);
      expect((await who("/api/alarms/maintenance", { method: "POST", body: {} })).status, `${name} maintenance`).toBe(403);
      expect((await who(`/api/alarms/maintenance/${UNKNOWN_ID}`, { method: "DELETE" })).status, `${name} cancel`).toBe(403);
    }
  });

  it("noc, admin, owner, dan super_admin boleh membaca", async () => {
    for (const who of [noc, admin, owner, superAdmin]) {
      expect((await who("/api/alarms")).status).toBe(200);
      expect((await who("/api/alarms/count")).status).toBe(200);
    }
  });
});

describe("daftar alarm", () => {
  it("alarm akar saja secara bawaan, urut tingkat tertinggi dulu; anak lewat includeChildren", async () => {
    await reset();
    const parent = await insertAlarm();
    await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[0]!, title: "LOS: ONU", severity: "minor", affectedCount: 1, parentAlarmId: parent.id });
    await insertAlarm({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", severity: "critical", title: "OLT tidak terjangkau" });
    const res = await j(noc("/api/alarms"));
    expect(res.total).toBe(2);
    expect(res.items.map((a: any) => a.severity)).toEqual(["critical", "major"]);
    const odp = res.items.find((a: any) => a.scopeType === "odp");
    expect(odp).toMatchObject({ id: parent.id, childCount: 1, scopeLabel: net.odpCode, parentAlarmId: null, ticket: null });
    const all = await j(noc("/api/alarms?includeChildren=true"));
    expect(all.total).toBe(3);
  });

  it("filter lingkup, tipe, tingkat dan area", async () => {
    await reset();
    await insertAlarm();
    await insertAlarm({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", severity: "critical", title: "OLT" });
    await insertAlarm({ scopeType: "rk", scopeId: net.rkId, severity: "critical", title: "RK" });
    expect((await j(noc("/api/alarms?scopeType=odp"))).total).toBe(1);
    expect((await j(noc("/api/alarms?scopeType=odp,rk"))).total).toBe(2);
    expect((await j(noc("/api/alarms?type=unreachable"))).total).toBe(1);
    expect((await j(noc("/api/alarms?severity=critical"))).total).toBe(2);
    expect((await j(noc(`/api/alarms?areaId=${net.areaId}`))).total).toBe(3);
    expect((await j(noc(`/api/alarms?areaId=${net.areaId}&scopeType=olt`))).total).toBe(1);
    // Area lain tanpa alarm
    const [other] = await db.insert(areas).values({ name: `Area Kosong ${t}`, shortCode: `EM${t}` }).returning();
    try {
      expect((await j(noc(`/api/alarms?areaId=${other!.id}`))).total).toBe(0);
    } finally {
      await db.delete(areas).where(eq(areas.id, other!.id));
    }
  });

  it("filter tidak valid ditolak 400", async () => {
    expect((await noc("/api/alarms?scopeType=bukan")).status).toBe(400);
    expect((await noc("/api/alarms?severity=genting")).status).toBe(400);
    expect((await noc("/api/alarms?areaId=bukan-uuid")).status).toBe(400);
  });

  it("riwayat: hanya alarm yang sudah pulih, terbaru dulu, dengan halaman", async () => {
    await reset();
    await insertAlarm({ title: "A lama", startedAt: new Date(Date.now() - 50 * MIN), clearedAt: new Date(Date.now() - 40 * MIN) });
    await insertAlarm({ scopeType: "rk", scopeId: net.rkId, title: "B baru", startedAt: new Date(Date.now() - 30 * MIN), clearedAt: new Date(Date.now() - 10 * MIN) });
    await insertAlarm({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", title: "C aktif" });
    const res = await j(noc("/api/alarms/history"));
    expect(res.total).toBe(2);
    expect(res.items.map((a: any) => a.title)).toEqual(["B baru", "A lama"]);
    const page = await j(noc("/api/alarms/history?limit=1&offset=1"));
    expect(page.items.map((a: any) => a.title)).toEqual(["A lama"]);
    expect(page.total).toBe(2);
    expect((await noc("/api/alarms/history?limit=500")).status).toBe(400);
  });

  it("count untuk lencana: hanya alarm akar terbuka, per tingkat dan belum di-ack", async () => {
    await reset();
    const p = await insertAlarm({ severity: "critical" });
    await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[0]!, severity: "minor", parentAlarmId: p.id });
    await insertAlarm({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", severity: "major", ackAt: new Date() });
    await insertAlarm({ scopeType: "rk", scopeId: net.rkId, severity: "info", clearedAt: new Date() });
    const res = await j(noc("/api/alarms/count"));
    expect(res).toMatchObject({ open: 2, unacked: 1, topSeverity: "critical" });
    expect(res.bySeverity).toEqual({ info: 0, minor: 0, major: 1, critical: 1 });
    await reset();
    expect(await j(noc("/api/alarms/count"))).toMatchObject({ open: 0, unacked: 0, topSeverity: null });
  });
});

describe("detail alarm", () => {
  it("memuat anak, induk, pelanggan terdampak, dan tiket tertaut", async () => {
    await reset();
    const parent = await insertAlarm();
    const child = await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[0]!, severity: "minor", title: "LOS: ONU", affectedCount: 1, parentAlarmId: parent.id });
    const d = await j(noc(`/api/alarms/${parent.id}`));
    expect(d.alarm.id).toBe(parent.id);
    expect(d.children.map((c: any) => c.id)).toEqual([child.id]);
    expect(d.parent).toBeNull();
    expect(d.affectedTotal).toBe(3);
    expect(d.affectedCustomers.map((c: any) => c.code)).toEqual([`ALM${t}0`, `ALM${t}1`, `ALM${t}2`]);
    expect(d.affectedCustomers[0]).toMatchObject({ name: "Pelanggan Contoh", odpCode: net.odpCode });
    const c = await j(noc(`/api/alarms/${child.id}`));
    expect(c.parent.id).toBe(parent.id);
    expect(c.affectedTotal).toBe(1);
    // Alarm RK dan OLT menghitung pelanggan di bawahnya lewat topologi
    const rkAlarm = await insertAlarm({ scopeType: "rk", scopeId: net.rkId, title: "RK" });
    expect((await j(noc(`/api/alarms/${rkAlarm.id}`))).affectedTotal).toBe(3);
    const oltAlarm = await insertAlarm({ scopeType: "olt", scopeId: net.oltId, type: "unreachable", title: "OLT" });
    expect((await j(noc(`/api/alarms/${oltAlarm.id}`))).affectedTotal).toBe(3);
  });

  it("404 untuk alarm yang tidak ada, 400 untuk id tidak valid", async () => {
    expect((await noc(`/api/alarms/${UNKNOWN_ID}`)).status).toBe(404);
    expect((await noc("/api/alarms/bukan-uuid")).status).toBe(400);
  });

  it("bagian profil pelanggan: alarm sendiri, rantai penyebab, riwayat", async () => {
    await reset();
    const parent = await insertAlarm();
    await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[0]!, severity: "minor", title: "LOS: ONU", parentAlarmId: parent.id });
    await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[0]!, type: "offline", title: "Offline lama", clearedAt: new Date() });
    const res = await j(noc(`/api/alarms/by-subscription/${net.subIds[0]}`));
    expect(res.active.map((a: any) => a.title)).toEqual(["LOS: ONU"]);
    expect(res.upstream.map((a: any) => a.id)).toEqual([parent.id]);
    expect(res.recent.map((a: any) => a.title)).toEqual(["Offline lama"]);
    expect((await noc(`/api/alarms/by-subscription/${UNKNOWN_ID}`)).status).toBe(404);
  });

  it("status peta memakai id pelanggan untuk titik rumah dan tingkat tertinggi per ODP", async () => {
    await reset();
    await insertAlarm({ severity: "major" });
    await insertAlarm({ scopeType: "subscription", scopeId: net.subIds[1]!, severity: "minor", title: "LOS: ONU" });
    const res = await j(noc("/api/alarms/map"));
    expect(res.odps).toHaveLength(1);
    expect(res.odps[0]).toMatchObject({ scopeId: net.odpId, severity: "major", type: "los" });
    expect(res.subscriptions[0]).toMatchObject({ scopeId: net.subIds[1], customerId: net.customerIds[1] });
    expect(res.rks).toHaveLength(0);
  });
});

describe("ack", () => {
  it("ack dengan catatan tercatat di audit; ack kedua dan alarm pulih ditolak 409", async () => {
    await reset();
    const a = await insertAlarm();
    const res = await noc(`/api/alarms/${a.id}/ack`, { method: "POST", body: { note: "Teknisi berangkat (uji)" } });
    expect(res.status).toBe(200);
    const [row] = await db.select().from(alarms).where(eq(alarms.id, a.id));
    expect(row!.ackAt).not.toBeNull();
    expect(row!.ackBy).not.toBeNull();
    expect(row!.ackNote).toBe("Teknisi berangkat (uji)");
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "alarm.ack"), eq(auditLogs.entityId, a.id)));
    expect(logs).toHaveLength(1);
    expect((await noc(`/api/alarms/${a.id}/ack`, { method: "POST", body: {} })).status).toBe(409);
    const cleared = await insertAlarm({ scopeType: "rk", scopeId: net.rkId, clearedAt: new Date() });
    expect((await noc(`/api/alarms/${cleared.id}/ack`, { method: "POST", body: {} })).status).toBe(409);
    expect((await noc(`/api/alarms/${UNKNOWN_ID}/ack`, { method: "POST", body: {} })).status).toBe(404);
  });

  it("catatan terlalu panjang ditolak 400; detail memuat nama pe-ack", async () => {
    await reset();
    const a = await insertAlarm();
    expect((await admin(`/api/alarms/${a.id}/ack`, { method: "POST", body: { note: "x".repeat(501) } })).status).toBe(400);
    expect((await admin(`/api/alarms/${a.id}/ack`, { method: "POST", body: {} })).status).toBe(200);
    const d = await j(admin(`/api/alarms/${a.id}`));
    expect(d.alarm.ackByName).toContain("admin");
  });
});

describe("pemeliharaan terencana", () => {
  const body = (over: Record<string, unknown> = {}) => ({
    scopeType: "odp",
    scopeId: net.odpId,
    startsAt: new Date(Date.now() - MIN).toISOString(),
    endsAt: new Date(Date.now() + 120 * MIN).toISOString(),
    reason: "Ganti splitter (uji)",
    ...over,
  });

  it("membuat, mendaftar, dan membatalkan dengan audit", async () => {
    await db.delete(alarmMaintenance);
    const res = await noc("/api/alarms/maintenance", { method: "POST", body: body() });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const list = await j(noc("/api/alarms/maintenance"));
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id, scopeType: "odp", scopeLabel: net.odpCode, active: true, reason: "Ganti splitter (uji)" });
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.action, "alarm.maintenance.create"), eq(auditLogs.entityId, id)))).toHaveLength(1);
    expect((await admin(`/api/alarms/maintenance/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await j(noc("/api/alarms/maintenance"))).items).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.action, "alarm.maintenance.cancel"), eq(auditLogs.entityId, id)))).toHaveLength(1);
    expect((await noc(`/api/alarms/maintenance/${id}`, { method: "DELETE" })).status).toBe(409);
    expect((await noc(`/api/alarms/maintenance/${UNKNOWN_ID}`, { method: "DELETE" })).status).toBe(404);
  });

  it("validasi: waktu, durasi maksimal 14 hari, alasan wajib, lingkup harus ada", async () => {
    const now = Date.now();
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ endsAt: new Date(now - 5 * MIN).toISOString(), startsAt: new Date(now - 60 * MIN).toISOString() }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ startsAt: new Date(now + 60 * MIN).toISOString(), endsAt: new Date(now + 30 * MIN).toISOString() }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ endsAt: new Date(now + 15 * 86_400_000).toISOString() }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ reason: "  " }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ scopeType: "system" }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ scopeId: "bukan-uuid" }) })).status).toBe(400);
    expect((await noc("/api/alarms/maintenance", { method: "POST", body: body({ scopeId: UNKNOWN_ID }) })).status).toBe(404);
    expect((await j(noc("/api/alarms/maintenance"))).items).toHaveLength(0);
  });

  it("pilihan lingkup untuk formulir", async () => {
    for (const scopeType of ["odp", "rk", "pon", "olt", "router"]) {
      const res = await noc(`/api/alarms/scopes?scopeType=${scopeType}`);
      expect(res.status, scopeType).toBe(200);
    }
    const odps2 = await j(noc("/api/alarms/scopes?scopeType=odp"));
    expect(odps2.items.some((i: any) => i.id === net.odpId && i.label === net.odpCode)).toBe(true);
    expect((await noc("/api/alarms/scopes?scopeType=subscription")).status).toBe(400);
    expect((await kasir("/api/alarms/scopes?scopeType=odp")).status).toBe(403);
  });
});

describe("pengaturan alarms", () => {
  it("bawaan tersimpan di seed, dapat diubah owner dan divalidasi", async () => {
    const all = await j(owner("/api/settings"));
    expect(all.alarms).toMatchObject({ debounceCycles: 2, clearCycles: 2, correlationPercent: 80, minOnus: 2, autoTicketDelayMinutes: 5, autoResolveTicket: false });
    expect(all.alarms.autoTicketScopes).toEqual(["odp", "rk", "pon", "olt"]);
    const next = { ...all.alarms, correlationPercent: 70, notifyMinIntervalMinutes: 30 };
    expect((await owner("/api/settings/alarms", { method: "PUT", body: next })).status).toBe(200);
    expect((await j(owner("/api/settings"))).alarms).toMatchObject({ correlationPercent: 70, notifyMinIntervalMinutes: 30 });
    expect((await owner("/api/settings/alarms", { method: "PUT", body: { ...all.alarms, correlationPercent: 20 } })).status).toBe(400);
    expect((await owner("/api/settings/alarms", { method: "PUT", body: { ...all.alarms, autoTicketScopes: ["system"] } })).status).toBe(400);
    expect((await owner("/api/settings/alarms", { method: "PUT", body: { ...all.alarms, debounceCycles: 0 } })).status).toBe(400);
    // Role biasa tidak boleh mengubah
    expect((await admin("/api/settings/alarms", { method: "PUT", body: all.alarms })).status).toBe(403);
    await owner("/api/settings/alarms", { method: "PUT", body: all.alarms });
    await db.update(settings).set({ updatedBy: null }).where(eq(settings.key, "alarms"));
  });
});
