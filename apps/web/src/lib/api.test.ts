import { afterEach, describe, expect, it } from "vitest";
import { api, ApiError, errorMessage, isForbidden, NETWORK_ERROR_MESSAGE, shouldRetryQuery } from "./api";

describe("shouldRetryQuery", () => {
  it("galat 4xx (403 tanpa akses, 404, 400, 401) tidak diulang: pesan langsung tampil, bukan 'Memuat data' berlama-lama", () => {
    for (const status of [400, 401, 403, 404, 409, 422]) {
      expect(shouldRetryQuery(0, new ApiError("x", status))).toBe(false);
    }
  });

  it("galat 5xx dan gangguan jaringan diulang maksimal 2 kali", () => {
    expect(shouldRetryQuery(0, new ApiError("x", 500))).toBe(true);
    expect(shouldRetryQuery(1, new TypeError("Failed to fetch"))).toBe(true);
    expect(shouldRetryQuery(2, new ApiError("x", 503))).toBe(false);
  });
});

describe("errorMessage", () => {
  it("kegagalan jaringan (TypeError 'Failed to fetch') tampil dalam bahasa Indonesia", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toBe(NETWORK_ERROR_MESSAGE);
    expect(errorMessage(new TypeError("NetworkError when attempting to fetch resource."))).not.toMatch(/fetch/i);
  });

  it("galat server memakai pesan dan detail validasinya; galat lain apa adanya", () => {
    expect(errorMessage(new ApiError("Data tidak valid", 400, [{ path: "name", message: "wajib diisi" }]))).toBe("Data tidak valid: name – wajib diisi");
    expect(errorMessage(new Error("Pesan khusus"))).toBe("Pesan khusus");
    expect(errorMessage("x")).toBe("Terjadi kesalahan");
  });
});

describe("isForbidden", () => {
  it("hanya mengenali ApiError 403", () => {
    expect(isForbidden(new ApiError("Anda tidak punya akses", 403))).toBe(true);
    expect(isForbidden(new ApiError("x", 401))).toBe(false);
    expect(isForbidden(new Error("403"))).toBe(false);
  });
});

describe("api(): kode galat dari server", () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  const respond = (status: number, body: unknown) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
  };

  it("galat membawa `code` bila server mengirim string, dipakai menu Impor Data untuk membedakan galat", async () => {
    respond(423, { error: "Penyimpanan impor sedang dikunci.", code: "lock_closed" });
    const e = await api("/sheet-import/apply", { method: "POST", body: {} }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe("lock_closed");
    expect((e as ApiError).status).toBe(423);
  });

  it("tanpa `code` (galat lama, proxy) nilainya undefined, dan `code` bukan string diabaikan", async () => {
    respond(400, { error: "Data tidak valid" });
    expect(((await api("/x").catch((x: unknown) => x)) as ApiError).code).toBeUndefined();
    respond(500, { error: "Gagal", code: 5 });
    expect(((await api("/x").catch((x: unknown) => x)) as ApiError).code).toBeUndefined();
  });
});
