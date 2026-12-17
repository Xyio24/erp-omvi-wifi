/**
 * Uji API lampiran: upload, daftar, unduh, hapus.
 * Upload ditulis ke folder temp (STORAGE_DIR dari vitest.config.ts), bukan storage/ asli.
 * Data fiktif: email lampiran-*@test.local, area "ABC", "Pelanggan Contoh".
 * Pemilik lampiran diisi langsung ke DB tanpa koordinat supaya tidak mengganggu tes peta/area lain.
 */
import {
  and,
  areas,
  attachments,
  auditLogs,
  customers,
  eq,
  inArray,
  leads,
  odps,
  olts,
  packages,
  payments,
  ponPorts,
  rkPorts,
  rks,
  staff,
  staffRoles,
  subscriptions,
  workOrderAssignees,
  workOrders,
} from "@omvi/db";
import { randomUUID } from "node:crypto";
import { readdir, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env, webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { storage } from "../src/lib/attachments";
import type { StaffRole } from "../src/types";

const ORIGIN = webOrigins[0]!;
const STORAGE_DIR = resolve(env.STORAGE_DIR);
const MAX_BYTES = 1024 * 1024; // MAX_UPLOAD_MB=1 di vitest.config.ts
// Respons JSON di tes cukup bertipe any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

// ---------------------------------------------------------------------------
// Isi file uji (hanya magic bytes yang penting; server tidak men-decode gambar)
// ---------------------------------------------------------------------------
const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], "JFIF", [0x00, 0x01, 0x01, 0x00], "foto uji", [0xff, 0xd9]);
const PNG = bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d], "IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
const WEBP = bytes("RIFF", [0x1a, 0, 0, 0], "WEBPVP8 ", [0x0e, 0, 0, 0], "foto webp uji");
const PDF = bytes("%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n");
const HTML = bytes("<!DOCTYPE html><html><body><script>alert(document.cookie)</script></body></html>");
const SVG = bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1" height="1"/></svg>');

/** File JPEG "valid" (header benar) dengan ukuran tertentu. */
function jpegOfSize(size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  out.set(JPEG.subarray(0, 4));
  return out;
}

interface UploadFields {
  ownerType?: string;
  ownerId?: string;
  kind?: string;
  file?: { data: Uint8Array<ArrayBuffer>; name: string; type: string } | string;
}

function form(f: UploadFields): FormData {
  const fd = new FormData();
  if (f.ownerType !== undefined) fd.append("ownerType", f.ownerType);
  if (f.ownerId !== undefined) fd.append("ownerId", f.ownerId);
  if (f.kind !== undefined) fd.append("kind", f.kind);
  if (typeof f.file === "string") fd.append("file", f.file);
  else if (f.file) fd.append("file", new File([f.file.data], f.file.name, { type: f.file.type }));
  return fd;
}

// ---------------------------------------------------------------------------
// Sesi login per role
// ---------------------------------------------------------------------------
interface Session {
  request(path: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<Response>;
  get(path: string): Promise<Response>;
  head(path: string): Promise<Response>;
  del(path: string): Promise<Response>;
  upload(fields: UploadFields, extraHeaders?: Record<string, string>): Promise<Response>;
}

async function session(email: string, roles: StaffRole[]): Promise<Session> {
  const password = "rahasia-uji-123";
  const user = await createLoginAccount({ name: `Uji Lampiran ${roles.join("+") || "tanpa role"}`, email, password });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));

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
  const headers = { cookie, origin: ORIGIN };
  return {
    request: async (path, init = {}) => app.request(path, { ...init, headers: { ...headers, ...init.headers } }),
    get: async (path) => app.request(path, { headers }),
    head: async (path) => app.request(path, { method: "HEAD", headers }),
    del: async (path) => app.request(path, { method: "DELETE", headers }),
    upload: async (fields, extra = {}) => app.request("/api/attachments", { method: "POST", headers: { ...headers, ...extra }, body: form(fields) }),
  };
}

/** Semua file di folder upload uji ("YYYY-MM/<nama>"). */
async function storedFiles(): Promise<string[]> {
  const out: string[] = [];
  let months: string[];
  try {
    months = await readdir(STORAGE_DIR);
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return out;
    throw e;
  }
  for (const m of months) for (const f of await readdir(join(STORAGE_DIR, m))) out.push(`${m}/${f}`);
  return out.sort();
}

const diskPath = (key: string) => join(STORAGE_DIR, ...key.split("/"));

// ---------------------------------------------------------------------------
// Data uji
// ---------------------------------------------------------------------------
let owner: Session;
let admin: Session;
let teknisi: Session;
let kasir: Session;
let noc: Session;
let sales: Session;
let noRole: Session;
const ids = { rk: "", odp: "", customer: "", subscription: "", payment: "", workOrder: "", lead: "" };
/** Lead tambahan yang dibuat di dalam tes (ikut dibersihkan di afterAll). */
const extraLeadIds: string[] = [];

