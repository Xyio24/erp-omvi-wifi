/** Klien WAHA diuji terhadap WAHA palsu lokal (127.0.0.1, port acak). */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createWahaClient, normalizeGroups, wahaConfigFromEnv, wahaMessageKey, WahaError, type WahaClient } from "../src";
import { startFakeWaha, type FakeWaha } from "../src/testing";

let waha: FakeWaha;
let client: WahaClient;

beforeAll(async () => {
  waha = await startFakeWaha({ apiKey: "kunci-uji" });
  client = createWahaClient({ baseUrl: waha.url, apiKey: "kunci-uji", session: "default", timeoutMs: 2000 });
});
afterAll(() => waha.close());
beforeEach(() => waha.reset());

async function rejection(p: Promise<unknown>): Promise<WahaError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(WahaError);
    return e as WahaError;
  }
  throw new Error("seharusnya gagal");
}

/** Port lokal yang pasti tidak dipakai (dibuka lalu ditutup). */
async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

describe("kirim teks", () => {
  it("mengirim X-Api-Key, sesi, chatId & teks; mengembalikan ID pesan", async () => {
    const res = await client.sendText("6281200000001@c.us", "Halo Pelanggan Contoh");
    expect(waha.sent).toHaveLength(1);
    expect(waha.sent[0]).toMatchObject({ session: "default", chatId: "6281200000001@c.us", text: "Halo Pelanggan Contoh" });
    expect(waha.requests[0]).toMatchObject({ method: "POST", path: "/api/sendText", apiKey: "kunci-uji" });
    expect(res.id).toBe(waha.sent[0]!.id);
    expect(wahaMessageKey(res.id!)).toBe(waha.sent[0]!.key);
  });

  it("HTTP 503/429 bisa dicoba lagi; 500/502/504 tidak pasti; 4xx lain permanen", async () => {
    waha.failSends(503, 429, 500, 502, 504, 400);
    const e503 = await rejection(client.sendText("6281200000001@c.us", "x"));
    expect(e503).toMatchObject({ kind: "http", status: 503, retryable: true, uncertain: false });
    const e429 = await rejection(client.sendText("6281200000001@c.us", "x"));
    expect(e429).toMatchObject({ kind: "http", status: 429, retryable: true, uncertain: false });
    // Engine WAHA bisa error setelah pesan diserahkan ke WhatsApp: jangan dikirim ulang otomatis
    for (const status of [500, 502, 504]) {
      const e = await rejection(client.sendText("6281200000001@c.us", "x"));
      expect(e).toMatchObject({ kind: "http", status, retryable: false, uncertain: true });
      expect(e.message).toContain(`HTTP ${status}`);
      expect(e.message).toContain("Gagal uji");
    }
    const e400 = await rejection(client.sendText("6281200000001@c.us", "x"));
    expect(e400).toMatchObject({ kind: "http", status: 400, retryable: false, uncertain: false });
    expect(waha.sent).toHaveLength(0);
  });

  it("API key salah ditolak dengan pesan jelas", async () => {
    const wrong = createWahaClient({ baseUrl: waha.url, apiKey: "salah", session: "default", timeoutMs: 2000 });
    const e = await rejection(wrong.sendText("6281200000001@c.us", "x"));
    expect(e.status).toBe(401);
    expect(e.message).toContain("WAHA_API_KEY");
    expect(e.message).not.toContain("salah");
  });

  it("timeout = status tidak pasti (tidak boleh dikirim ulang otomatis)", async () => {
    waha.hangNextSend();
    const quick = createWahaClient({ baseUrl: waha.url, apiKey: "kunci-uji", session: "default", timeoutMs: 300 });
    const e = await rejection(quick.sendText("6281200000001@c.us", "x"));
    expect(e).toMatchObject({ kind: "timeout", uncertain: true, retryable: false });
  });

  it("WAHA mati = belum terkirim (aman dicoba lagi)", async () => {
    const down = createWahaClient({ baseUrl: `http://127.0.0.1:${await closedPort()}`, apiKey: "k", session: "default", timeoutMs: 2000 });
    const e = await rejection(down.sendText("6281200000001@c.us", "x"));
    expect(e).toMatchObject({ kind: "unreachable", retryable: true, uncertain: false });
    expect(e.message).toContain("tidak bisa dihubungi");
  });
});

