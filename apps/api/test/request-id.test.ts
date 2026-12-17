/** ID permintaan: header respons, ID masuk dari proxy, penyamaran path di log, dan ID di respons 500. */
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { pool } from "../src/db";
import { errorHandler } from "../src/lib/errors";
import { formatAccessLog, formatAccessLogDev, redactPath, resolveRequestId } from "../src/lib/request-log";
import { requestId } from "../src/middleware/request-id";

afterAll(async () => {
  await pool.end();
});

describe("resolveRequestId", () => {
  it("memakai ID masuk yang aman, selain itu membuat ID baru 16 hex", () => {
    expect(resolveRequestId("3f2b9c1e-aaaa-bbbb-cccc-0123456789ab")).toBe("3f2b9c1e-aaaa-bbbb-cccc-0123456789ab");
    for (const bad of [undefined, null, "", "pendek", "ada spasi di sini", "x".repeat(65), "a\nb-injeksi-log", '{"x":1}-ABCDEFGH']) {
      expect(resolveRequestId(bad)).toMatch(/^[0-9a-f]{16}$/);
    }
    expect(resolveRequestId(undefined)).not.toBe(resolveRequestId(undefined));
  });
});

describe("log akses", () => {
  it("redactPath membuang query dan menyamarkan segmen panjang selain UUID", () => {
    expect(redactPath("/api/customers?q=Budi&page=2")).toBe("/api/customers");
    expect(redactPath("/api/customers/3f2b9c1e-1111-4222-8333-0123456789ab")).toBe("/api/customers/3f2b9c1e-1111-4222-8333-0123456789ab");
    expect(redactPath("/api/portal/login/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789")).toBe("/api/portal/login/:rahasia");
    expect(redactPath("/api/noc/summary")).toBe("/api/noc/summary");
  });

  it("formatAccessLog: satu baris JSON dengan level menurut status; tanpa query & tanpa isi", () => {
    const at = new Date("2026-12-15T03:00:00Z");
    const line = formatAccessLog({ requestId: "abc12345", method: "GET", path: "/api/customers?q=rahasia", status: 503, ms: 12.4, userId: "u1" }, at);
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ t: "2026-12-15T03:00:00.000Z", level: "error", id: "abc12345", method: "GET", path: "/api/customers", status: 503, ms: 12, user: "u1" });
    expect(JSON.parse(formatAccessLog({ requestId: "i", method: "POST", path: "/x", status: 404, ms: 1 }, at)).level).toBe("warn");
    expect(JSON.parse(formatAccessLog({ requestId: "i", method: "GET", path: "/x", status: 200, ms: 1 }, at))).not.toHaveProperty("user");
    expect(formatAccessLogDev({ requestId: "abc", method: "GET", path: "/a?b=1", status: 200, ms: 3.2 })).toBe("GET /a 200 3ms [abc]");
  });
});

describe("middleware requestId", () => {
  it("setiap respons API membawa X-Request-Id (juga 401), dan ID dari proxy dipakai bila aman", async () => {
    const r1 = await app.request("/api/health");
    expect(r1.headers.get("x-request-id")).toMatch(/^[0-9a-f]{16}$/);
    const r2 = await app.request("/api/customers");
    expect(r2.status).toBe(401);
    expect(r2.headers.get("x-request-id")).toMatch(/^[0-9a-f]{16}$/);
    const fromProxy = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";
    const r3 = await app.request("/api/health", { headers: { "x-request-id": fromProxy } });
    expect(r3.headers.get("x-request-id")).toBe(fromProxy);
    const r4 = await app.request("/api/health", { headers: { "x-request-id": "bad id\twith space" } });
    expect(r4.headers.get("x-request-id")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("galat tak terduga: respons 500 memuat requestId yang sama dengan header, tanpa membocorkan pesan galat", async () => {
    const t = new Hono()
      .use("*", requestId)
      .get("/boom", () => {
        throw new Error("rahasia internal: password=hunter2");
      });
    t.onError(errorHandler);
    const quiet = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const res = await t.request("/boom", { headers: { "x-request-id": "req-uji-12345678" } });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toEqual({ error: "Terjadi kesalahan pada server", requestId: "req-uji-12345678" });
      expect(res.headers.get("x-request-id")).toBe("req-uji-12345678");
      expect(JSON.stringify(body)).not.toContain("hunter2");
      // Log server memuat ID itu (untuk dicari dari laporan pengguna)
      expect(String(logged[0]?.[0])).toContain("[req req-uji-12345678]");
    } finally {
      console.error = quiet;
    }
  });
});