beforeAll(async () => {
  // Pengaman: tes hanya boleh menulis ke folder temp, tidak pernah ke storage/ asli
  if (!STORAGE_DIR.startsWith(resolve(tmpdir()))) throw new Error(`STORAGE_DIR uji harus di folder temp: ${STORAGE_DIR}`);
  await rm(STORAGE_DIR, { recursive: true, force: true });

  const [olt] = await db.insert(olts).values({ name: "OLT Lampiran Uji" }).returning();
  const [pon] = await db.insert(ponPorts).values({ oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" }).returning();
  const [area] = await db.insert(areas).values({ name: "Zona Lampiran Uji", shortCode: "ABC", ponPortId: pon!.id }).returning();
  const [rk] = await db.insert(rks).values({ areaId: area!.id, rkNo: 1, code: "ABC 1.1.1.1" }).returning();
  const [rkPort] = await db.insert(rkPorts).values({ rkId: rk!.id, portNo: 1 }).returning();
  const [odp] = await db.insert(odps).values({ rkPortId: rkPort!.id, code: "ABC 1.1.1.1.1" }).returning();
  const [customer] = await db.insert(customers).values({ code: "990001", name: "Pelanggan Contoh", phone: "081200000001" }).returning();
  const [pkg] = await db.select({ id: packages.id }).from(packages).limit(1);
  const [sub] = await db
    .insert(subscriptions)
    .values({ customerId: customer!.id, packageId: pkg!.id, status: "pending_install", pppoeUsername: "990001" })
    .returning();
  const [payment] = await db
    .insert(payments)
    .values({ code: "KW-UJI-0001", customerId: customer!.id, amount: 150_000, method: "transfer", source: "cashier" })
    .returning();
  const [wo] = await db.insert(workOrders).values({ code: "WO-UJI-0001", type: "psb", title: "PSB Pelanggan Contoh" }).returning();
  const [lead] = await db.insert(leads).values({ source: "admin", name: "Calon Pelanggan Contoh", phone: "081200000002" }).returning();
  Object.assign(ids, { rk: rk!.id, odp: odp!.id, customer: customer!.id, subscription: sub!.id, payment: payment!.id, workOrder: wo!.id, lead: lead!.id });

  owner = await session("lampiran-owner@test.local", ["owner"]);
  admin = await session("lampiran-admin@test.local", ["admin"]);
  teknisi = await session("lampiran-teknisi@test.local", ["teknisi"]);
  kasir = await session("lampiran-kasir@test.local", ["kasir"]);
  noc = await session("lampiran-noc@test.local", ["noc"]);
  sales = await session("lampiran-sales@test.local", ["sales"]);
  noRole = await session("lampiran-tanpa-role@test.local", []);
  // Lead uji milik sales di atas (sales hanya boleh mengakses lampiran lead miliknya)
  const [salesStaff] = await db.select({ id: staff.id }).from(staff).where(eq(staff.name, "Uji Lampiran sales"));
  await db.update(leads).set({ closingByStaffId: salesStaff!.id }).where(eq(leads.id, ids.lead));
});

afterAll(async () => {
  // Pelanggan, pembayaran, WO & lead uji dihapus lagi supaya tidak mengganggu file tes lain yang
  // memakai database yang sama (mis. jumlah lead di leads.test.ts, pencarian nomor di whatsapp.test.ts).
  const leadIds = [ids.lead, ...extraLeadIds];
  await db.delete(attachments).where(inArray(attachments.ownerId, [ids.customer, ids.subscription, ids.payment, ids.workOrder, ...leadIds]));
  await db.delete(payments).where(eq(payments.id, ids.payment));
  await db.delete(subscriptions).where(eq(subscriptions.id, ids.subscription));
  await db.delete(workOrders).where(eq(workOrders.id, ids.workOrder));
  await db.delete(leads).where(inArray(leads.id, leadIds));
  await db.delete(customers).where(eq(customers.id, ids.customer));
  await rm(STORAGE_DIR, { recursive: true, force: true });
  await pool.end();
});

// ---------------------------------------------------------------------------
// Tes
// ---------------------------------------------------------------------------
describe("lampiran: upload", () => {
  let jpegId: string;

  it("tanpa login ditolak", async () => {
    const res = await app.request("/api/attachments", {
      method: "POST",
      headers: { origin: ORIGIN },
      body: form({ ownerType: "rk", ownerId: ids.rk, kind: "install_inside", file: { data: JPEG, name: "a.jpg", type: "image/jpeg" } }),
    });
    expect(res.status).toBe(401);
    expect((await app.request(`/api/attachments?ownerType=rk&ownerId=${ids.rk}`)).status).toBe(401);
    expect((await app.request(`/api/attachments/${randomUUID()}/file`)).status).toBe(401);
  });

  it("teknisi upload foto RK: nama file acak per bulan, nama dari klien diabaikan", async () => {
    const res = await teknisi.upload({
      ownerType: "rk",
      ownerId: ids.rk,
      kind: "install_inside",
      file: { data: JPEG, name: "../../../etc/passwd.jpg", type: "image/jpeg" },
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const body = await j(res);
    jpegId = body.id;
    expect(body).toMatchObject({
      ownerType: "rk",
      ownerId: ids.rk,
      kind: "install_inside",
      source: "upload",
      restricted: false,
      mimeType: "image/jpeg",
      sizeBytes: JPEG.length,
      isImage: true,
      fileUrl: `/api/attachments/${body.id}/file`,
      externalUrl: null,
      uploadedByName: "Uji Lampiran teknisi",
    });
    expect(body).not.toHaveProperty("storageKey");

    const [row] = await db.select().from(attachments).where(eq(attachments.id, body.id));
    expect(row!.storageKey).toMatch(/^\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/);
    expect(new Uint8Array(await readFile(diskPath(row!.storageKey!)))).toEqual(JPEG);
    expect((await storedFiles()).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "attachment"), eq(auditLogs.entityId, body.id)));
    expect(logs.map((l) => l.action)).toEqual(["attachment.create"]);
    expect(logs[0]!.actorLabel).toBe("Uji Lampiran teknisi");
  });

  it("jenis file diambil dari isi, bukan dari nama / Content-Type klien", async () => {
    const res = await noc.upload({ ownerType: "odp", ownerId: ids.odp, kind: "install_far", file: { data: PNG, name: "foto.jpg", type: "image/jpeg" } });
    expect(res.status).toBe(201);
    const body = await j(res);
    expect(body.mimeType).toBe("image/png");
    const [row] = await db.select().from(attachments).where(eq(attachments.id, body.id));
    expect(row!.storageKey!.endsWith(".png")).toBe(true);
  });

  it("menolak file terlalu besar, jenis palsu, SVG, dan file kosong tanpa menyimpan apa pun", async () => {
    const before = await storedFiles();
    const up = (data: Uint8Array<ArrayBuffer>, name: string, type: string) =>
      teknisi.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other", file: { data, name, type } });

    const big = await up(jpegOfSize(MAX_BYTES + 1), "besar.jpg", "image/jpeg");
    expect(big.status).toBe(413);
    expect((await j(big)).error).toBe("Ukuran file melebihi batas 1 MB");
    // jauh di atas batas: dihentikan body limit sebelum diparse
    const huge = await up(jpegOfSize(MAX_BYTES + 200 * 1024), "besar-sekali.jpg", "image/jpeg");
    expect(huge.status).toBe(413);
    expect((await j(huge)).error).toBe("Ukuran file melebihi batas 1 MB");

    const html = await up(HTML, "foto.jpg", "image/jpeg");
    expect(html.status).toBe(415);
    expect((await j(html)).error).toContain("Jenis file tidak didukung");
    expect((await up(SVG, "logo.svg", "image/svg+xml")).status).toBe(415);
    expect((await up(new Uint8Array(), "kosong.jpg", "image/jpeg")).status).toBe(400);

    expect(await storedFiles()).toEqual(before);
  });

  it("validasi jenis pemilik, jenis lampiran, ID pemilik, dan field file", async () => {
    const file = { data: JPEG, name: "a.jpg", type: "image/jpeg" };
    const issuesOf = async (r: Promise<Response>) => {
      const res = await r;
      expect(res.status).toBe(400);
      return ((await res.json()) as { issues: { path: string }[] }).issues.map((i) => i.path);
    };

    expect(await issuesOf(admin.upload({ ownerType: "user", ownerId: ids.rk, kind: "other", file }))).toContain("ownerType");
    expect(await issuesOf(admin.upload({ ownerType: "rk", ownerId: ids.rk, kind: "selfie", file }))).toContain("kind");
    // jenis sah, tapi bukan untuk RK
    expect(await issuesOf(admin.upload({ ownerType: "rk", ownerId: ids.rk, kind: "transfer_proof", file }))).toEqual(["kind"]);
    expect(await issuesOf(admin.upload({ ownerType: "rk", ownerId: "bukan-uuid", kind: "other", file }))).toContain("ownerId");
    expect(await issuesOf(admin.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other" }))).toContain("file");
    expect(await issuesOf(admin.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other", file: "bukan file" }))).toContain("file");

    // bukan multipart
    const json = await admin.request("/api/attachments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ownerType: "rk", ownerId: ids.rk, kind: "other" }),
    });
    expect(json.status).toBe(400);

    const missing = await admin.upload({ ownerType: "rk", ownerId: randomUUID(), kind: "other", file });
    expect(missing.status).toBe(404);
    expect((await j(missing)).error).toBe("RK tidak ditemukan");
    expect((await admin.upload({ ownerType: "payment", ownerId: ids.rk, kind: "transfer_proof", file })).status).toBe(404);
  });

  it("kiriman dari origin lain ditolak (CSRF)", async () => {
    const file = { data: JPEG, name: "a.jpg", type: "image/jpeg" };
    const res = await admin.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other", file }, { origin: "http://contoh-jahat.test" });
    expect(res.status).toBe(403);
  });

  it("role per jenis pemilik", async () => {
    const file = { data: JPEG, name: "a.jpg", type: "image/jpeg" };
    expect((await sales.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other", file })).status).toBe(403);
    expect((await kasir.upload({ ownerType: "odp", ownerId: ids.odp, kind: "other", file })).status).toBe(403);
    expect((await teknisi.upload({ ownerType: "payment", ownerId: ids.payment, kind: "transfer_proof", file })).status).toBe(403);
    // Keputusan owner #50: NOC boleh mengunggah dan melihat foto WO (semua jenis), kasir dan sales tidak
    expect((await kasir.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "before", file })).status).toBe(403);
    expect((await sales.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "before", file })).status).toBe(403);
    expect((await kasir.get(`/api/attachments?ownerType=work_order&ownerId=${ids.workOrder}`)).status).toBe(403);
    expect((await noRole.upload({ ownerType: "rk", ownerId: ids.rk, kind: "other", file })).status).toBe(403);

    const pdf = await kasir.upload({ ownerType: "payment", ownerId: ids.payment, kind: "transfer_proof", file: { data: PDF, name: "bukti.pdf", type: "application/pdf" } });
    expect(pdf.status).toBe(201);
    expect(await j(pdf)).toMatchObject({ mimeType: "application/pdf", isImage: false });
    expect((await teknisi.upload({ ownerType: "customer", ownerId: ids.customer, kind: "house", file })).status).toBe(201);
    // Teknisi hanya boleh mengunggah ke WO yang ditugaskan kepadanya (WO lain = 404)
    expect((await teknisi.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file })).status).toBe(404);
    const [tekStaff] = await db.select({ id: staff.id }).from(staff).where(eq(staff.name, "Uji Lampiran teknisi"));
    await db.insert(workOrderAssignees).values({ workOrderId: ids.workOrder, staffId: tekStaff!.id, isLead: true });
    // Unggah teknisi hanya selama WO masih dikerjakan (ditugaskan/dikerjakan), bukan saat draf atau sudah final
    const blocked = await teknisi.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file });
    expect(blocked.status).toBe(409);
    expect((await j(blocked)).error).toContain("masih dikerjakan");
    await db.update(workOrders).set({ status: "in_progress" }).where(eq(workOrders.id, ids.workOrder));
    expect((await teknisi.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file })).status).toBe(201);
    for (const status of ["submitted", "validated", "closed", "cancelled"] as const) {
      await db.update(workOrders).set({ status }).where(eq(workOrders.id, ids.workOrder));
      expect((await teknisi.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file })).status, status).toBe(409);
      // admin tetap boleh melengkapi bukti
      expect((await admin.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file })).status, status).toBe(201);
    }
    await db.update(workOrders).set({ status: "in_progress" }).where(eq(workOrders.id, ids.workOrder));
    const webp = await sales.upload({ ownerType: "lead", ownerId: ids.lead, kind: "ktp", file: { data: WEBP, name: "ktp.webp", type: "image/webp" } });
    expect(webp.status).toBe(201);
    expect((await j(webp)).mimeType).toBe("image/webp");
    expect((await owner.upload({ ownerType: "lead", ownerId: ids.lead, kind: "house", file })).status).toBe(201);
  });

  it("sales hanya bisa mengakses lampiran lead miliknya (lead orang lain -> 404)", async () => {
    const [other] = await db.insert(leads).values({ source: "admin", name: "Calon Pelanggan Lain", phone: "081200000003" }).returning();
    extraLeadIds.push(other!.id);
    const file = { data: JPEG, name: "rumah.jpg", type: "image/jpeg" };
    const up = await admin.upload({ ownerType: "lead", ownerId: other!.id, kind: "house", file });
    expect(up.status).toBe(201);
    const { id } = await j(up);

    const list = await sales.get(`/api/attachments?ownerType=lead&ownerId=${other!.id}`);
    expect(list.status).toBe(404);
    expect((await j(list)).error).toBe("Lead tidak ditemukan");
    expect((await sales.upload({ ownerType: "lead", ownerId: other!.id, kind: "house", file })).status).toBe(404);
    expect((await sales.get(`/api/attachments/${id}/file`)).status).toBe(404);
    // lead milik sendiri tetap bisa
    expect((await sales.get(`/api/attachments?ownerType=lead&ownerId=${ids.lead}`)).status).toBe(200);
    // admin melihat semua lead
    expect((await admin.get(`/api/attachments/${id}/file`)).status).toBe(200);
  });

  it("isi foto KTP (data pribadi) hanya bisa dibuka admin & kasir", async () => {
    const up = await teknisi.upload({ ownerType: "customer", ownerId: ids.customer, kind: "ktp", file: { data: JPEG, name: "ktp.jpg", type: "image/jpeg" } });
    expect(up.status).toBe(201);
    const body = await j(up);
    expect(body).toMatchObject({ kind: "ktp", restricted: true, fileUrl: null, isImage: false });
    const ktpUrl = `/api/attachments/${body.id}/file`;
    const byId = (list: { id: string }[]) => list.find((a) => a.id === body.id);

    // role lain tahu lampirannya ada, tapi tidak bisa membuka isinya
    expect(byId(await j(teknisi.get(`/api/attachments?ownerType=customer&ownerId=${ids.customer}`)))).toMatchObject({ restricted: true, fileUrl: null });
    for (const s of [teknisi, noc]) {
      const res = await s.get(ktpUrl);
      expect(res.status).toBe(403);
      expect((await j(res)).error).toContain("data pribadi");
    }

    expect(byId(await j(admin.get(`/api/attachments?ownerType=customer&ownerId=${ids.customer}`)))).toMatchObject({
      restricted: false,
      fileUrl: ktpUrl,
      isImage: true,
    });
    // kasir boleh membuka isi KTP (keputusan owner 14 Des 2026)
    expect(byId(await j(kasir.get(`/api/attachments?ownerType=customer&ownerId=${ids.customer}`)))).toMatchObject({ restricted: false, fileUrl: ktpUrl });
    expect((await kasir.get(ktpUrl)).status).toBe(200);
    const adminRes = await admin.get(ktpUrl);
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("cache-control")).toBe("private, no-store");
    expect((await owner.get(ktpUrl)).status).toBe(200);

    // KTP calon pelanggan yang diunggah sales juga tertutup bagi sales
    const leadList: { id: string; kind: string }[] = await j(sales.get(`/api/attachments?ownerType=lead&ownerId=${ids.lead}`));
    const leadKtp = leadList.find((a) => a.kind === "ktp")!;
    expect(leadKtp).toMatchObject({ restricted: true, fileUrl: null });
    expect((await sales.get(`/api/attachments/${leadKtp.id}/file`)).status).toBe(403);
  });

  it("batas upload untuk browser", async () => {
    const limits = await j(teknisi.get("/api/attachments/limits"));
    expect(limits).toMatchObject({ maxMb: 1, maxBytes: MAX_BYTES });
    expect(limits.mimeTypes).toContain("image/jpeg");
    expect(limits.mimeTypes).not.toContain("image/svg+xml");
  });

  describe("daftar & unduh", () => {
    let driveId: string;

    it("daftar berisi upload & link Google Drive hasil migrasi; tanpa storageKey", async () => {
      const [drive] = await db
        .insert(attachments)
        .values({ ownerType: "rk", ownerId: ids.rk, kind: "install_far", externalUrl: "https://drive.google.com/open?id=CONTOH-123" })
        .returning();
      driveId = drive!.id;
      await db.insert(attachments).values({ ownerType: "rk", ownerId: ids.rk, kind: "wo_location", externalUrl: "javascript:alert(1)" });

      const res = await teknisi.get(`/api/attachments?ownerType=rk&ownerId=${ids.rk}`);
      expect(res.status).toBe(200);
      const list = await j(res);
      expect(list).toHaveLength(3);
      expect(JSON.stringify(list)).not.toContain("storageKey");
      const byKind = Object.fromEntries(list.map((a: { kind: string }) => [a.kind, a]));
      expect(byKind.install_inside).toMatchObject({ id: jpegId, source: "upload", isImage: true });
      expect(byKind.install_far).toMatchObject({
        source: "external",
        externalUrl: "https://drive.google.com/open?id=CONTOH-123",
        fileUrl: null,
        isImage: false,
      });
      // URL selain http/https tidak pernah dikirim ke browser
      expect(byKind.wo_location).toMatchObject({ source: "external", externalUrl: null });

      expect((await kasir.get(`/api/attachments?ownerType=payment&ownerId=${ids.payment}`)).status).toBe(200);
      expect((await sales.get(`/api/attachments?ownerType=rk&ownerId=${ids.rk}`)).status).toBe(403);
      expect((await teknisi.get(`/api/attachments?ownerType=payment&ownerId=${ids.payment}`)).status).toBe(403);
      expect((await teknisi.get(`/api/attachments?ownerType=rk`)).status).toBe(400);
      expect((await teknisi.get(`/api/attachments?ownerType=pengguna&ownerId=${ids.rk}`)).status).toBe(400);
    });

    it("unduh file dengan header aman", async () => {
      const res = await teknisi.get(`/api/attachments/${jpegId}/file`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-disposition")).toMatch(/^inline; filename="rk-install-inside-[0-9a-f]{8}\.jpg"$/);
      expect(res.headers.get("cache-control")).toMatch(/^private\b/);
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG);

      const head = await teknisi.head(`/api/attachments/${jpegId}/file`);
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(JPEG.length));

      const pdfRow = (await j(kasir.get(`/api/attachments?ownerType=payment&ownerId=${ids.payment}`)))[0];
      const pdf = await kasir.get(pdfRow.fileUrl);
      expect(pdf.headers.get("content-type")).toBe("application/pdf");
      expect(pdf.headers.get("content-disposition")).toMatch(/^inline; filename="payment-transfer-proof-[0-9a-f]{8}\.pdf"$/);
      expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(PDF);
    });

    it("link eksternal tidak pernah diambil server; akses file mengikuti role", async () => {
      const ext = await teknisi.get(`/api/attachments/${driveId}/file`);
      expect(ext.status).toBe(404);
      expect((await j(ext)).error).toContain("link eksternal");

      expect((await sales.get(`/api/attachments/${jpegId}/file`)).status).toBe(403);
      expect((await kasir.get(`/api/attachments/${jpegId}/file`)).status).toBe(403);
      expect((await teknisi.get(`/api/attachments/${randomUUID()}/file`)).status).toBe(404);
      expect((await teknisi.get(`/api/attachments/bukan-uuid/file`)).status).toBe(400);

      // jenis pemilik di luar daftar (data lama): hanya owner/super admin
      const [legacy] = await db
        .insert(attachments)
        .values({ ownerType: "arsip_lama", ownerId: randomUUID(), kind: "other", externalUrl: "https://contoh.test/x.jpg" })
        .returning();
      expect((await admin.get(`/api/attachments/${legacy!.id}/file`)).status).toBe(403);
      expect((await owner.get(`/api/attachments/${legacy!.id}/file`)).status).toBe(404);
    });

    it("file yang hilang dari penyimpanan -> 404, bukan error server", async () => {
      const up = await j(teknisi.upload({ ownerType: "odp", ownerId: ids.odp, kind: "other", file: { data: JPEG, name: "x.jpg", type: "image/jpeg" } }));
      const [row] = await db.select().from(attachments).where(eq(attachments.id, up.id));
      await unlink(diskPath(row!.storageKey!));
      const res = await teknisi.get(`/api/attachments/${up.id}/file`);
      expect(res.status).toBe(404);
      expect((await j(res)).error).toContain("tidak ditemukan di penyimpanan");
    });
  });
});

