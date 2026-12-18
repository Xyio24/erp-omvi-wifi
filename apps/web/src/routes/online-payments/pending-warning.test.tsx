import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OnlineChargeCheckFailed } from "./pending-warning";

describe("tagihan online tertunda: galat pemeriksaan", () => {
  it("tampil sebagai alert dengan peringatan pembayaran ganda dan Coba lagi", () => {
    const html = renderToStaticMarkup(<OnlineChargeCheckFailed onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("tidak bisa diperiksa");
    expect(html).toContain("terbayar dua kali");
    expect(html).toContain("Coba lagi");
  });
});
