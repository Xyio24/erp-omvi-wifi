import { CHARGE_STATUSES } from "@omvi/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CHARGE_STATUS, ChargePayload, ChargeStatusBadge, chargeMessageText, GatewayOffNotice } from "./charge-view";
import { QrCode } from "./qr-code";
import type { OnlineCharge } from "./types";

/** Tagihan online fiktif secukupnya untuk uji tampilan. */
function charge(patch: Partial<OnlineCharge>): OnlineCharge {
  return {
    id: "00000000-0000-4000-8000-000000000201",
    provider: "simulator",
    environment: "sandbox",
    externalId: "OMVI-TEST-0001",
    subscriptionId: "00000000-0000-4000-8000-000000000101",
    customerId: "00000000-0000-4000-8000-000000000100",
    customerCode: "TSTM-0001",
    customerName: "Pelanggan Contoh",
    pppoeUsername: "TSTM-0001",
    periods: 1,
    baseAmount: 150_000,
    adminFee: 0,
    amount: 150_000,
    channel: "va",
    bankCode: "bca",
    vaNumber: "1234500000000001",
    billerCode: null,
    qrString: null,
    payUrl: null,
    status: "pending",
    expiresAt: "2026-12-11T03:00:00.000Z",
    createdAt: "2026-12-10T03:00:00.000Z",
    paidAt: null,
    paymentId: null,
    paymentCode: null,
    requestSource: "staff",
    reviewReason: null,
    resolvedAt: null,
    failureReason: null,
    resolutionNote: null,
    ...patch,
  } as unknown as OnlineCharge;
}

describe("tagihan online: status", () => {
  it("setiap status punya keluarga semantik; tidak ada ungu/info sebagai status", () => {
    for (const s of CHARGE_STATUSES) {
      expect(CHARGE_STATUS[s]).toBeDefined();
      expect(["success", "warning", "danger", "neutral"]).toContain(CHARGE_STATUS[s].family);
    }
    expect(CHARGE_STATUS.review.family).toBe("warning");
    expect(CHARGE_STATUS.paid.family).toBe("success");
  });

  it("badge memakai StatusTag dengan glyph tersembunyi dari pembaca layar", () => {
    const html = renderToStaticMarkup(<ChargeStatusBadge charge={{ status: "paid", reviewReason: null, resolvedAt: null }} />);
    expect(html).toContain("Lunas");
    expect(html).toContain('aria-hidden="true"');
  });
});

describe("tagihan online: tampilan", () => {
  it("VA: total sebagai angka kunci, nomor VA, tanpa huruf besar paksa", () => {
    const html = renderToStaticMarkup(<ChargePayload charge={charge({})} />);
    expect(html).toContain("Total bayar, VA");
    expect(html).toContain("1234500000000001");
    expect(html).toContain("Salin nomor");
    expect(html).toContain("Salin teks untuk dikirim ke pelanggan");
    expect(html).not.toContain("uppercase");
  });

  it("QR digambar dengan currentColor (tanpa hex di TSX) dan berlabel", () => {
    const html = renderToStaticMarkup(<QrCode text="00020101021226590014ID.CO.QRIS.WWW" size={120} />);
    expect(html).toContain('aria-label="Kode QRIS"');
    expect(html).toContain('fill="currentColor"');
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it("catatan gateway mati memakai teks ink di atas tint, bukan teks kuning", () => {
    const html = renderToStaticMarkup(<GatewayOffNotice>Pembayaran online belum aktif.</GatewayOffNotice>);
    expect(html).toContain("bg-warning-tint");
    expect(html).toContain("text-ink");
    expect(html).not.toMatch(/amber-/);
  });

  it("teks pesan untuk pelanggan memuat nominal dan nomor VA", () => {
    const text = chargeMessageText(charge({}));
    expect(text).toContain("Pelanggan Contoh");
    expect(text).toContain("1234500000000001");
  });
});
