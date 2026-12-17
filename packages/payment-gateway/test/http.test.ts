/** callJson: tidak mengikuti pengalihan (header Authorization membawa kunci server). Fetch palsu, tanpa jaringan. */
import { describe, expect, it } from "vitest";
import { callJson, providerMessage } from "../src/http";
import type { FetchLike } from "../src";

describe("callJson", () => {
  it("meminta fetch menolak pengalihan (redirect: error) dan membawa batas waktu", async () => {
    let seen: RequestInit | undefined;
    const fake: FetchLike = async (_url, init) => {
      seen = init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const res = await callJson(fake, "https://api.invalid/x", { method: "GET", headers: { authorization: "Basic TESTKEY" } }, []);
    expect(res.json).toEqual({ ok: true });
    expect(seen?.redirect).toBe("error");
    expect(seen?.signal).toBeDefined();
  });

  it("kegagalan jaringan/pengalihan menjadi GatewayError tanpa membocorkan alamat atau kunci", async () => {
    const fake: FetchLike = async () => {
      throw new TypeError("redirect mode is set to error: https://evil.invalid/?k=TESTKEY");
    };
    await expect(callJson(fake, "https://api.invalid/x", { method: "GET", headers: {} }, ["TESTKEY"])).rejects.toMatchObject({
      message: "Tidak dapat menghubungi provider",
    });
  });
});

describe("providerMessage", () => {
  it("memakai titik dua (bukan tanda pisah panjang), menyensor rahasia, dan memotong 200 karakter", () => {
    expect(providerMessage({ message: "Saldo tidak cukup" }, [])).toBe(": Saldo tidak cukup");
    expect(providerMessage({ message: "kunci TESTKEY salah" }, ["TESTKEY"])).toBe(": kunci *** salah");
    expect(providerMessage({ message: "x".repeat(300) }, [])).toBe(`: ${"x".repeat(200)}`);
    expect(providerMessage({}, [])).toBe("");
  });
});
