import { afterEach, describe, expect, it, vi } from "vitest";
import { endImportSession } from "./import-session";

const original = globalThis.fetch;

function stubFetch(impl: () => Promise<Response>) {
  const fn = vi.fn(impl);
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

afterEach(() => {
  globalThis.fetch = original;
});

describe("endImportSession: sesi Impor Data dibuang di server saat keluar akun", () => {
  it("owner dan super admin memanggil DELETE /api/sheet-import/session", async () => {
    for (const roles of [["owner"], ["super_admin"], ["admin", "owner"]]) {
      const fetchFn = stubFetch(async () => new Response(JSON.stringify({ session: null }), { status: 200 }));
      await endImportSession(roles);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/api/sheet-import/session");
      expect(init.method).toBe("DELETE");
    }
  });

  it("peran lain tidak memanggil apa pun (jawabannya pasti 403 dan memenuhi konsol)", async () => {
    const fetchFn = stubFetch(async () => new Response("{}", { status: 200 }));
    for (const roles of [[], ["admin"], ["kasir", "teknisi"], ["noc", "sales"]]) await endImportSession(roles);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("gagal (jaringan putus atau 5xx) tidak melempar: keluar akun tidak boleh tertahan", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(endImportSession(["owner"])).resolves.toBeUndefined();
    stubFetch(async () => new Response(JSON.stringify({ error: "x" }), { status: 500 }));
    await expect(endImportSession(["owner"])).resolves.toBeUndefined();
  });
});
