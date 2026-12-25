import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PaymentDetail } from "../../lib/types";
import { ReceiptA5, ReceiptThermal } from "./receipt";

/** Pembayaran fiktif secukupnya untuk uji tampilan kuitansi. */
function payment(company: PaymentDetail["company"]): PaymentDetail {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    code: "KW-2612-0001",
    paidAt: "2026-12-17T03:00:00.000Z",
    customerCode: "TSTM-0001",
    customerName: "Pelanggan Contoh",
    customerAddress: "Jl. Contoh No. 1",
    pppoeUsername: "TSTM-0001",
    packageName: "15 Mbps",
    packageSpeedMbps: 15,
    periods: 1,
    periodStart: "2026-12-10",
    periodEnd: "2027-01-09",
    method: "cash",
    cashAccountName: "Kas Tunai",
    amount: 150_000,
    normalAmount: null,
    cashierName: "Kasir Contoh",
    source: "cashier",
    voidedAt: null,
    notes: null,
    company,
  } as unknown as PaymentDetail;
}

const full = { name: "OMVI Contoh", phone: "081200000000", address: "Jl. Perusahaan Contoh No. 9\nJakarta", logoUrl: "/api/company/logo?v=1" };
const bare = { name: "OMVI Contoh", phone: "", address: "", logoUrl: null };

describe("kuitansi: alamat dan logo perusahaan (#54)", () => {
  it("A5 menampilkan alamat dan logo", () => {
    const html = renderToStaticMarkup(<ReceiptA5 p={payment(full)} />);
    expect(html).toContain("Jl. Perusahaan Contoh No. 9");
    expect(html).toContain('src="/api/company/logo?v=1"');
    // Kotak tetap 112x64 (bukan w-auto): kepala tidak berubah lebar saat gambar tiba (gerbang v2b F1)
    expect(html).toContain("h-16 w-28");
    expect(html).not.toContain("w-auto");
    expect(html).not.toContain("grayscale");
  });

  it("struk 58 mm menampilkan alamat dan logo kecil hitam-putih", () => {
    const html = renderToStaticMarkup(<ReceiptThermal p={payment(full)} />);
    expect(html).toContain("Jl. Perusahaan Contoh No. 9");
    expect(html).toContain('src="/api/company/logo?v=1"');
    expect(html).toContain("h-9 w-[30mm]");
    expect(html).toContain("grayscale");
  });

  it("tanpa alamat dan logo, kuitansi tetap tampil tanpa gambar", () => {
    for (const html of [renderToStaticMarkup(<ReceiptA5 p={payment(bare)} />), renderToStaticMarkup(<ReceiptThermal p={payment(bare)} />)]) {
      expect(html).toContain("OMVI Contoh");
      expect(html).not.toContain("<img");
      // Cadangan: tanda logo prototipe (owner A4) sebagai SVG inline bernama, bukan berkas gambar
      expect(html).toMatch(/<svg[^>]*role="img"[^>]*aria-label="Logo OMVI Contoh"/);
    }
    // Struk 58 mm: tanda prototipe juga hitam-putih
    expect(renderToStaticMarkup(<ReceiptThermal p={payment(bare)} />)).toContain("grayscale");
    expect(renderToStaticMarkup(<ReceiptA5 p={payment(bare)} />)).not.toContain("grayscale");
  });

  it("cetak hanya hitam dan abu tua: label #374151, stempel batal tanpa merah", () => {
    const voided = { ...payment(full), voidedAt: "2026-12-18T02:00:00.000Z", voidReason: "Salah input" } as PaymentDetail;
    const html = renderToStaticMarkup(<ReceiptA5 p={voided} />);
    expect(html).toContain('class="text-mark-neutral">ID pelanggan</dt>');
    expect(html).toContain("Dibatalkan");
    expect(html).toContain("Salah input");
    expect(html).toContain("Terbilang: Seratus lima puluh ribu rupiah");
    expect(html).not.toMatch(/(red|green|amber|blue|slate|brand)-\d/);
    expect(renderToStaticMarkup(<ReceiptThermal p={voided} />)).not.toMatch(/(red|green|amber|blue|slate|brand)-\d/);
  });

  it("teks alamat di-escape (bukan HTML mentah)", () => {
    const html = renderToStaticMarkup(<ReceiptA5 p={payment({ ...full, address: "<script>alert(1)</script>" })} />);
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
  });
});
