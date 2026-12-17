import { describe, expect, it } from "vitest";
import portalManifest from "../public/portal.webmanifest?raw";
import { headPlanFor, PORTAL_APP_TITLE, PORTAL_MANIFEST } from "./head-links";
import { isPublicPath } from "./public/paths";

const plan = (path: string) => headPlanFor(path, isPublicPath(path));

describe("manifest per bagian situs (D19a, Q5)", () => {
  it("halaman publik tidak bisa dipasang sebagai aplikasi teknisi", () => {
    for (const p of ["/isolir", "/cek-tagihan", "/cek-tagihan/"]) {
      expect(plan(p)).toEqual({ manifest: null, appleTitle: null, installable: false });
    }
  });

  it("portal memakai manifest OMVI NET sendiri", () => {
    for (const p of ["/portal", "/portal/", "/portal/bayar", "/portal/masuk"]) {
      expect(plan(p)).toEqual({ manifest: PORTAL_MANIFEST, appleTitle: PORTAL_APP_TITLE, installable: true });
    }
  });

  it("aplikasi staf dan teknisi tetap memakai index.html apa adanya", () => {
    for (const p of ["/", "/login", "/teknisi", "/customers/abc", "/portalan"]) {
      expect(plan(p)).toEqual({ manifest: undefined, appleTitle: undefined, installable: true });
    }
  });

  it("manifest portal: start_url di dalam scope, ikon prototipe, warna putih", () => {
    const m = JSON.parse(portalManifest) as Record<string, unknown>;
    expect(m.name).toBe("OMVI NET");
    expect(m.start_url).toBe("/portal");
    // scope "/portal" (bukan "/portal/"): start_url "/portal" dan tautan Beranda "/portal" harus berada di dalam scope
    expect(String(m.start_url).startsWith(String(m.scope))).toBe(true);
    expect("/portal/bayar".startsWith(String(m.scope))).toBe(true);
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toBe("#FFFFFF");
    expect(m.background_color).toBe("#FFFFFF");
    const icons = m.icons as { src: string; sizes: string; purpose: string }[];
    expect(icons.map((i) => i.src)).toEqual(expect.arrayContaining(["/icon-192.png", "/icon-512.png", "/icon-maskable-512.png"]));
  });
});
