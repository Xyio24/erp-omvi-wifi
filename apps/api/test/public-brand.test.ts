/**
 * Merek publik (/api/public/brand dan /api/public/company/logo): nama perusahaan + logo untuk layar login dan
 * halaman isolir. Tanpa sesi, boleh di-cache (di luar no-store route publik lain), dibatasi laju per IP.
 * Data fiktif; logo dibuat langsung lewat storage + baris settings "company_logo" (unggah ada di billing-decisions.test.ts).
 */
import { COMPANY_LOGO_SETTING_KEY } from "@omvi/core";
import { eq } from "@omvi/db";
import { settings } from "@omvi/db/schema";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { storage } from "../src/lib/attachments";
import { MemoryRateLimitStore, setRateLimitStore } from "../src/lib/rate-limit";
import { BRAND_LIMITS } from "../src/routes/public-brand";
import { loginAs, peer, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const get = (path: string, from?: string, headers: Record<string, string> = {}) => app.request(path, { headers }, from ? peer(from) : undefined);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

let owner: Client;
let originalCompany: object;
let originalLogo: unknown;
const storedKeys: string[] = [];

/** Pasang logo uji (berkas di storage + metadata), seperti hasil PUT /api/company/logo. */
async function installLogo(bytes: Uint8Array, mimeType: string, ext: "png" | "jpg") {
  const stored = await storage.put(bytes, { ext, contentType: mimeType });
  storedKeys.push(stored.key);
  const value = { storageKey: stored.key, mimeType, sizeBytes: stored.size };
  await db
    .insert(settings)
    .values({ key: COMPANY_LOGO_SETTING_KEY, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  return value;
}
const removeLogo = () => db.delete(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY));

beforeAll(async () => {
  owner = await loginAs("brand-owner@test.local", ["owner"]);
  originalCompany = (await j(owner("/api/settings"))).company as object;
  const [row] = await db.select().from(settings).where(eq(settings.key, COMPANY_LOGO_SETTING_KEY));
  originalLogo = row?.value;
  await removeLogo();
});

afterAll(async () => {
  await owner("/api/settings/company", { method: "PUT", body: originalCompany });
  await removeLogo();
  if (originalLogo) await db.insert(settings).values({ key: COMPANY_LOGO_SETTING_KEY, value: originalLogo });
  for (const key of storedKeys) await storage.delete(key).catch(() => undefined);
  await pool.end();
});

beforeEach(() => setRateLimitStore(new MemoryRateLimitStore()));

describe("GET /api/public/brand", () => {
  it("tanpa sesi: hanya companyName dan logoUrl; belum ada logo = null; cache publik 5 menit", async () => {
    await removeLogo();
    const res = await get("/api/public/brand", "203.0.113.30");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const body: any = await res.json();
    expect(Object.keys(body).sort()).toEqual(["companyName", "logoUrl"]);
    expect(typeof body.companyName).toBe("string");
    expect(body.companyName.length).toBeGreaterThan(0);
    expect(body.logoUrl).toBeNull();
  });

  it("nama perusahaan mengikuti pengaturan Perusahaan; data lain di pengaturan itu tidak ikut keluar", async () => {
    const put = await owner("/api/settings/company", {
      method: "PUT",
      body: { ...originalCompany, name: "Jaringan Contoh", phone: "0812-0000-9999", bankInfo: "Rekening Uji 000", adminWhatsapp: "628120000999" },
    });
    expect(put.status).toBe(200);
    const text = await (await get("/api/public/brand")).text();
    expect(JSON.parse(text).companyName).toBe("Jaringan Contoh");
    expect(text).not.toMatch(/0812|Rekening|628120000999/);
  });

  it("logo diunggah: logoUrl berisi versi (?v=angka) dan alamatnya bisa diambil tanpa sesi", async () => {
    await installLogo(PNG, "image/png", "png");
    const body = await j(get("/api/public/brand"));
    expect(body.logoUrl).toMatch(/^\/api\/public\/company\/logo\?v=\d+$/);
    expect((await get(body.logoUrl)).status).toBe(200);
  });

  it("terjangkau dari listener isolir (:8082): peer pelanggan dan alamat Caddy", async () => {
    expect((await get("/api/public/brand", "198.51.100.7")).status).toBe(200);
    expect((await get("/api/public/brand", "127.0.0.1", { "x-omvi-isolir-peer": "198.51.100.7" })).status).toBe(200);
    expect((await get("/api/public/company/logo", "198.51.100.7")).status).toBe(200);
  });

  it("dibatasi laju per IP klien (429 + Retry-After); IP lain tidak terpengaruh", async () => {
    for (let i = 0; i < BRAND_LIMITS.brand.limit; i++) expect((await get("/api/public/brand", "203.0.113.31")).status).toBe(200);
    const blocked = await get("/api/public/brand", "203.0.113.31");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get("/api/public/brand", "203.0.113.32")).status).toBe(200);
  });

  it("route publik lain tetap no-store (middleware-nya tidak berubah)", async () => {
    expect((await get("/api/public/isolir", "203.0.113.30")).headers.get("cache-control")).toBe("no-store");
    expect((await get("/api/public/brand", "203.0.113.30")).headers.get("cache-control")).toBe("public, max-age=300");
  });
});