describe("sesi & grup", () => {
  it("status sesi dinormalisasi", async () => {
    expect(await client.getSession()).toEqual({
      name: "default",
      status: "WORKING",
      me: { id: "6281200000000@c.us", pushName: "OMVI Uji" },
      engine: "NOWEB",
    });
    waha.sessionStatus = "SCAN_QR_CODE";
    expect((await client.getSession()).status).toBe("SCAN_QR_CODE");
  });

  it("sesi tidak ada -> HTTP 404", async () => {
    const other = createWahaClient({ baseUrl: waha.url, apiKey: "kunci-uji", session: "lain", timeoutMs: 2000 });
    expect((await rejection(other.getSession())).status).toBe(404);
  });

  it("daftar grup diurutkan nama", async () => {
    expect(await client.listGroups()).toEqual([
      { id: "120363000000000002@g.us", name: "Grup NOC Uji" },
      { id: "120363000000000001@g.us", name: "Grup Teknisi Uji" },
    ]);
  });

  it("bentuk respons grup per engine (NOWEB, WEBJS, GOWS, objek per ID)", () => {
    expect(
      normalizeGroups([
        { id: "120363000000000001@g.us", subject: "Satu" },
        { id: { _serialized: "120363000000000002@g.us" }, name: "Dua" },
        { JID: "120363000000000003@g.us", Name: "Tiga" },
        { id: "6281200000001@c.us", name: "bukan grup" },
        null,
      ]),
    ).toEqual([
      { id: "120363000000000002@g.us", name: "Dua" },
      { id: "120363000000000001@g.us", name: "Satu" },
      { id: "120363000000000003@g.us", name: "Tiga" },
    ]);
    expect(normalizeGroups({ "120363000000000004@g.us": { id: "120363000000000004@g.us", subject: "Empat" } })).toEqual([
      { id: "120363000000000004@g.us", name: "Empat" },
    ]);
    expect(normalizeGroups("aneh")).toEqual([]);
  });
});

describe("konfigurasi dari env", () => {
  it("belum dikonfigurasi bila URL / API key kosong", () => {
    expect(wahaConfigFromEnv({})).toEqual({ configured: false, reason: "WAHA_URL dan WAHA_API_KEY belum diisi" });
    expect(wahaConfigFromEnv({ WAHA_URL: "http://127.0.0.1:3001" })).toMatchObject({ configured: false, reason: "WAHA_API_KEY belum diisi" });
    expect(wahaConfigFromEnv({ WAHA_URL: "ftp://x", WAHA_API_KEY: "k" })).toMatchObject({ configured: false });
    expect(wahaConfigFromEnv({ WAHA_URL: "bukan url", WAHA_API_KEY: "k" })).toMatchObject({ configured: false });
  });

  it("nilai default sesi & timeout, garis miring akhir dibuang", () => {
    expect(wahaConfigFromEnv({ WAHA_URL: "http://127.0.0.1:3001/", WAHA_API_KEY: " k " })).toEqual({
      configured: true,
      config: { baseUrl: "http://127.0.0.1:3001", apiKey: "k", session: "default", timeoutMs: 20_000 },
    });
    const custom = wahaConfigFromEnv({ WAHA_URL: "https://wa.example.test/waha/", WAHA_API_KEY: "k", WAHA_SESSION: "kantor", WAHA_TIMEOUT_MS: "5000" });
    expect(custom).toEqual({
      configured: true,
      config: { baseUrl: "https://wa.example.test/waha", apiKey: "k", session: "kantor", timeoutMs: 5000 },
    });
  });
});
