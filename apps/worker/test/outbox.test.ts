/**
 * Pemroses antrean WhatsApp terhadap database uji <db>_worker_test dan WAHA palsu di 127.0.0.1.
 * Waktu dikendalikan lewat jam palsu supaya jeda, backoff, dan pergantian hari bisa diuji cepat.
 * Data fiktif: nomor 62812000xxxx, nama "Pelanggan Contoh".
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { retryBackoffMs, STALE_OUTBOX_HOLD_REASON } from "@omvi/core";
import { createDb, eq } from "@omvi/db";
import { messageOutbox, settings } from "@omvi/db/schema";
import { createWahaClient } from "@omvi/waha";
import { startFakeWaha, type FakeWaha } from "@omvi/waha/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createOutboxProcessor, describeTick, STALE_SENDING_MESSAGE, type OutboxProcessorOptions } from "../src/outbox";

const { db, pool } = createDb({ max: 6, applicationName: "omvi-worker-test" });
let waha: FakeWaha;

class Clock {
  t: number;
  constructor(start: Date | string = new Date()) {
    this.t = new Date(start).getTime();
  }
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t += ms;
  }
}

type WaSetting = { autoEnabled: boolean; minDelaySec: number; maxDelaySec: number; dailyLimit: number };
const DEFAULT_SETTING: WaSetting = { autoEnabled: true, minDelaySec: 0, maxDelaySec: 0, dailyLimit: 200 };

async function setWhatsapp(over: Partial<WaSetting> = {}) {
  await db.update(settings).set({ value: { ...DEFAULT_SETTING, ...over } }).where(eq(settings.key, "whatsapp"));
}

function client(timeoutMs = 2000, baseUrl = waha.url) {
  return createWahaClient({ baseUrl, apiKey: waha.apiKey, session: waha.session, timeoutMs });
}

function processor(clock: Clock, over: Partial<OutboxProcessorOptions> = {}) {
  return createOutboxProcessor({ db, waha: client(), now: clock.now, random: () => 0, sessionCacheMs: 0, ...over });
}

async function enqueue(clock: Clock, over: Partial<typeof messageOutbox.$inferInsert> = {}) {
  const [row] = await db
    .insert(messageOutbox)
    .values({
      channel: "waha",
      status: "queued",
      toChatId: "6281200000001@c.us",
      toLabel: "Pelanggan Contoh",
      body: "Halo Pelanggan Contoh, ini pesan uji.",
      scheduledAt: clock.now(),
      ...over,
    })
    .returning();
  return row!;
}

async function get(id: string) {
  const [row] = await db.select().from(messageOutbox).where(eq(messageOutbox.id, id));
  return row!;
}

const sendRequests = () => waha.requests.filter((r) => r.path === "/api/sendText");

beforeAll(async () => {
  waha = await startFakeWaha();
});
afterAll(async () => {
  await waha.close();
  await pool.end();
});
beforeEach(async () => {
  waha.reset();
  await db.delete(messageOutbox);
  await setWhatsapp();
});

describe("kirim via WAHA", () => {
  it("sukses: pesan terkirim sekali, ID pesan disimpan untuk webhook ack", async () => {
    const clock = new Clock();
    const p = processor(clock);
    const m = await enqueue(clock);

    const r = await p.tick();
    expect(r).toMatchObject({ action: "sent", messageId: m.id });
    expect(waha.sent).toHaveLength(1);
    expect(waha.sent[0]).toMatchObject({ session: "default", chatId: "6281200000001@c.us", text: "Halo Pelanggan Contoh, ini pesan uji." });

    const row = await get(m.id);
    expect(row).toMatchObject({ status: "sent", attempts: 1, providerMessageId: waha.sent[0]!.key, lastError: null, holdReason: null });
    expect(row.sentAt?.getTime()).toBe(clock.t);
    expect(row.attemptedAt?.getTime()).toBe(clock.t);

    // Tick berikutnya tidak mengirim ulang
    expect((await p.tick()).action).toBe("idle");
    expect(waha.sent).toHaveLength(1);
    expect(describeTick(r)).toContain("terkirim");
  });

  it("jeda acak antar pesan (min..max detik) dihormati", async () => {
    await setWhatsapp({ minDelaySec: 10, maxDelaySec: 10 });
    const clock = new Clock();
    const p = processor(clock);
    await enqueue(clock);
    await enqueue(clock);

    expect((await p.tick()).action).toBe("sent");
    expect((await p.tick()).action).toBe("wait");
    clock.advance(9_999);
    expect((await p.tick()).action).toBe("wait");
    expect(waha.sent).toHaveLength(1);
    clock.advance(1);
    expect((await p.tick()).action).toBe("sent");
    expect(waha.sent).toHaveLength(2);
  });

  it("jeda tetap berlaku setelah worker restart (dihitung dari percobaan terakhir di database)", async () => {
    await setWhatsapp({ minDelaySec: 30, maxDelaySec: 60 });
    const clock = new Clock();
    await enqueue(clock, { status: "sent", attempts: 1, attemptedAt: new Date(clock.t - 5_000), sentAt: new Date(clock.t - 5_000) });
    await enqueue(clock);
    const restarted = processor(clock);
    expect((await restarted.tick()).action).toBe("wait");
    clock.advance(25_000);
    expect((await restarted.tick()).action).toBe("sent");
  });

  it("pesan manual / dibatalkan / belum jatuh tempo tidak disentuh worker", async () => {
    const clock = new Clock();
    const p = processor(clock);
    await enqueue(clock, { channel: "manual", status: "manual_pending" });
    await enqueue(clock, { status: "cancelled" });
    const later = await enqueue(clock, { scheduledAt: new Date(clock.t + 60_000) });
    expect((await p.tick()).action).toBe("idle");
    expect(waha.requests).toHaveLength(0);
    clock.advance(60_000);
    expect((await p.tick()).messageId).toBe(later.id);
  });
});

describe("percobaan ulang & gagal", () => {
  it("HTTP 503 dicoba ulang dengan backoff eksponensial, lalu gagal setelah 5 percobaan", async () => {
    waha.failSends(503, 503, 503, 503, 503);
    const clock = new Clock();
    const p = processor(clock);
    const m = await enqueue(clock);

    for (let attempt = 1; attempt <= 4; attempt++) {
      expect((await p.tick()).action).toBe("retry");
      const row = await get(m.id);
      expect(row).toMatchObject({ status: "queued", attempts: attempt });
      expect(row.lastError).toContain(`Percobaan ${attempt}/5 gagal`);
      expect(row.lastError).toContain("HTTP 503");
      expect(row.scheduledAt.getTime()).toBe(clock.t + retryBackoffMs(attempt));
      // Belum waktunya: tidak dicoba lagi
      clock.advance(retryBackoffMs(attempt) - 1);
      expect((await p.tick()).action).toBe("idle");
      clock.advance(1);
    }
    expect((await p.tick()).action).toBe("failed");
    const row = await get(m.id);
    expect(row).toMatchObject({ status: "failed", attempts: 5 });
    expect(row.lastError).toContain("Gagal setelah 5 percobaan");
    expect(sendRequests()).toHaveLength(5);

    clock.advance(24 * 3600_000);
    expect((await p.tick()).action).toBe("idle");
    expect(sendRequests()).toHaveLength(5);
  });

  it.each([500, 502, 504])("HTTP %i = status tidak pasti: tidak dikirim ulang otomatis", async (status) => {
    waha.failSends(status);
    const clock = new Clock();
    const p = processor(clock);
    const m = await enqueue(clock);
    expect((await p.tick()).action).toBe("failed");
    const row = await get(m.id);
    expect(row).toMatchObject({ status: "failed", attempts: 1 });
    expect(row.lastError).toContain("Status tidak pasti");
    expect(row.lastError).toContain("periksa WhatsApp sebelum kirim ulang");
    clock.advance(3600_000);
    expect((await p.tick()).action).toBe("idle");
    expect(sendRequests()).toHaveLength(1);
  });

  it("HTTP 4xx (mis. nomor tidak valid) langsung gagal tanpa dicoba ulang", async () => {
    waha.failSends(400);
    const clock = new Clock();
    const m = await enqueue(clock);
    expect((await processor(clock).tick()).action).toBe("failed");
    const row = await get(m.id);
    expect(row).toMatchObject({ status: "failed", attempts: 1 });
    expect(row.lastError).toContain("Gagal permanen");
  });

  it("timeout = status tidak pasti: tidak dikirim ulang otomatis", async () => {
    waha.hangNextSend();
    const clock = new Clock();
    const p = processor(clock, { waha: client(300) });
    const m = await enqueue(clock);
    expect((await p.tick()).action).toBe("failed");
    const row = await get(m.id);
    expect(row.status).toBe("failed");
    expect(row.lastError).toContain("Status tidak pasti");
    clock.advance(3600_000);
    await p.tick();
    expect(sendRequests()).toHaveLength(1);
  });
});

describe("pesan ditahan (held)", () => {
  it("kirim otomatis mati: ditahan dengan alasan jelas, tanpa memanggil WAHA, lalu dikirim saat diaktifkan", async () => {
    await setWhatsapp({ autoEnabled: false });
    const clock = new Clock();
    const p = processor(clock);
    const m = await enqueue(clock);

    expect(await p.tick()).toMatchObject({ action: "hold", held: 1 });
    expect(await get(m.id)).toMatchObject({ status: "held", holdReason: "Kirim otomatis dimatikan di Pengaturan › WhatsApp", attempts: 0 });
    expect(waha.requests).toHaveLength(0);
    expect((await p.tick()).held).toBe(0); // tidak menulis ulang tiap tick

    await setWhatsapp({ autoEnabled: true });
    expect(await p.tick()).toMatchObject({ action: "sent", released: 1, messageId: m.id });
    expect(await get(m.id)).toMatchObject({ status: "sent", holdReason: null });
  });

  it("WAHA belum dikonfigurasi", async () => {
    const clock = new Clock();
    const p = createOutboxProcessor({ db, waha: null, wahaProblem: "WAHA_API_KEY belum diisi", now: clock.now });
    const m = await enqueue(clock);
    expect((await p.tick()).action).toBe("hold");
    expect((await get(m.id)).holdReason).toBe("WAHA belum dikonfigurasi: WAHA_API_KEY belum diisi");
  });

  it("sesi WhatsApp belum login / WAHA mati: ditahan, bukan dihitung gagal", async () => {
    const clock = new Clock();
    waha.sessionStatus = "SCAN_QR_CODE";
    const p = processor(clock);
    const m = await enqueue(clock);
    expect((await p.tick()).action).toBe("hold");
    expect(await get(m.id)).toMatchObject({ status: "held", attempts: 0, holdReason: "Sesi WhatsApp belum login: scan QR di dashboard WAHA" });
    expect(sendRequests()).toHaveLength(0);

    // WAHA mati total
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    const deadPort = (s.address() as AddressInfo).port;
    await new Promise<void>((r) => s.close(() => r()));
    const down = processor(clock, { waha: client(1000, `http://127.0.0.1:${deadPort}`) });
    expect((await down.tick()).action).toBe("hold");
    expect((await get(m.id)).holdReason).toContain("tidak bisa dihubungi");

    waha.sessionStatus = "WORKING";
    expect(await p.tick()).toMatchObject({ action: "sent", released: 1 });
  });

  it("batas harian dihitung per hari WIB; lanjut otomatis setelah tengah malam", async () => {
    await setWhatsapp({ dailyLimit: 2 });
    const clock = new Clock("2026-12-14T05:00:00Z"); // 12:00 WIB
    const p = processor(clock);
    await enqueue(clock, { status: "sent", sentAt: new Date("2026-12-14T01:00:00Z") }); // 08:00 WIB hari ini
    await enqueue(clock, { status: "sent", sentAt: new Date("2026-12-13T17:30:00Z") }); // 00:30 WIB hari ini
    await enqueue(clock, { status: "sent", sentAt: new Date("2026-12-13T16:59:00Z") }); // 23:59 WIB kemarin
    await enqueue(clock, { channel: "manual", status: "manual_done", sentAt: new Date("2026-12-14T02:00:00Z") }); // manual tidak dihitung
    const m = await enqueue(clock);

    expect((await p.tick()).action).toBe("hold");
    expect(await get(m.id)).toMatchObject({ status: "held", holdReason: "Batas harian 2 pesan tercapai; dilanjutkan 15 Des 2026 00.00 WIB" });
    expect(waha.requests).toHaveLength(0);

    clock.t = new Date("2026-12-14T16:59:59Z").getTime(); // 23:59:59 WIB
    expect((await p.tick()).action).toBe("hold");
    clock.t = new Date("2026-12-14T17:00:00Z").getTime(); // 00:00 WIB besoknya
    expect(await p.tick()).toMatchObject({ action: "sent", released: 1, messageId: m.id });
  });
});

describe("tidak pernah kirim dobel", () => {
  it("beberapa worker bersamaan: satu pesan hanya diambil satu worker (FOR UPDATE SKIP LOCKED)", async () => {
    const clock = new Clock();
    await enqueue(clock);
    const workers = Array.from({ length: 5 }, () => processor(clock));
    const results = await Promise.all(workers.map((w) => w.tick()));
    expect(results.filter((r) => r.action === "sent")).toHaveLength(1);
    expect(waha.sent).toHaveLength(1);
  });

  it("setelah restart: pesan yang tertinggal di 'sending' ditandai tidak pasti, tidak dikirim ulang", async () => {
    const clock = new Clock();
    const stuck = await enqueue(clock, { status: "sending", attempts: 1, attemptedAt: new Date(clock.t - 10 * 60_000) });
    const inFlight = await enqueue(clock, { status: "sending", attempts: 1, attemptedAt: new Date(clock.t - 5_000) });

    const restarted = processor(clock);
    expect((await restarted.tick()).recovered).toBe(1);
    expect(await get(stuck.id)).toMatchObject({ status: "failed", lastError: STALE_SENDING_MESSAGE });
    expect((await get(inFlight.id)).status).toBe("sending"); // mungkin masih dikirim worker lain

    clock.advance(60 * 60_000);
    await restarted.tick();
    expect((await get(inFlight.id)).status).toBe("failed");
    expect(waha.requests).toHaveLength(0);
  });

  it("pesan yang sudah dibatalkan saat antre tidak dikirim", async () => {
    const clock = new Clock();
    const p = processor(clock);
    const m = await enqueue(clock);
    await db.update(messageOutbox).set({ status: "cancelled" }).where(eq(messageOutbox.id, m.id));
    expect((await p.tick()).action).toBe("idle");
    expect(waha.sent).toHaveLength(0);
  });
});

describe("pesan basi (> 24 jam)", () => {
  const HOUR = 3_600_000;

  it("pesan ditahan lebih dari 24 jam tidak pernah dikirim otomatis meski kirim otomatis menyala", async () => {
    const clock = new Clock();
    const p = processor(clock);
    const old = await enqueue(clock, { status: "held", holdReason: "Kirim otomatis dimatikan", scheduledAt: new Date(clock.t - 25 * HOUR) });
    const fresh = await enqueue(clock, { status: "held", holdReason: "Kirim otomatis dimatikan", scheduledAt: new Date(clock.t - 23 * HOUR) });

    const r = await p.tick();
    expect(r).toMatchObject({ action: "sent", messageId: fresh.id, stale: 1 });
    expect(describeTick(r)).toContain("basi");
    expect(waha.sent).toHaveLength(1);
    expect(await get(old.id)).toMatchObject({ status: "held", holdReason: STALE_OUTBOX_HOLD_REASON, attempts: 0 });

    // Tick berikutnya: tetap tidak dikirim dan tidak dihitung ulang
    const again = await p.tick();
    expect(again).toMatchObject({ action: "idle", stale: 0 });
    expect(waha.sent).toHaveLength(1);
  });

  it("pesan antre yang jadwalnya sudah basi (mis. worker lama mati) ikut ditahan, bukan dikirim", async () => {
    const clock = new Clock();
    const p = processor(clock);
    const old = await enqueue(clock, { status: "queued", scheduledAt: new Date(clock.t - 30 * HOUR) });
    const r = await p.tick();
    expect(r).toMatchObject({ action: "idle", stale: 1 });
    expect(waha.sent).toHaveLength(0);
    expect(await get(old.id)).toMatchObject({ status: "held", holdReason: STALE_OUTBOX_HOLD_REASON });
  });

  it("antrean ulang manual (jadwal diperbarui) kembali boleh dikirim", async () => {
    const clock = new Clock();
    const p = processor(clock);
    const old = await enqueue(clock, { status: "held", holdReason: STALE_OUTBOX_HOLD_REASON, scheduledAt: new Date(clock.t - 48 * HOUR) });
    expect((await p.tick()).action).toBe("idle");
    await db.update(messageOutbox).set({ status: "queued", holdReason: null, scheduledAt: clock.now() }).where(eq(messageOutbox.id, old.id));
    expect((await p.tick()).action).toBe("sent");
    expect(waha.sent).toHaveLength(1);
  });
});
