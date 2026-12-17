/**
 * Uji keputusan owner 17 Des 2026 (gelombang 6, paket tagihan): koreksi jatuh tempo (#53), alamat + logo kuitansi (#54),
 * paket layanan (#145) dan bawaan validator WO admin (#73). Data fiktif: "Pelanggan Contoh DD", kode TSTDD..., email @test.local.
 */
import { randomUUID } from "node:crypto";
import { addDays, DEFAULT_WORK_ORDER_SETTINGS, todayLocal } from "@omvi/core";
import { and, eq } from "@omvi/db";
import { auditLogs, customers, packages, payments, settings, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { storage } from "../src/lib/attachments";
import { loginAs, makeUser, ORIGIN, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const jany = (r: Response): Promise<any> => r.json();
const today = todayLocal();

let owner: Client;
let superAdmin: Client;
let admin: Client;
let kasir: Client;
let noc: Client;
let teknisi: Client;
let sales: Client;
let pkgId: string;
const CLIENTS = () => ({ admin, kasir, noc, teknisi, sales });

/** Login yang juga mengembalikan cookie (untuk unggah multipart, yang tidak lewat helper JSON). */
async function cookieFor(email: string, roles: Parameters<typeof makeUser>[1]): Promise<string> {
  const u = await makeUser(email, roles);
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: u.email, password: u.password }),
  });
  expect(res.status).toBe(200);
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

let ownerCookie = "";
let superCookie = "";
let adminCookie = "";

function upload(cookie: string, bytes: Uint8Array, name = "logo.png", type = "image/png") {
  const body = new FormData();
  body.append("file", new File([Buffer.from(bytes)], name, { type }));
  return app.request("/api/company/logo", { method: "PUT", headers: { cookie, origin: ORIGIN }, body });
}

/** PNG 1x1 valid (magic byte PNG + isi secukupnya). */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x1a, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0]);

let seq = 0;
async function makeSub(opts: { status?: "active" | "isolated" | "suspended" | "terminated" | "pending_install"; isFasum?: boolean; nextDueDate?: string | null } = {}) {
  seq += 1;
  const code = `TSTDD${String(seq).padStart(3, "0")}`;
  const [customer] = await db
    .insert(customers)
    .values({ code, name: `Pelanggan Contoh DD ${seq}`, phone: `62812000${String(5000 + seq)}`, address: `Jl. Contoh DD No. ${seq}` })
    .returning();
  const [sub] = await db
    .insert(subscriptions)
    .values({
      customerId: customer!.id,
      packageId: pkgId,
      status: opts.status ?? "active",
      isFasum: opts.isFasum ?? false,
      pppoeUsername: code,
      psbDate: addDays(today, -100),
      activatedAt: new Date(),
      isolatedSince: opts.status === "isolated" ? addDays(today, -3) : null,
      nextDueDate: opts.nextDueDate === undefined ? addDays(today, -4) : opts.nextDueDate,
    })
    .returning();
  return { customerId: customer!.id, subscriptionId: sub!.id, code };
}
const subRow = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
const dueDate = (id: string, body: unknown, client: Client = owner) => client(`/api/subscriptions/${id}/due-date`, { method: "POST", body });

beforeAll(async () => {
  owner = await loginAs("dd-owner@test.local", ["owner"]);
  superAdmin = await loginAs("dd-super@test.local", ["super_admin"]);
  admin = await loginAs("dd-admin@test.local", ["admin"]);
  kasir = await loginAs("dd-kasir@test.local", ["kasir"]);
  noc = await loginAs("dd-noc@test.local", ["noc"]);
  teknisi = await loginAs("dd-teknisi@test.local", ["teknisi"]);
  sales = await loginAs("dd-sales@test.local", ["sales"]);
  ownerCookie = await cookieFor("dd-owner2@test.local", ["owner"]);
  superCookie = await cookieFor("dd-super2@test.local", ["super_admin"]);
  adminCookie = await cookieFor("dd-admin2@test.local", ["admin"]);
  const [p] = await db.select({ id: packages.id }).from(packages).where(eq(packages.name, "15 Mbps"));
  pkgId = p!.id;
}, 120_000);

afterAll(async () => {
  await db.delete(settings).where(eq(settings.key, "company_logo"));
  await pool.end();
});

