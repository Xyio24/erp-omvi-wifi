import { describe, expect, it } from "vitest";
import { classifyRequest, isCacheableResponse, precacheList } from "./sw-policy";

const ORIGIN = "https://erp.example.test";
const req = (path: string, init: { method?: string; mode?: string; origin?: string } = {}) =>
  classifyRequest({ method: init.method ?? "GET", url: `${init.origin ?? ORIGIN}${path}`, origin: ORIGIN, mode: init.mode });
const WO_ID = "11111111-1111-4111-8111-111111111111";

describe("kebijakan cache service worker", () => {
  it("data teknisi: network-first", () => {
    expect(req("/api/work-orders?mine=1&status=assigned")).toBe("api");
    expect(req(`/api/work-orders/${WO_ID}`)).toBe("api");
    expect(req("/api/work-orders/options")).toBe("api");
    expect(req(`/api/attachments?ownerType=work_order&ownerId=${WO_ID}`)).toBe("api");
    expect(req("/api/attachments/limits")).toBe("api");
  });

  it("TIDAK pernah menyimpan sesi/login, identitas, dan isi lampiran (KTP)", () => {
    expect(req("/api/auth/get-session")).toBe("bypass");
    expect(req("/api/auth/sign-in/email")).toBe("bypass");
    expect(req("/api/me")).toBe("bypass");
    expect(req(`/api/attachments/${WO_ID}/file`)).toBe("bypass");
    expect(req(`/api/attachments?ownerType=customer&ownerId=${WO_ID}`)).toBe("bypass");
  });

  it("data lain (pelanggan, pembayaran, pengaturan, ...) tidak di-cache", () => {
    for (const p of ["/api/customers", `/api/customers/${WO_ID}`, "/api/payments", "/api/settings", "/api/staff", "/api/work-orders/board"]) {
      expect(req(p), p).toBe("bypass");
    }
  });

  it("hanya GET; POST/PATCH/DELETE selalu langsung ke jaringan", () => {
    expect(req(`/api/work-orders/${WO_ID}/submit`, { method: "POST" })).toBe("bypass");
    expect(req(`/api/work-orders/${WO_ID}`, { method: "PATCH" })).toBe("bypass");
    expect(req("/api/attachments", { method: "POST" })).toBe("bypass");
  });

  it("origin lain & URL rusak tidak disentuh", () => {
    expect(req("/api/work-orders", { origin: "https://lain.example.test" })).toBe("bypass");
    expect(classifyRequest({ method: "GET", url: "bukan-url", origin: ORIGIN })).toBe("bypass");
  });

  it("navigasi -> app shell; aset statis -> cache-first; sw.js tidak di-cache", () => {
    expect(req("/teknisi", { mode: "navigate" })).toBe("navigate");
    expect(req("/teknisi/wo/abc", { mode: "navigate" })).toBe("navigate");
    expect(req("/assets/index-abc123.js")).toBe("static");
    expect(req("/icon-192.png")).toBe("static");
    expect(req("/manifest.webmanifest")).toBe("static");
    expect(req("/sw.js")).toBe("bypass");
    // Worker portal pelanggan berdiri sendiri: tidak lewat cache aplikasi teknisi
    expect(req("/portal-sw.js")).toBe("bypass");
    expect(req("/api/work-orders", { mode: "navigate" })).toBe("api");
  });

  it("respons no-store, error, atau bercookie tidak boleh disimpan", () => {
    const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
    expect(isCacheableResponse({ status: 200, headers: h({}) })).toBe(true);
    expect(isCacheableResponse({ status: 200, headers: h({ "cache-control": "private, max-age=60" }) })).toBe(true);
    expect(isCacheableResponse({ status: 200, headers: h({ "cache-control": "private, no-store" }) })).toBe(false);
    expect(isCacheableResponse({ status: 200, headers: h({ "cache-control": "No-Store" }) })).toBe(false);
    expect(isCacheableResponse({ status: 200, headers: h({ "set-cookie": "a=b" }) })).toBe(false);
    expect(isCacheableResponse({ status: 401, headers: h({}) })).toBe(false);
    expect(isCacheableResponse({ status: 500, headers: h({}) })).toBe(false);
  });

  it("daftar precache: tanpa sourcemap/sw/chunk desktop berat, selalu memuat index.html", () => {
    const list = precacheList(["index.html", "sw.js", "assets/index-a.js", "assets/index-a.js.map", "assets/nodes-b.js", "assets/maplibre-gl-worker-c.mjs", "assets/finance-d.js", "assets/form-e.js", "icon-192.png", "manifest.webmanifest"]);
    expect(list).toEqual(["/assets/form-e.js", "/assets/index-a.js", "/icon-192.png", "/index.html", "/manifest.webmanifest"]);
    expect(precacheList(["assets/x.js"])).toContain("/index.html");
  });

  it("chunk Impor Data (hanya owner dan super admin) tidak di-precache untuk teknisi, dan API-nya tidak pernah di-cache", () => {
    expect(precacheList(["index.html", "assets/impor-data-a1b2c3.js", "assets/impor-data-a1b2c3.js.map", "assets/index-a.js"])).toEqual(["/assets/index-a.js", "/index.html"]);
    const origin = "https://erp.example.test";
    for (const path of ["/api/sheet-import/state", "/api/sheet-import/runs/00000000-0000-4000-8000-000000000000/report"]) {
      expect(classifyRequest({ method: "GET", url: `${origin}${path}`, origin })).toBe("bypass");
    }
  });

  it("daftar precache tidak memuat service worker portal pelanggan", () => {
    expect(precacheList(["index.html", "sw.js", "portal-sw.js", "portal.webmanifest", "assets/portal-a.js"])).toEqual(["/assets/portal-a.js", "/index.html", "/portal.webmanifest"]);
  });
});
