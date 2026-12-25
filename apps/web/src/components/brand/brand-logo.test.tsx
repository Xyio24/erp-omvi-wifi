import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandLogo } from "./brand-logo";

function imgOf(html: string) {
  const m = /<img[^>]*>/.exec(html);
  if (!m) throw new Error("tidak ada <img>");
  return m[0];
}

describe("BrandLogo: kotak logo tetap supaya kepala kuitansi tidak bergeser saat gambar tiba", () => {
  it("kuitansi A5: atribut 112x64 sama dengan kelas w-28 h-16, bukan w-auto", () => {
    const img = imgOf(renderToStaticMarkup(<BrandLogo variant="receipt-a5" logoUrl="/api/public/company/logo" name="Contoh Net" />));
    expect(img).toContain('width="112"');
    expect(img).toContain('height="64"');
    expect(img).toMatch(/class="[^"]*\bh-16\b/);
    expect(img).toMatch(/class="[^"]*\bw-28\b/);
    expect(img).not.toMatch(/class="[^"]*\bw-auto\b/);
    expect(img).toContain("object-contain");
  });

  it("struk 58mm: kotak 30mm x 36px tetap, bukan max-h", () => {
    const img = imgOf(renderToStaticMarkup(<BrandLogo variant="receipt-58" logoUrl="/api/public/company/logo" />));
    expect(img).toContain('width="113"');
    expect(img).toContain('height="36"');
    expect(img).toMatch(/class="[^"]*\bh-9\b/);
    expect(img).toMatch(/class="[^"]*\bw-\[30mm\]/);
  });

  it("tanpa logo unggahan tampil tanda prototipe 64px tanpa gambar", () => {
    const html = renderToStaticMarkup(<BrandLogo variant="receipt-a5" logoUrl={null} name="Contoh Net" />);
    expect(html).not.toContain("<img");
    expect(html).toContain('width="64"');
  });
});
