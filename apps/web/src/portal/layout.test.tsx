import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { activePortalPath, PortalNav, portalTitle } from "./layout";

describe("menu portal", () => {
  it("item aktif mengikuti path, termasuk halaman turunan", () => {
    expect(activePortalPath("/portal")).toBe("/portal");
    expect(activePortalPath("/portal/bayar")).toBe("/portal/bayar");
    expect(activePortalPath("/portal/gangguan/00000000-0000-4000-8000-000000000001")).toBe("/portal/gangguan");
    expect(activePortalPath("/portal/tidak-ada")).toBe("/portal");
    // "/portal/bayaran" bukan turunan "/portal/bayar"
    expect(activePortalPath("/portal/bayaran")).toBe("/portal");
  });

  it("judul tab tiap halaman", () => {
    expect(portalTitle("/portal")).toBe("Beranda");
    expect(portalTitle("/portal/pembayaran")).toBe("Riwayat pembayaran");
    expect(portalTitle("/portal/wifi")).toBe("Ganti WiFi");
    expect(portalTitle("/portal/profil")).toBe("Akun saya");
  });

  it("satu elemen nav bernama Menu portal, item aktif bertanda aria-current dan tidak hanya warna", () => {
    const html = renderToStaticMarkup(<PortalNav path="/portal/wifi" />);
    expect(html.match(/<nav /g)).toHaveLength(1);
    expect(html).toContain('aria-label="Menu portal"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page" class="[^"]*font-semibold[^"]*"[^>]*>.*?WiFi/);
    // Bilah bawah di HP, bilah atas lengket mulai 640px: elemen yang sama
    expect(html).toContain("fixed inset-x-0 bottom-0");
    expect(html).toContain("sm:sticky");
    for (const label of ["Beranda", "Bayar", "Riwayat", "Gangguan", "WiFi", "Akun"]) expect(html).toContain(`>${label}</span>`);
    expect(html).not.toMatch(/(slate|brand|gray)-\d/);
  });
});