describe("GET /api/public/company/logo", () => {
  it("belum ada logo: 404", async () => {
    await removeLogo();
    const res = await get("/api/public/company/logo", "203.0.113.30");
    expect(res.status).toBe(404);
    expect((await get("/api/public/brand")).status).toBe(200);
  });

  it("mengalirkan berkas dengan jenis dari isi berkas, ETag, cache publik 5 menit, dan header aman", async () => {
    await installLogo(PNG, "image/png", "png");
    const res = await get("/api/public/company/logo", "203.0.113.30");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("etag")).toMatch(/^"logo-\d+-\d+"$/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-length")).toBe(String(PNG.length));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it("If-None-Match yang cocok dijawab 304 tanpa isi; logo diganti = ETag dan Content-Type berubah", async () => {
    await installLogo(PNG, "image/png", "png");
    const first = await get("/api/public/company/logo");
    const etag = first.headers.get("etag")!;
    await first.arrayBuffer();
    const cached = await get("/api/public/company/logo", undefined, { "if-none-match": etag });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    expect(cached.headers.get("etag")).toBe(etag);
    expect(cached.headers.get("cache-control")).toBe("public, max-age=300");
    expect((await get("/api/public/company/logo", undefined, { "if-none-match": `W/${etag}, "lain"` })).status).toBe(304);
    expect((await get("/api/public/company/logo", undefined, { "if-none-match": '"lain"' })).status).toBe(200);

    await installLogo(JPEG, "image/jpeg", "jpg");
    const next = await get("/api/public/company/logo", undefined, { "if-none-match": etag });
    expect(next.status).toBe(200);
    expect(next.headers.get("content-type")).toBe("image/jpeg");
    expect(next.headers.get("etag")).not.toBe(etag);
    await next.arrayBuffer();
  });

  it("HEAD tanpa isi; berkas hilang dari penyimpanan = 404; logo dihapus = 404", async () => {
    const value = await installLogo(PNG, "image/png", "png");
    const head = await app.request("/api/public/company/logo", { method: "HEAD" }, peer("203.0.113.30"));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("image/png");
    expect(await head.text()).toBe("");

    await storage.delete(value.storageKey);
    expect((await get("/api/public/company/logo", "203.0.113.30")).status).toBe(404);

    await installLogo(PNG, "image/png", "png");
    expect((await owner("/api/company/logo", { method: "DELETE" })).status).toBe(200);
    expect((await get("/api/public/company/logo", "203.0.113.30")).status).toBe(404);
    expect((await j(get("/api/public/brand"))).logoUrl).toBeNull();
  });

  it("dibatasi laju per IP klien", async () => {
    await installLogo(PNG, "image/png", "png");
    for (let i = 0; i < BRAND_LIMITS.logo.limit; i++) {
      const ok = await get("/api/public/company/logo", "203.0.113.33");
      expect(ok.status).toBe(200);
      await ok.arrayBuffer();
    }
    expect((await get("/api/public/company/logo", "203.0.113.33")).status).toBe(429);
    expect((await get("/api/public/company/logo", "203.0.113.34")).status).toBe(200);
  });
});