describe("lampiran: hapus", () => {
  it("foto work order yang dihapus ikut dibuang dari hasil kerja (submission)", async () => {
    const file = { data: JPEG, name: "f.jpg", type: "image/jpeg" };
    const a = await j(admin.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file }));
    const b = await j(admin.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file }));
    await db
      .update(workOrders)
      .set({ submission: { final: { photoHouseIds: [a.id, b.id], photoModemIds: [a.id] }, note: "contoh" } })
      .where(eq(workOrders.id, ids.workOrder));

    expect((await admin.del(`/api/attachments/${a.id}`)).status).toBe(204);
    const [wo] = await db.select({ submission: workOrders.submission }).from(workOrders).where(eq(workOrders.id, ids.workOrder));
    expect(wo!.submission).toEqual({ final: { photoHouseIds: [b.id], photoModemIds: [] }, note: "contoh" });
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "work_order"), eq(auditLogs.entityId, ids.workOrder)));
    expect(logs.map((l) => l.action)).toContain("work_order.submission_photo_removed");

    // Foto yang tidak dirujuk submission: submission tidak berubah
    const c = await j(admin.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "after", file }));
    expect((await admin.del(`/api/attachments/${c.id}`)).status).toBe(204);
    const [after] = await db.select({ submission: workOrders.submission }).from(workOrders).where(eq(workOrders.id, ids.workOrder));
    expect(after!.submission).toEqual(wo!.submission);
    await db.update(workOrders).set({ submission: null }).where(eq(workOrders.id, ids.workOrder));
  });

  it("NOC melihat dan mengunggah foto WO di semua status seperti admin, tetapi tidak boleh menghapus (keputusan owner #50)", async () => {
    const file = { data: JPEG, name: "n.jpg", type: "image/jpeg" };
    const before = (await db.select({ status: workOrders.status }).from(workOrders).where(eq(workOrders.id, ids.workOrder)))[0]!.status;
    try {
      for (const status of ["draft", "in_progress", "submitted", "validated", "closed", "cancelled"] as const) {
        await db.update(workOrders).set({ status }).where(eq(workOrders.id, ids.workOrder));
        const res = await noc.upload({ ownerType: "work_order", ownerId: ids.workOrder, kind: "before", file });
        expect(res.status, status).toBe(201);
        const up = await j(res);
        const list = await j(noc.get(`/api/attachments?ownerType=work_order&ownerId=${ids.workOrder}`));
        expect(list.map((a: { id: string }) => a.id)).toContain(up.id);
        expect((await noc.get(`/api/attachments/${up.id}/file`)).status).toBe(200);
        expect((await noc.del(`/api/attachments/${up.id}`)).status).toBe(403);
        expect((await admin.del(`/api/attachments/${up.id}`)).status).toBe(204);
      }
    } finally {
      await db.update(workOrders).set({ status: before }).where(eq(workOrders.id, ids.workOrder));
    }
  });

  it("hanya admin; baris & file terhapus; tercatat di audit log", async () => {
    const up = await j(teknisi.upload({ ownerType: "rk", ownerId: ids.rk, kind: "power_reading", file: { data: JPEG, name: "r.jpg", type: "image/jpeg" } }));
    const [row] = await db.select().from(attachments).where(eq(attachments.id, up.id));
    const key = row!.storageKey!;

    expect((await teknisi.del(`/api/attachments/${up.id}`)).status).toBe(403);
    expect((await noc.del(`/api/attachments/${up.id}`)).status).toBe(403);
    const res = await admin.del(`/api/attachments/${up.id}`);
    expect(res.status).toBe(204);

    expect(await db.select().from(attachments).where(eq(attachments.id, up.id))).toEqual([]);
    await expect(readFile(diskPath(key))).rejects.toMatchObject({ code: "ENOENT" });
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "attachment"), eq(auditLogs.entityId, up.id)));
    expect(logs.map((l) => l.action).sort()).toEqual(["attachment.create", "attachment.delete"]);
    expect(logs.find((l) => l.action === "attachment.delete")?.actorLabel).toBe("Uji Lampiran admin");

    expect((await admin.get(`/api/attachments/${up.id}/file`)).status).toBe(404);
    expect((await admin.del(`/api/attachments/${up.id}`)).status).toBe(404);
  });

  it("link eksternal bisa dihapus admin", async () => {
    const [ext] = await db
      .insert(attachments)
      .values({ ownerType: "odp", ownerId: ids.odp, kind: "wo_location", externalUrl: "https://drive.google.com/open?id=CONTOH-456" })
      .returning();
    expect((await admin.del(`/api/attachments/${ext!.id}`)).status).toBe(204);
  });
});