// ---------------------------------------------------------------------------
describe("#53 koreksi jatuh tempo", () => {
  it("hanya owner dan super admin; role lain ditolak 403 dan tidak ada yang berubah", async () => {
    const s = await makeSub();
    const next = addDays(today, 10);
    for (const [who, client] of Object.entries(CLIENTS())) {
      expect((await dueDate(s.subscriptionId, { nextDueDate: next, reason: "Koreksi uji" }, client)).status, who).toBe(403);
    }
    const anon = await app.request(`/api/subscriptions/${s.subscriptionId}/due-date`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ nextDueDate: next, reason: "Koreksi uji" }) });
    expect(anon.status).toBe(401);
    expect((await subRow(s.subscriptionId)).nextDueDate).toBe(addDays(today, -4));
  });

  it("owner mengoreksi layanan aktif: hanya tanggal berubah, tanpa pembayaran/kas, audit sebelum-sesudah + alasan", async () => {
    const s = await makeSub({ status: "active" });
    const next = addDays(today, 12);
    const before = await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId));
    const res = await dueDate(s.subscriptionId, { nextDueDate: next, reason: "  Salah input saat migrasi  " });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await jany(res);
    expect(body.nextDueDate).toBe(next);
    expect(JSON.stringify(body)).not.toContain("Enc");
    const row = await subRow(s.subscriptionId);
    expect(row).toMatchObject({ nextDueDate: next, status: "active" });
    expect(await db.select().from(payments).where(eq(payments.subscriptionId, s.subscriptionId))).toHaveLength(before.length);
    const [log] = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, s.subscriptionId), eq(auditLogs.action, "subscription.due_date_correction")));
    expect(log).toBeTruthy();
    expect(log!.before).toMatchObject({ nextDueDate: addDays(today, -4) });
    expect(log!.after).toMatchObject({ nextDueDate: next, reason: "Salah input saat migrasi" });
  });

  it("super admin boleh; layanan terisolir boleh dan status isolir TIDAK berubah otomatis", async () => {
    const s = await makeSub({ status: "isolated" });
    const next = addDays(today, 20);
    const res = await dueDate(s.subscriptionId, { nextDueDate: next, reason: "Pelanggan sudah bayar tunai" }, superAdmin);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await subRow(s.subscriptionId)).toMatchObject({ status: "isolated", nextDueDate: next });
  });

  it("validasi: alasan wajib (min 5), tanggal valid, ID valid", async () => {
    const s = await makeSub();
    const next = addDays(today, 5);
    expect((await dueDate(s.subscriptionId, { nextDueDate: next })).status).toBe(400);
    expect((await dueDate(s.subscriptionId, { nextDueDate: next, reason: "abc" })).status).toBe(400);
    expect((await dueDate(s.subscriptionId, { nextDueDate: next, reason: "     " })).status).toBe(400);
    expect((await dueDate(s.subscriptionId, { reason: "Koreksi uji" })).status).toBe(400);
    expect((await dueDate(s.subscriptionId, { nextDueDate: "2026-13-45", reason: "Koreksi uji" })).status).toBe(400);
    expect((await dueDate(s.subscriptionId, { nextDueDate: "besok", reason: "Koreksi uji" })).status).toBe(400);
    expect((await dueDate("bukan-uuid", { nextDueDate: next, reason: "Koreksi uji" })).status).toBe(400);
    expect((await subRow(s.subscriptionId)).nextDueDate).toBe(addDays(today, -4));
  });

  it("404 layanan tidak ada; 409 untuk fasum, status lain, tanggal sama, dan di luar batas wajar", async () => {
    expect((await dueDate(randomUUID(), { nextDueDate: addDays(today, 5), reason: "Koreksi uji" })).status).toBe(404);
    for (const status of ["suspended", "terminated", "pending_install"] as const) {
      const s = await makeSub({ status, nextDueDate: status === "pending_install" ? null : addDays(today, -4) });
      expect((await dueDate(s.subscriptionId, { nextDueDate: addDays(today, 5), reason: "Koreksi uji" })).status, status).toBe(409);
    }
    const fasum = await makeSub({ isFasum: true, nextDueDate: null });
    expect((await dueDate(fasum.subscriptionId, { nextDueDate: addDays(today, 5), reason: "Koreksi uji" })).status).toBe(409);
    const s = await makeSub();
    const same = await dueDate(s.subscriptionId, { nextDueDate: addDays(today, -4), reason: "Koreksi uji" });
    expect(same.status).toBe(409);
    expect((await j(same)).error).toContain("sama");
    expect((await dueDate(s.subscriptionId, { nextDueDate: addDays(today, 800), reason: "Koreksi uji" })).status).toBe(409);
    expect((await dueDate(s.subscriptionId, { nextDueDate: addDays(today, -1200), reason: "Koreksi uji" })).status).toBe(409);
    expect((await subRow(s.subscriptionId)).nextDueDate).toBe(addDays(today, -4));
  });
});

