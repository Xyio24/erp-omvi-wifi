import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAYMENT_GATEWAY_SETTINGS,
  decideSettlement,
  estimateProviderFee,
  gatewayCheckoutAmount,
  gatewayKeyIssue,
  gatewayPublicSettings,
  gatewayReference,
  isChargeOpen,
  isChargeStale,
  needsStatusPoll,
  nextStatusAfterNotice,
  paymentGatewaySettingsSchema,
  reconcileGatewayRows,
  summarizeFindings,
  type ReconciliationRow,
} from "../src";

const now = new Date("2026-12-15T05:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

describe("pengaturan payment_gateway", () => {
  it("bawaan: provider none (mati) dan sah menurut skema", () => {
    expect(paymentGatewaySettingsSchema.parse({})).toMatchObject({ provider: "none", environment: "sandbox", adminFee: 0, recordProviderFee: false });
    expect(paymentGatewaySettingsSchema.safeParse(DEFAULT_PAYMENT_GATEWAY_SETTINGS).success).toBe(true);
  });

  it("menolak provider aktif tanpa kanal atau tanpa bank untuk VA", () => {
    const base = { ...DEFAULT_PAYMENT_GATEWAY_SETTINGS, provider: "simulator" as const };
    expect(paymentGatewaySettingsSchema.safeParse({ ...base, channels: { qris: false, va: false } }).success).toBe(false);
    expect(paymentGatewaySettingsSchema.safeParse({ ...base, channels: { qris: false, va: true }, banks: [] }).success).toBe(false);
    expect(paymentGatewaySettingsSchema.safeParse({ ...base, channels: { qris: true, va: false }, banks: [] }).success).toBe(true);
  });

  it("tidak menampilkan simulator di production ke pelanggan", () => {
    const sim = { ...DEFAULT_PAYMENT_GATEWAY_SETTINGS, provider: "simulator" as const, cashAccountId: "00000000-0000-4000-8000-000000000001" };
    expect(gatewayPublicSettings({ ...sim, environment: "production" }, true).enabled).toBe(false);
    expect(gatewayPublicSettings({ ...sim, environment: "sandbox" }, true).enabled).toBe(true);
  });

  it("membatasi masa berlaku, biaya admin, dan kode bank", () => {
    expect(paymentGatewaySettingsSchema.safeParse({ expiryMinutes: 1 }).success).toBe(false);
    expect(paymentGatewaySettingsSchema.safeParse({ adminFee: -1 }).success).toBe(false);
    expect(paymentGatewaySettingsSchema.safeParse({ adminFee: 1_000_000 }).success).toBe(false);
    expect(paymentGatewaySettingsSchema.safeParse({ banks: ["XYZ"] }).success).toBe(false);
  });
});

describe("gatewayPublicSettings", () => {
  const sim = { ...DEFAULT_PAYMENT_GATEWAY_SETTINGS, provider: "simulator" as const, cashAccountId: "6f0c3c0e-6e0e-4b8e-9f4e-0e3c3b2a1a11" };
  it("mati bila provider none, akun kas kosong, atau kunci provider sungguhan belum ada", () => {
    expect(gatewayPublicSettings(DEFAULT_PAYMENT_GATEWAY_SETTINGS, true).enabled).toBe(false);
    expect(gatewayPublicSettings({ ...sim, cashAccountId: null }, true).enabled).toBe(false);
    expect(gatewayPublicSettings({ ...sim, provider: "midtrans" }, false).enabled).toBe(false);
    expect(gatewayPublicSettings({ ...sim, provider: "midtrans" }, true).enabled).toBe(true);
  });
  it("simulator tidak butuh kunci; hanya kanal & bank yang diaktifkan yang muncul", () => {
    const pub = gatewayPublicSettings({ ...sim, banks: ["BCA", "BNI"] }, false);
    expect(pub).toEqual({ enabled: true, channels: ["qris", "va"], banks: [{ code: "BCA", name: "BCA" }, { code: "BNI", name: "BNI" }] });
    expect(gatewayPublicSettings({ ...sim, channels: { qris: true, va: false } }, false)).toEqual({ enabled: true, channels: ["qris"], banks: [] });
  });
});

describe("nominal", () => {
  it("harga paket x periode + biaya admin", () => {
    expect(gatewayCheckoutAmount({ unitPrice: 150_000, periods: 3, adminFee: 2500 })).toEqual({ baseAmount: 450_000, adminFee: 2500, totalAmount: 452_500 });
    expect(gatewayCheckoutAmount({ unitPrice: 100_000, periods: 1, adminFee: 0 }).totalAmount).toBe(100_000);
  });
  it("menolak input tidak valid", () => {
    expect(() => gatewayCheckoutAmount({ unitPrice: 0, periods: 1, adminFee: 0 })).toThrow();
    expect(() => gatewayCheckoutAmount({ unitPrice: 100_000, periods: 13, adminFee: 0 })).toThrow();
    expect(() => gatewayCheckoutAmount({ unitPrice: 100_000, periods: 1, adminFee: -5 })).toThrow();
  });
  it("perkiraan biaya provider: 0 bila tidak dicatat, tetap + persen dibulatkan", () => {
    const cfg = { recordProviderFee: true, providerFee: { qris: { fixed: 0, percentBps: 70 }, va: { fixed: 4000, percentBps: 0 } } };
    expect(estimateProviderFee({ ...cfg, recordProviderFee: false }, "qris", 100_000)).toBe(0);
    expect(estimateProviderFee(cfg, "qris", 100_000)).toBe(700);
    expect(estimateProviderFee(cfg, "qris", 150_001)).toBe(1050);
    expect(estimateProviderFee(cfg, "va", 100_000)).toBe(4000);
  });
});

describe("decideSettlement", () => {
  const ok = { charge: { status: "pending" as const, amount: 150_000 }, notifiedAmount: 150_000, periodPaidElsewhere: false, environmentMatches: true };
  it("lunas dengan nominal & lingkungan cocok diposting", () => {
    expect(decideSettlement(ok)).toEqual({ action: "post" });
  });
  it("charge kedaluwarsa atau gagal yang dibayar belakangan tetap diposting bila tanpa konflik", () => {
    expect(decideSettlement({ ...ok, charge: { status: "expired", amount: 150_000 } })).toEqual({ action: "post" });
    expect(decideSettlement({ ...ok, charge: { status: "failed", amount: 150_000 } })).toEqual({ action: "post" });
  });
  it("kedaluwarsa tetapi periode sudah dibayar di kasir -> tinjauan (pengembalian dana)", () => {
    expect(decideSettlement({ ...ok, charge: { status: "expired", amount: 150_000 }, periodPaidElsewhere: true })).toEqual({ action: "review", reason: "period_paid" });
  });
  it("nominal berbeda atau tidak ada -> tinjauan, tidak pernah diposting", () => {
    expect(decideSettlement({ ...ok, notifiedAmount: 149_999 })).toEqual({ action: "review", reason: "amount_mismatch" });
    expect(decideSettlement({ ...ok, notifiedAmount: 150_001 })).toEqual({ action: "review", reason: "amount_mismatch" });
    expect(decideSettlement({ ...ok, notifiedAmount: null })).toEqual({ action: "review", reason: "amount_mismatch" });
  });
  it("lingkungan berbeda -> tinjauan", () => {
    expect(decideSettlement({ ...ok, environmentMatches: false })).toEqual({ action: "review", reason: "environment_mismatch" });
  });
  it("sudah lunas / sudah ditinjau tidak diproses ulang", () => {
    expect(decideSettlement({ ...ok, charge: { status: "paid", amount: 150_000 } })).toEqual({ action: "ignore", result: "already_paid" });
    expect(decideSettlement({ ...ok, charge: { status: "review", amount: 150_000 } })).toEqual({ action: "ignore", result: "review" });
  });
});

describe("status & polling", () => {
  it("hanya charge pending yang berubah oleh notifikasi kedaluwarsa/gagal", () => {
    expect(nextStatusAfterNotice("pending", "expired")).toBe("expired");
    expect(nextStatusAfterNotice("pending", "failed")).toBe("failed");
    expect(nextStatusAfterNotice("paid", "expired")).toBeNull();
    expect(nextStatusAfterNotice("review", "failed")).toBeNull();
  });
  it("isChargeOpen / isChargeStale", () => {
    expect(isChargeOpen({ status: "pending", expiresAt: new Date(now.getTime() + 1000) }, now)).toBe(true);
    expect(isChargeOpen({ status: "pending", expiresAt: new Date(now.getTime() - 1000) }, now)).toBe(false);
    expect(isChargeStale({ status: "pending", expiresAt: new Date(now.getTime() - 1000) }, now)).toBe(true);
    expect(isChargeStale({ status: "paid", expiresAt: new Date(now.getTime() - 1000) }, now)).toBe(false);
  });
  it("needsStatusPoll: cukup lama dan belum dicek baru-baru ini", () => {
    expect(needsStatusPoll({ status: "pending", createdAt: minutesAgo(5), lastPolledAt: null }, 15, now)).toBe(false);
    expect(needsStatusPoll({ status: "pending", createdAt: minutesAgo(30), lastPolledAt: null }, 15, now)).toBe(true);
    expect(needsStatusPoll({ status: "pending", createdAt: minutesAgo(30), lastPolledAt: minutesAgo(5) }, 15, now)).toBe(false);
    expect(needsStatusPoll({ status: "pending", createdAt: minutesAgo(30), lastPolledAt: minutesAgo(20) }, 15, now)).toBe(true);
    expect(needsStatusPoll({ status: "paid", createdAt: minutesAgo(30), lastPolledAt: null }, 15, now)).toBe(false);
  });
});

describe("rekonsiliasi", () => {
  const row = (over: Partial<ReconciliationRow>): ReconciliationRow => ({
    chargeId: "c1",
    externalId: "OMVI-AAAA",
    chargeStatus: "paid",
    expiresAt: minutesAgo(60),
    baseAmount: 150_000,
    paymentId: "p1",
    paymentCode: "PAY-1",
    paymentAmount: 150_000,
    paymentVoided: false,
    cashInCount: 1,
    cashInTotal: 150_000,
    ...over,
  });
  it("semua cocok -> tanpa temuan", () => {
    expect(reconcileGatewayRows([row({})], now)).toEqual([]);
  });
  it("mendeteksi tiap jenis selisih", () => {
    const issues = (r: ReconciliationRow) => reconcileGatewayRows([r], now).map((f) => f.issue);
    expect(issues(row({ paymentId: null, paymentCode: null, paymentAmount: null }))).toEqual(["paid_without_payment"]);
    expect(issues(row({ paymentAmount: 100_000, cashInTotal: 100_000 }))).toEqual(["payment_amount_mismatch"]);
    expect(issues(row({ cashInCount: 0, cashInTotal: 0 }))).toEqual(["payment_without_cash"]);
    expect(issues(row({ cashInTotal: 140_000 }))).toEqual(["cash_amount_mismatch"]);
    expect(issues(row({ paymentVoided: true }))).toEqual(["payment_voided"]);
    expect(issues(row({ chargeStatus: "review", paymentId: null, paymentCode: null, paymentAmount: null }))).toEqual(["needs_review"]);
    expect(issues(row({ chargeStatus: "pending", expiresAt: minutesAgo(20), paymentId: null, paymentCode: null, paymentAmount: null }))).toEqual(["stuck_pending"]);
    expect(issues(row({ chargeStatus: "pending", expiresAt: new Date(now.getTime() + 60_000), paymentId: null, paymentCode: null, paymentAmount: null }))).toEqual([]);
    expect(issues(row({ chargeId: null, externalId: null, chargeStatus: null }))).toEqual(["payment_without_charge"]);
  });
  it("ringkasan hitungan per jenis", () => {
    const f = reconcileGatewayRows([row({ cashInCount: 0, cashInTotal: 0 }), row({ cashInCount: 0, cashInTotal: 0, chargeId: "c2" })], now);
    expect(summarizeFindings(f)).toEqual({ payment_without_cash: 2 });
  });
});

describe("referensi & kunci API", () => {
  it("referensi dari hex acak", () => {
    expect(gatewayReference("0123456789abcdef0123")).toBe("OMVI-0123456789ABCDEF0123");
    expect(() => gatewayReference("xyz")).toThrow();
    expect(() => gatewayReference("0123")).toThrow();
  });
  it("kunci produksi tidak boleh masuk lingkungan sandbox dan sebaliknya", () => {
    expect(gatewayKeyIssue("midtrans", "sandbox", "SB-Mid-server-abcdefghijklmnop")).toBeNull();
    expect(gatewayKeyIssue("midtrans", "production", "Mid-server-abcdefghijklmnop")).toBeNull();
    expect(gatewayKeyIssue("midtrans", "sandbox", "Mid-server-abcdefghijklmnop")).toMatch(/produksi/);
    expect(gatewayKeyIssue("midtrans", "production", "SB-Mid-server-abcdefghijklmnop")).toMatch(/sandbox/);
    expect(gatewayKeyIssue("midtrans", "sandbox", "bukan-kunci-midtrans-sama-sekali")).toMatch(/Midtrans/);
    expect(gatewayKeyIssue("xendit", "sandbox", "xnd_development_abcdefghijklmnop")).toBeNull();
    expect(gatewayKeyIssue("xendit", "production", "xnd_development_abcdefghijklmnop")).toMatch(/development/);
    expect(gatewayKeyIssue("xendit", "sandbox", "xnd_production_abcdefghijklmnop")).toMatch(/produksi/);
    expect(gatewayKeyIssue("xendit", "sandbox", "xnd_development_abc def")).toMatch(/spasi/);
  });
});
