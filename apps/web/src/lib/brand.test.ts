import { describe, expect, it } from "vitest";
import { markColors, markSvg } from "../components/brand/mark";
import { parseBrand } from "./brand";
import { PALETTE } from "./palette";

describe("parseBrand", () => {
  it("menerima respons sesuai kontrak", () => {
    expect(parseBrand({ companyName: " OMVI NET ", logoUrl: "/api/public/company/logo?v=3" })).toEqual({
      companyName: "OMVI NET",
      logoUrl: "/api/public/company/logo?v=3",
    });
    expect(parseBrand({ companyName: "Perusahaan Contoh", logoUrl: null })).toEqual({ companyName: "Perusahaan Contoh", logoUrl: null });
  });

  it("logo dari luar origin atau skema lain tidak pernah dipakai sebagai src", () => {
    expect(parseBrand({ companyName: "X", logoUrl: "https://example.test/logo.png" })?.logoUrl).toBeNull();
    expect(parseBrand({ companyName: "X", logoUrl: "javascript:alert(1)" })?.logoUrl).toBeNull();
    expect(parseBrand({ companyName: "X", logoUrl: "//example.test/api/public/x" })?.logoUrl).toBeNull();
  });

  it("bentuk salah menghasilkan null (logo prototipe)", () => {
    expect(parseBrand(null)).toBeNull();
    expect(parseBrand({ logoUrl: "/api/public/company/logo" })).toBeNull();
  });
});

describe("tanda prototipe", () => {
  it("SVG statis memakai warna palet: ubin ink, garis putih, simpul akhir aksen", () => {
    const svg = markSvg(markColors(PALETTE));
    expect(svg).toContain(`fill="${PALETTE.ink}"`);
    expect(svg).toContain(`fill="${PALETTE.primary}"`);
    expect(svg).toContain(`stroke="${PALETTE.surface}"`);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  });

  it("ikon maskable tanpa sudut membulat dan isi diperkecil ke zona aman", () => {
    const svg = markSvg(markColors(PALETTE), { size: 512, scale: 0.72, rounded: false });
    expect(svg).toContain('rx="0"');
    expect(svg).toContain("scale(0.72)");
    expect(svg).toContain('width="512"');
  });
});