describe("lampiran layanan (foto hasil migrasi spreadsheet)", () => {
  it("bisa didaftar, diunggah & dihapus admin; role mengikuti aturan lampiran pelanggan", async () => {
    const [ext] = await db
      .insert(attachments)
      .values({ ownerType: "subscription", ownerId: ids.subscription, kind: "cable_route", externalUrl: "https://drive.google.com/open?id=CONTOH-789" })
      .returning();
    const list = await kasir.get(`/api/attachments?ownerType=subscription&ownerId=${ids.subscription}`);
    expect(list.status).toBe(200);
    expect(await j(list)).toEqual([
      expect.objectContaining({ id: ext!.id, kind: "cable_route", source: "external", externalUrl: "https://drive.google.com/open?id=CONTOH-789" }),
    ]);
    expect((await sales.get(`/api/attachments?ownerType=subscription&ownerId=${ids.subscription}`)).status).toBe(403);

    const file = { data: JPEG, name: "speedtest.jpg", type: "image/jpeg" };
    expect((await teknisi.upload({ ownerType: "subscription", ownerId: ids.subscription, kind: "speedtest", file })).status).toBe(201);
    expect((await teknisi.upload({ ownerType: "subscription", ownerId: ids.subscription, kind: "ktp", file })).status).toBe(400);
    const missing = await teknisi.upload({ ownerType: "subscription", ownerId: ids.customer, kind: "speedtest", file });
    expect(missing.status).toBe(404);
    expect((await j(missing)).error).toBe("Layanan tidak ditemukan");

    expect((await teknisi.del(`/api/attachments/${ext!.id}`)).status).toBe(403);
    expect((await admin.del(`/api/attachments/${ext!.id}`)).status).toBe(204);
    expect(await db.select().from(attachments).where(eq(attachments.id, ext!.id))).toEqual([]);
  });
});

