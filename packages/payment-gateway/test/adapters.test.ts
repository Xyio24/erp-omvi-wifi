/**
 * Adapter payment gateway dengan fetch palsu: tidak ada panggilan jaringan sungguhan.
 * Data fiktif: kunci "SB-Mid-server-TESTKEY..." dan "xnd_development_TESTKEY..." bukan kunci sungguhan.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSimulatorWebhook,
  createMidtransAdapter,
  createXenditAdapter,
  GatewayError,
  getGatewayAdapter,
  MIDTRANS_BASE_URL,
  SIMULATOR_SIGNATURE_HEADER,
  simulatorAdapter,
  XENDIT_BASE_URL,
  XENDIT_TOKEN_HEADER,
  type FetchLike,
  type GatewayCredentials,
} from "../src";

const MID_KEY = "SB-Mid-server-TESTKEY0000000001";
const XND_KEY = "xnd_development_TESTKEY0000000001";
const midCreds: GatewayCredentials = { environment: "sandbox", apiKey: MID_KEY, webhookSecret: null };
const xndCreds: GatewayCredentials = { environment: "sandbox", apiKey: XND_KEY, webhookSecret: "callback-token-uji-1" };
const expiresAt = new Date("2026-12-16T05:00:00Z");
const now = new Date("2026-12-15T05:00:00Z");

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

function fakeFetch(responses: { status?: number; json: unknown }[]) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : null });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, calls };
}

const headers = (h: Record<string, string> = {}) => (name: string) => h[name.toLowerCase()];
const sha512 = (s: string) => createHash("sha512").update(s).digest("hex");
const bytes = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

describe("Midtrans: pembuatan tagihan", () => {
  it("QRIS: POST /v2/charge dengan Basic auth, mengembalikan qr_string", async () => {
    const { fetchImpl, calls } = fakeFetch([
      { json: { status_code: "201", transaction_id: "tx-1", qr_string: "0002010102...QRIS", expiry_time: "2026-12-16 12:00:00", actions: [{ name: "generate-qr-code", url: "https://example.test/qr.png" }] } },
    ]);
    const res = await createMidtransAdapter(fetchImpl).createCharge(midCreds, { externalId: "OMVI-A1", amount: 150_000, channel: "qris", expiresAt, label: "Internet TSTM001", now });
    expect(res).toMatchObject({ providerRef: "tx-1", qrString: "0002010102...QRIS", payUrl: "https://example.test/qr.png" });
    expect(res.expiresAt?.toISOString()).toBe("2026-12-16T05:00:00.000Z");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${MIDTRANS_BASE_URL.sandbox}/v2/charge`);
    expect(calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`${MID_KEY}:`).toString("base64")}`);
    expect(calls[0]!.body).toMatchObject({ payment_type: "qris", transaction_details: { order_id: "OMVI-A1", gross_amount: 150_000 }, custom_expiry: { expiry_duration: 1440, unit: "minute" } });
  });

  it("VA BCA: bank_transfer, nomor dari va_numbers; Mandiri memakai echannel (bill_key)", async () => {
    const bca = fakeFetch([{ json: { status_code: "201", transaction_id: "tx-2", va_numbers: [{ bank: "bca", va_number: "81000000001" }] } }]);
    const r1 = await createMidtransAdapter(bca.fetchImpl).createCharge(midCreds, { externalId: "OMVI-A2", amount: 100_000, channel: "va", bankCode: "BCA", expiresAt, label: "x", now });
    expect(r1).toMatchObject({ vaNumber: "81000000001", bankCode: "BCA" });
    expect(bca.calls[0]!.body).toMatchObject({ payment_type: "bank_transfer", bank_transfer: { bank: "bca" } });

    const mandiri = fakeFetch([{ json: { status_code: "201", transaction_id: "tx-3", bill_key: "123456789012", biller_code: "70012" } }]);
    const r2 = await createMidtransAdapter(mandiri.fetchImpl).createCharge(midCreds, { externalId: "OMVI-A3", amount: 100_000, channel: "va", bankCode: "MANDIRI", expiresAt, label: "x", now });
    expect(r2).toMatchObject({ vaNumber: "123456789012", billerCode: "70012", bankCode: "MANDIRI" });
    expect(mandiri.calls[0]!.body).toMatchObject({ payment_type: "echannel" });

    const permata = fakeFetch([{ json: { status_code: "201", transaction_id: "tx-4", permata_va_number: "8562000000001" } }]);
    const r3 = await createMidtransAdapter(permata.fetchImpl).createCharge(midCreds, { externalId: "OMVI-A4", amount: 100_000, channel: "va", bankCode: "PERMATA", expiresAt, label: "x", now });
    expect(r3.vaNumber).toBe("8562000000001");
  });

  it("status_code di badan selain 201 dianggap gagal; kunci tidak bocor di pesan galat", async () => {
    const bad = fakeFetch([{ json: { status_code: "400", status_message: `Server key ${MID_KEY} salah` } }]);
    await expect(createMidtransAdapter(bad.fetchImpl).createCharge(midCreds, { externalId: "OMVI-B", amount: 1000, channel: "qris", expiresAt, label: "x", now })).rejects.toBeInstanceOf(GatewayError);

    const http401 = fakeFetch([{ status: 401, json: { status_message: `Access denied for ${MID_KEY}` } }]);
    const err = await createMidtransAdapter(http401.fetchImpl)
      .createCharge(midCreds, { externalId: "OMVI-C", amount: 1000, channel: "qris", expiresAt, label: "x", now })
      .catch((e: unknown) => e as GatewayError);
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).httpStatus).toBe(401);
    expect((err as GatewayError).message).not.toContain(MID_KEY);
  });

  it("bank tidak didukung dan kunci kosong ditolak tanpa memanggil jaringan", async () => {
    const f = fakeFetch([{ json: {} }]);
    const adapter = createMidtransAdapter(f.fetchImpl);
    await expect(adapter.createCharge(midCreds, { externalId: "OMVI-D", amount: 1000, channel: "va", bankCode: "XYZ", expiresAt, label: "x", now })).rejects.toThrow(/tidak didukung/);
    await expect(adapter.createCharge({ ...midCreds, apiKey: null }, { externalId: "OMVI-E", amount: 1000, channel: "qris", expiresAt, label: "x", now })).rejects.toThrow(/belum diisi/);
    expect(f.calls).toHaveLength(0);
  });

  it("getStatus membaca /v2/{order_id}/status", async () => {
    const f = fakeFetch([{ json: { status_code: "200", transaction_status: "settlement", gross_amount: "150000.00", transaction_id: "tx-1", settlement_time: "2026-12-15 12:05:00" } }]);
    const st = await createMidtransAdapter(f.fetchImpl).getStatus!(midCreds, { externalId: "OMVI-A1", providerRef: "tx-1", channel: "qris" });
    expect(st).toMatchObject({ status: "paid", amount: 150_000, providerRef: "tx-1" });
    expect(f.calls[0]!.url).toBe(`${MIDTRANS_BASE_URL.sandbox}/v2/OMVI-A1/status`);
    expect(f.calls[0]!.method).toBe("GET");
  });
});

describe("Midtrans: webhook (signature_key SHA-512)", () => {
  const adapter = createMidtransAdapter(fakeFetch([{ json: {} }]).fetchImpl);
  const payload = (over: Record<string, unknown> = {}) => {
    const base = { order_id: "OMVI-A1", status_code: "200", gross_amount: "150000.00", transaction_id: "tx-1", transaction_status: "settlement", fraud_status: "accept", settlement_time: "2026-12-15 12:05:00" };
    const body = { ...base, ...over };
    return { ...body, signature_key: (over.signature_key as string | undefined) ?? sha512(`${body.order_id}${body.status_code}${body.gross_amount}${MID_KEY}`) };
  };

  it("tanda tangan valid -> notifikasi ternormalisasi + lingkungan kunci yang cocok", () => {
    const res = adapter.verifyWebhook(bytes(payload()), headers(), [midCreds]);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.environment).toBe("sandbox");
      expect(res.notification).toMatchObject({ externalId: "OMVI-A1", status: "paid", amount: 150_000, providerRef: "tx-1", eventId: "tx-1:settlement:200" });
    }
  });

  it("tanda tangan salah / nominal diubah / tanpa tanda tangan ditolak", () => {
    expect(adapter.verifyWebhook(bytes(payload({ signature_key: "00".repeat(64) })), headers(), [midCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
    const tampered = { ...payload(), gross_amount: "1.00" };
    expect(adapter.verifyWebhook(bytes(tampered), headers(), [midCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
    const { signature_key: _s, ...unsigned } = payload();
    expect(adapter.verifyWebhook(bytes(unsigned), headers(), [midCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(adapter.verifyWebhook(new TextEncoder().encode("bukan json"), headers(), [midCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("tanpa kunci tersimpan -> no_credentials; kunci lingkungan lain dipakai bila cocok", () => {
    expect(adapter.verifyWebhook(bytes(payload()), headers(), [])).toMatchObject({ ok: false, reason: "no_credentials" });
    const prod: GatewayCredentials = { environment: "production", apiKey: "Mid-server-OTHER0000000001", webhookSecret: null };
    const res = adapter.verifyWebhook(bytes(payload()), headers(), [prod, midCreds]);
    expect(res.ok && res.environment).toBe("sandbox");
    expect(adapter.verifyWebhook(bytes(payload()), headers(), [prod])).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("kirim ulang (replay) menghasilkan eventId yang sama untuk dedupe", () => {
    const a = adapter.verifyWebhook(bytes(payload()), headers(), [midCreds]);
    const b = adapter.verifyWebhook(bytes(payload()), headers(), [midCreds]);
    expect(a.ok && b.ok && a.notification.eventId === b.notification.eventId).toBe(true);
  });

  it("status Midtrans dipetakan: expire, deny, pending, capture ber-fraud, refund diabaikan", () => {
    const status = (over: Record<string, unknown>) => {
      const r = adapter.verifyWebhook(bytes(payload(over)), headers(), [midCreds]);
      return r.ok ? r.notification.status : r.reason;
    };
    expect(status({ transaction_status: "expire", status_code: "407" })).toBe("expired");
    expect(status({ transaction_status: "deny" })).toBe("failed");
    expect(status({ transaction_status: "pending", status_code: "201" })).toBe("pending");
    expect(status({ transaction_status: "capture", fraud_status: "challenge" })).toBe("pending");
    expect(status({ transaction_status: "refund" })).toBe("ignored");
  });
});

describe("Xendit", () => {
  it("QRIS dinamis: POST /qr_codes dengan header api-version", async () => {
    const f = fakeFetch([{ status: 201, json: { id: "qr_1", reference_id: "OMVI-X1", qr_string: "0002010212...XQR", expires_at: "2026-12-16T05:00:00.000Z" } }]);
    const res = await createXenditAdapter(f.fetchImpl).createCharge(xndCreds, { externalId: "OMVI-X1", amount: 150_000, channel: "qris", expiresAt, label: "Internet", now });
    expect(res).toMatchObject({ providerRef: "qr_1", qrString: "0002010212...XQR" });
    expect(f.calls[0]!.url).toBe(`${XENDIT_BASE_URL}/qr_codes`);
    expect(f.calls[0]!.headers["api-version"]).toBe("2022-07-31");
    expect(f.calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from(`${XND_KEY}:`).toString("base64")}`);
    expect(f.calls[0]!.body).toMatchObject({ reference_id: "OMVI-X1", type: "DYNAMIC", currency: "IDR", amount: 150_000 });
  });

  it("VA closed sekali pakai: /callback_virtual_accounts", async () => {
    const f = fakeFetch([{ json: { id: "va_1", external_id: "OMVI-X2", account_number: "8808000000001", bank_code: "BNI" } }]);
    const res = await createXenditAdapter(f.fetchImpl).createCharge(xndCreds, { externalId: "OMVI-X2", amount: 100_000, channel: "va", bankCode: "BNI", expiresAt, label: "Internet Contoh", now });
    expect(res).toMatchObject({ providerRef: "va_1", vaNumber: "8808000000001", bankCode: "BNI" });
    expect(f.calls[0]!.url).toBe(`${XENDIT_BASE_URL}/callback_virtual_accounts`);
    expect(f.calls[0]!.body).toMatchObject({ external_id: "OMVI-X2", bank_code: "BNI", expected_amount: 100_000, is_closed: true, is_single_use: true });
  });

  it("galat HTTP provider menjadi GatewayError tanpa kunci", async () => {
    const f = fakeFetch([{ status: 403, json: { message: `Forbidden ${XND_KEY}`, error_code: "REQUEST_FORBIDDEN_ERROR" } }]);
    const err = await createXenditAdapter(f.fetchImpl)
      .createCharge(xndCreds, { externalId: "OMVI-X3", amount: 1000, channel: "qris", expiresAt, label: "x", now })
      .catch((e: unknown) => e as GatewayError);
    expect(err).toBeInstanceOf(GatewayError);
    expect((err as GatewayError).message).not.toContain(XND_KEY);
  });

  it("jaringan putus -> GatewayError status 0", async () => {
    const down: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(createXenditAdapter(down).createCharge(xndCreds, { externalId: "OMVI-X4", amount: 1000, channel: "qris", expiresAt, label: "x", now })).rejects.toMatchObject({ httpStatus: 0 });
  });

  describe("webhook (x-callback-token)", () => {
    const adapter = createXenditAdapter(fakeFetch([{ json: {} }]).fetchImpl);
    const token = { [XENDIT_TOKEN_HEADER]: "callback-token-uji-1" };
    const va = { payment_id: "pay-1", external_id: "OMVI-X2", amount: 100_000, bank_code: "BNI", transaction_timestamp: "2026-12-15T05:10:00.000Z", callback_virtual_account_id: "va_1" };
    const qr = { event: "qr.payment", data: { id: "qrpy_1", reference_id: "OMVI-X1", qr_id: "qr_1", amount: 150_000, status: "SUCCEEDED", created: "2026-12-15T05:11:00Z" } };

    it("pembayaran VA dan QRIS dengan token benar", () => {
      const a = adapter.verifyWebhook(bytes(va), headers(token), [xndCreds]);
      expect(a.ok && a.notification).toMatchObject({ eventId: "va:pay-1", externalId: "OMVI-X2", status: "paid", amount: 100_000 });
      const b = adapter.verifyWebhook(bytes(qr), headers(token), [xndCreds]);
      expect(b.ok && b.notification).toMatchObject({ eventId: "qr:qrpy_1:SUCCEEDED", externalId: "OMVI-X1", status: "paid", amount: 150_000 });
    });

    it("token salah / kosong ditolak, tanpa token tersimpan -> no_credentials", () => {
      expect(adapter.verifyWebhook(bytes(va), headers({ [XENDIT_TOKEN_HEADER]: "salah" }), [xndCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
      expect(adapter.verifyWebhook(bytes(va), headers(), [xndCreds])).toMatchObject({ ok: false, reason: "bad_signature" });
      expect(adapter.verifyWebhook(bytes(va), headers(token), [{ ...xndCreds, webhookSecret: null }])).toMatchObject({ ok: false, reason: "no_credentials" });
    });

    it("event lain (VA dibuat/kedaluwarsa) diterima lalu diabaikan; replay = eventId sama", () => {
      const created = adapter.verifyWebhook(bytes({ id: "va_1", external_id: "OMVI-X2", status: "ACTIVE" }), headers(token), [xndCreds]);
      expect(created.ok && created.notification.status).toBe("ignored");
      const r1 = adapter.verifyWebhook(bytes(va), headers(token), [xndCreds]);
      const r2 = adapter.verifyWebhook(bytes(va), headers(token), [xndCreds]);
      expect(r1.ok && r2.ok && r1.notification.eventId === r2.notification.eventId).toBe(true);
    });
  });
});

describe("Simulator (HMAC-SHA256)", () => {
  const secret = "rahasia-simulator-uji-0123456789";
  const creds: GatewayCredentials = { environment: "sandbox", apiKey: null, webhookSecret: secret };

  it("membuat QR/VA deterministik", async () => {
    const a = await simulatorAdapter.createCharge(creds, { externalId: "OMVI-S1", amount: 1000, channel: "va", bankCode: "BCA", expiresAt, label: "x", now });
    const b = await simulatorAdapter.createCharge(creds, { externalId: "OMVI-S1", amount: 1000, channel: "va", bankCode: "BCA", expiresAt, label: "x", now });
    expect(a.vaNumber).toBe(b.vaNumber);
    expect(a.vaNumber).toMatch(/^8808\d{12}$/);
    const q = await simulatorAdapter.createCharge(creds, { externalId: "OMVI-S2", amount: 2500, channel: "qris", expiresAt, label: "x", now });
    expect(q.qrString).toBe("SIMULATOR-QRIS|OMVI-S2|2500");
  });

  it("webhook bertanda tangan valid, salah, dan diubah", () => {
    const { body, signature } = buildSimulatorWebhook({ eventId: "e1", externalId: "OMVI-S1", status: "paid", amount: 1000, paidAt: now }, secret);
    const raw = new TextEncoder().encode(body);
    const ok = simulatorAdapter.verifyWebhook(raw, headers({ [SIMULATOR_SIGNATURE_HEADER]: signature }), [creds]);
    expect(ok.ok && ok.notification).toMatchObject({ eventId: "e1", externalId: "OMVI-S1", status: "paid", amount: 1000 });
    expect(simulatorAdapter.verifyWebhook(raw, headers({ [SIMULATOR_SIGNATURE_HEADER]: "sha256=" + "0".repeat(64) }), [creds])).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(simulatorAdapter.verifyWebhook(raw, headers(), [creds])).toMatchObject({ ok: false, reason: "bad_signature" });
    const tampered = new TextEncoder().encode(body.replace("1000", "1"));
    expect(simulatorAdapter.verifyWebhook(tampered, headers({ [SIMULATOR_SIGNATURE_HEADER]: signature }), [creds])).toMatchObject({ ok: false, reason: "bad_signature" });
    expect(simulatorAdapter.verifyWebhook(raw, headers({ [SIMULATOR_SIGNATURE_HEADER]: signature }), [{ ...creds, webhookSecret: null }])).toMatchObject({ ok: false, reason: "no_credentials" });
  });
});

describe("getGatewayAdapter", () => {
  it("memilih adapter per provider", () => {
    expect(getGatewayAdapter("simulator").provider).toBe("simulator");
    expect(getGatewayAdapter("midtrans").provider).toBe("midtrans");
    expect(getGatewayAdapter("xendit").provider).toBe("xendit");
  });
});