// ---------------------------------------------------------------------------
describe("#54 alamat perusahaan di pengaturan", () => {
  it("alamat disimpan (dipangkas), maksimal 300 karakter, dan tampil di GET pengaturan", async () => {
    const cur = (await j(owner("/api/settings"))).company;
    const ok = await owner("/api/settings/company", { method: "PUT", body: { ...cur, address: "  Jl. Contoh No. 1, Jakarta  " } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((await jany(ok)).address).toBe("Jl. Contoh No. 1, Jakarta");
    expect((await j(owner("/api/settings"))).company.address).toBe("Jl. Contoh No. 1, Jakarta");
    const long = await owner("/api/settings/company", { method: "PUT", body: { ...cur, address: "x".repeat(301) } });
    expect(long.status).toBe(400);
    expect((await owner("/api/settings/company", { method: "PUT", body: { ...cur, address: "x".repeat(300) } })).status).toBe(200);
    // Tanpa alamat tetap sah (pengaturan lama)
    expect((await owner("/api/settings/company", { method: "PUT", body: { name: cur.name, bankInfo: cur.bankInfo ?? "", phone: cur.phone ?? "", adminWhatsapp: "" } })).status).toBe(200);
    // Admin tidak boleh mengubah kartu Perusahaan
    expect((await admin("/api/settings/company", { method: "PUT", body: { ...cur, address: "Jl. Lain" } })).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
describe("#54 logo perusahaan", () => {
  it("belum ada logo: info kosong, GET gambar 404; semua pegawai boleh membaca info", async () => {
    await db.delete(settings).where(eq(settings.key, "company_logo"));
    for (const [who, client] of [["owner", owner], ...Object.entries(CLIENTS())] as [string, Client][]) {
      const info = await client("/api/company/logo/info");
      expect(info.status, who).toBe(200);
      expect(await jany(info)).toMatchObject({ hasLogo: false, url: null });
      expect((await client("/api/company/logo")).status, who).toBe(404);
    }
    expect((await app.request("/api/company/logo", { headers: { origin: ORIGIN } })).status).toBe(401);
  });

  it("hanya owner/super admin yang boleh unggah dan hapus; admin & lainnya 403", async () => {
    expect((await upload(adminCookie, PNG)).status).toBe(403);
    for (const client of Object.values(CLIENTS())) expect((await client("/api/company/logo", { method: "DELETE" })).status).toBe(403);
    expect((await owner("/api/company/logo", { method: "DELETE" })).status).toBe(404);
  });

  it("unggah PNG: tersimpan, bisa dibaca semua pegawai dengan header aman, tidak muncul di GET /api/settings", async () => {
    const res = await upload(ownerCookie, PNG);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = await jany(res);
    expect(body).toMatchObject({ hasLogo: true, mimeType: "image/png", sizeBytes: PNG.byteLength });
    expect(body.url).toMatch(/^\/api\/company\/logo\?v=\d+$/);

    for (const [who, client] of [["owner", owner], ["superAdmin", superAdmin], ...Object.entries(CLIENTS())] as [string, Client][]) {
      const img = await client("/api/company/logo");
      expect(img.status, who).toBe(200);
      expect(img.headers.get("content-type")).toBe("image/png");
      expect(img.headers.get("x-content-type-options")).toBe("nosniff");
      expect(img.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(new Uint8Array(await img.arrayBuffer())).toEqual(PNG);
    }
    const all = await j(owner("/api/settings"));
    expect(all.company_logo).toBeUndefined();
    // Kunci khusus ini tidak bisa diisi lewat PUT /api/settings
    expect((await owner("/api/settings/company_logo", { method: "PUT", body: { storageKey: "2026-01/x.png" } })).status).toBe(400);
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.action, "company.logo_update"));
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain("storageKey");
  });

  it("mengganti logo (super admin, JPEG): berkas lama dihapus dari penyimpanan, versi URL berubah", async () => {
    const [meta] = await db.select().from(settings).where(eq(settings.key, "company_logo"));
    const oldKey = (meta!.value as { storageKey: string }).storageKey;
    expect(await storage.stream(oldKey)).not.toBeNull();
    const first = await j(owner("/api/company/logo/info"));
    await new Promise((r) => setTimeout(r, 15));
    const res = await upload(superCookie, JPEG, "logo.jpg", "image/jpeg");
    expect(res.status, await res.clone().text()).toBe(200);
    const next = await j(owner("/api/company/logo/info"));
    expect(next).toMatchObject({ hasLogo: true, mimeType: "image/jpeg" });
    expect(next.url).not.toBe(first.url);
    expect(await storage.stream(oldKey)).toBeNull();
    const img = await owner("/api/company/logo");
    expect(img.headers.get("content-type")).toBe("image/jpeg");
  });

  it("WebP diterima; jenis ditentukan dari isi file, bukan nama atau Content-Type", async () => {
    const res = await upload(ownerCookie, WEBP, "apa-saja.bin", "application/octet-stream");
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await jany(res)).toMatchObject({ mimeType: "image/webp" });
  });

  it("menolak SVG, GIF, PDF, HEIC, file kosong, penyamaran ekstensi, dan > 512 KB", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect((await upload(ownerCookie, svg, "logo.png", "image/png")).status).toBe(415);
    expect((await upload(ownerCookie, new TextEncoder().encode("GIF89a..."), "logo.gif", "image/gif")).status).toBe(415);
    expect((await upload(ownerCookie, new TextEncoder().encode("%PDF-1.4 contoh"), "logo.pdf", "application/pdf")).status).toBe(415);
    const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63]);
    expect((await upload(ownerCookie, heic, "logo.heic", "image/heic")).status).toBe(415);
    expect((await upload(ownerCookie, new Uint8Array(0))).status).toBe(400);
    const big = new Uint8Array(512 * 1024 + 1);
    big.set(PNG);
    expect((await upload(ownerCookie, big)).status).toBe(413);
    // tepat di batas diterima
    const edge = new Uint8Array(512 * 1024);
    edge.set(PNG);
    expect((await upload(ownerCookie, edge)).status).toBe(200);
    // tanpa field file
    const empty = await app.request("/api/company/logo", { method: "PUT", headers: { cookie: ownerCookie, origin: ORIGIN }, body: new FormData() });
    expect(empty.status).toBe(400);
    // JSON biasa ditolak
    expect((await owner("/api/company/logo", { method: "PUT", body: {} })).status).toBe(400);
  });

  it("origin lain ditolak (CSRF) pada unggah", async () => {
    const body = new FormData();
    body.append("file", new File([Buffer.from(PNG)], "logo.png", { type: "image/png" }));
    const res = await app.request("/api/company/logo", { method: "PUT", headers: { cookie: ownerCookie, origin: "https://situs-lain.example" }, body });
    expect(res.status).toBe(403);
  });

  it("detail pembayaran memuat alamat dan alamat logo untuk kuitansi; hapus logo membuatnya null", async () => {
    const s = await makeSub({ status: "active", nextDueDate: addDays(today, 3) });
    const cur = (await j(owner("/api/settings"))).company;
    await owner("/api/settings/company", { method: "PUT", body: { ...cur, address: "Jl. Kuitansi Contoh No. 7" } });
    const paid = await kasir("/api/payments", { method: "POST", body: { subscriptionId: s.subscriptionId, method: "cash" }, headers: { "idempotency-key": randomUUID() } });
    expect(paid.status, await paid.clone().text()).toBe(201);
    const id = (await jany(paid)).payment.id as string;

    let detail = await j(admin(`/api/payments/${id}`));
    expect(detail.company.address).toBe("Jl. Kuitansi Contoh No. 7");
    expect(detail.company.logoUrl).toMatch(/^\/api\/company\/logo\?v=\d+$/);
    // Kasir (yang mencetak kuitansi) bisa mengambil gambar lewat alamat yang sama
    const img = await kasir(detail.company.logoUrl);
    expect(img.status).toBe(200);

    expect((await superAdmin("/api/company/logo", { method: "DELETE" })).status).toBe(200);
    detail = await j(admin(`/api/payments/${id}`));
    expect(detail.company.logoUrl).toBeNull();
    expect((await kasir("/api/company/logo")).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
describe("#145 paket layanan (API /api/packages)", () => {
  let created = "";
  it("admin menambah, mengubah, dan menonaktifkan paket; kasir/noc/teknisi/sales hanya membaca", async () => {
    const name = `Paket Uji ${Date.now() % 100000}`;
    const res = await admin("/api/packages", { method: "POST", body: { name, speedMbps: 77, price: 123_000, mikrotikProfile: "PROFIL-UJI" } });
    expect(res.status, await res.clone().text()).toBe(201);
    const pkg = await jany(res);
    created = pkg.id;
    expect(pkg).toMatchObject({ name, speedMbps: 77, price: 123_000, mikrotikProfile: "PROFIL-UJI", active: true });

    for (const [who, client] of Object.entries({ kasir, noc, teknisi, sales })) {
      expect((await client("/api/packages")).status, who).toBe(200);
      expect((await client("/api/packages", { method: "POST", body: { name: "X", speedMbps: 1, price: 0, mikrotikProfile: "X" } })).status, who).toBe(403);
      expect((await client(`/api/packages/${created}`, { method: "PATCH", body: { price: 1 } })).status, who).toBe(403);
    }
    const patched = await admin(`/api/packages/${created}`, { method: "PATCH", body: { price: 130_000, active: false } });
    expect(patched.status).toBe(200);
    expect(await jany(patched)).toMatchObject({ price: 130_000, active: false, name, mikrotikProfile: "PROFIL-UJI" });
    // PATCH sebagian tidak mengaktifkan kembali paket nonaktif
    const again = await admin(`/api/packages/${created}`, { method: "PATCH", body: { speedMbps: 78 } });
    expect(await jany(again)).toMatchObject({ speedMbps: 78, active: false });
  });

  it("validasi: profil MikroTik kosong ditolak; nama kembar ditolak dengan pesan ramah", async () => {
    const bad = await admin("/api/packages", { method: "POST", body: { name: "Paket Tanpa Profil", speedMbps: 10, price: 1000, mikrotikProfile: "   " } });
    expect(bad.status).toBe(400);
    expect(((await jany(bad)).issues as { path: string }[]).map((i) => i.path)).toContain("mikrotikProfile");
    expect((await admin("/api/packages", { method: "POST", body: { name: "", speedMbps: 10, price: 1000, mikrotikProfile: "A" } })).status).toBe(400);
    expect((await admin("/api/packages", { method: "POST", body: { name: "Z", speedMbps: 0, price: 1000, mikrotikProfile: "A" } })).status).toBe(400);
    expect((await admin("/api/packages", { method: "POST", body: { name: "Z", speedMbps: 10, price: -1, mikrotikProfile: "A" } })).status).toBe(400);
    expect((await admin(`/api/packages/${created}`, { method: "PATCH", body: { mikrotikProfile: "" } })).status).toBe(400);
    const [existing] = await db.select({ name: packages.name }).from(packages).where(eq(packages.id, created));
    const dup = await admin("/api/packages", { method: "POST", body: { name: existing!.name, speedMbps: 10, price: 1000, mikrotikProfile: "A" } });
    expect(dup.status).toBe(409);
    expect((await jany(dup)).error).toContain("Nama paket sudah dipakai");
    expect((await admin(`/api/packages/${randomUUID()}`, { method: "PATCH", body: { price: 1 } })).status).toBe(404);
  });

  it("perubahan paket tercatat di audit", async () => {
    const logs = await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, created), eq(auditLogs.entityType, "package")));
    expect(logs.map((l) => l.action).sort()).toEqual(["package.create", "package.update", "package.update"]);
    await db.delete(packages).where(eq(packages.id, created));
  });
});

// ---------------------------------------------------------------------------
describe("#73 admin boleh memvalidasi WO secara bawaan", () => {
  it("bawaan skema dan seed menyertakan admin; pengaturan tersimpan tidak diubah sendiri", async () => {
    expect(DEFAULT_WORK_ORDER_SETTINGS.validatorRoles).toEqual(["super_admin", "admin"]);
    const wo = (await j(owner("/api/settings"))).work_orders;
    expect(wo.validatorRoles).toEqual(expect.arrayContaining(["super_admin", "admin"]));
    // Pengaturan lama yang hanya super admin tetap dihormati (tidak ditimpa bawaan baru)
    const put = await owner("/api/settings/work_orders", { method: "PUT", body: { technicianGroupKey: wo.technicianGroupKey, dispatchOnAssign: wo.dispatchOnAssign, validatorRoles: ["super_admin"] } });
    expect(put.status).toBe(200);
    expect((await j(owner("/api/settings"))).work_orders.validatorRoles).toEqual(["super_admin"]);
    // Tanpa validatorRoles pada PUT, bawaan baru berlaku untuk penyimpanan berikutnya
    const noRoles = await owner("/api/settings/work_orders", { method: "PUT", body: { technicianGroupKey: wo.technicianGroupKey, dispatchOnAssign: wo.dispatchOnAssign } });
    expect(noRoles.status).toBe(200);
    expect((await jany(noRoles)).validatorRoles).toEqual(["super_admin", "admin"]);
  });
});