describe("lampiran: pemilik dihapus", () => {
  it("menghapus RK/ODP ikut menghapus lampiran, file, dan mencatatnya di audit log", async () => {
    const [rk1] = await db.select().from(rks).where(eq(rks.id, ids.rk));
    const [rk] = await db.insert(rks).values({ areaId: rk1!.areaId, rkNo: 2, code: "ABC 1.1.1.2" }).returning();
    const [odp] = await db.insert(odps).values({ code: "ABC 1.1.1.2.1" }).returning();
    const owners = [rk!.id, odp!.id];

    const attachmentIds: string[] = [];
    const keys: string[] = [];
    for (const [ownerType, ownerId] of [["rk", rk!.id], ["odp", odp!.id]] as const) {
      const up = await j(teknisi.upload({ ownerType, ownerId, kind: "install_far", file: { data: JPEG, name: "a.jpg", type: "image/jpeg" } }));
      const [row] = await db.select().from(attachments).where(eq(attachments.id, up.id));
      keys.push(row!.storageKey!);
      const [ext] = await db
        .insert(attachments)
        .values({ ownerType, ownerId, kind: "wo_location", externalUrl: "https://drive.google.com/open?id=CONTOH-789" })
        .returning();
      attachmentIds.push(up.id, ext!.id);
    }
    const otherBefore = await j(teknisi.get(`/api/attachments?ownerType=rk&ownerId=${ids.rk}`));

    expect((await admin.del(`/api/topology/odps/${odp!.id}`)).status).toBe(204);
    expect((await admin.del(`/api/topology/rks/${rk!.id}`)).status).toBe(204);

    expect(await db.select().from(attachments).where(inArray(attachments.ownerId, owners))).toEqual([]);
    for (const key of keys) await expect(readFile(diskPath(key))).rejects.toMatchObject({ code: "ENOENT" });
    const logs = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "attachment.delete"), inArray(auditLogs.entityId, attachmentIds)));
    expect(logs).toHaveLength(attachmentIds.length);

    // lampiran pemilik lain tidak tersentuh
    expect(await j(teknisi.get(`/api/attachments?ownerType=rk&ownerId=${ids.rk}`))).toEqual(otherBefore);
  });

  /** ODP uji baru tanpa port RK (cukup sebagai pemilik lampiran). */
  async function newOdp(code: string) {
    const [odp] = await db.insert(odps).values({ code }).returning();
    return odp!;
  }

  /** Tunggu sampai minimal `n` koneksi di database uji sedang menunggu lock milik koneksi lain. */
  async function waitForLockWaiters(n: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0",
      );
      if (rows[0]!.n >= n) return;
      if (Date.now() > deadline) throw new Error(`Timeout: hanya ${rows[0]!.n} dari ${n} koneksi yang menunggu lock`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it("ODP terhapus saat file upload sedang ditulis: upload 404, tanpa lampiran & file yatim", async () => {
    const odp = await newOdp("ABC 1.1.1.2.2");
    const filesBefore = await storedFiles();
    const realPut = storage.put.bind(storage);
    // Admin menghapus ODP tepat di antara cek pemilik dan insert lampiran
    const put = vi.spyOn(storage, "put").mockImplementation(async (data, meta) => {
      expect((await admin.del(`/api/topology/odps/${odp.id}`)).status).toBe(204);
      return realPut(data, meta);
    });
    try {
      const res = await teknisi.upload({ ownerType: "odp", ownerId: odp.id, kind: "install_far", file: { data: JPEG, name: "a.jpg", type: "image/jpeg" } });
      expect(put).toHaveBeenCalledOnce();
      expect(res.status).toBe(404);
      expect((await j(res)).error).toBe("ODP tidak ditemukan");
    } finally {
      put.mockRestore();
    }
    expect(await db.select().from(attachments).where(eq(attachments.ownerId, odp.id))).toEqual([]);
    expect(await storedFiles()).toEqual(filesBefore);
  });

  it("hapus ODP yang bersamaan dengan upload menunggu upload commit, lalu ikut menghapus lampiran barunya", async () => {
    const odp = await newOdp("ABC 1.1.1.2.3");
    const filesBefore = await storedFiles();
    // Tahan upload di tengah transaksinya: insert lampiran menunggu kunci tabel ini dilepas
    const blocker = await pool.connect();
    let upload: Promise<Response> | undefined;
    let removal: Promise<Response> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE attachments IN SHARE MODE");
      upload = teknisi.upload({ ownerType: "odp", ownerId: odp.id, kind: "install_far", file: { data: JPEG, name: "a.jpg", type: "image/jpeg" } });
      await waitForLockWaiters(1);
      removal = admin.del(`/api/topology/odps/${odp.id}`);
      await waitForLockWaiters(2);
      await blocker.query("COMMIT");

      const [up, del] = await Promise.all([upload, removal]);
      expect(up.status).toBe(201);
      expect(del.status).toBe(204);
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
      await Promise.allSettled([upload, removal]);
    }
    expect(await db.select().from(odps).where(eq(odps.id, odp.id))).toEqual([]);
    expect(await db.select().from(attachments).where(eq(attachments.ownerId, odp.id))).toEqual([]);
    expect(await storedFiles()).toEqual(filesBefore);
  });
});
