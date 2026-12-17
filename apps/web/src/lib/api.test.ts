import { describe, expect, it } from "vitest";
import { ApiError, errorMessage, isForbidden, NETWORK_ERROR_MESSAGE, shouldRetryQuery } from "./api";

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
