import { describe, expect, it } from "vitest";
import { activeTab, isFocusPath, statusStrip, tekRouteTitle } from "./shell-model";

const empty = { total: 0, pending: 0, failed: 0, conflict: 0 };

describe("isFocusPath", () => {
  it("hanya form hasil kerja yang menyembunyikan bilah tab", () => {
    expect(isFocusPath("/teknisi/wo/abc/isi")).toBe(true);
    expect(isFocusPath("/teknisi/wo/abc/isi/")).toBe(true);
    expect(isFocusPath("/teknisi/wo/abc")).toBe(false);
    expect(isFocusPath("/teknisi")).toBe(false);
    expect(isFocusPath("/teknisi/antrean")).toBe(false);
  });
});

describe("tekRouteTitle", () => {
  it("judul tab per jalur", () => {
    expect(tekRouteTitle("/teknisi")).toBe("Tugas Saya");
    expect(tekRouteTitle("/teknisi/")).toBe("Tugas Saya");
    expect(tekRouteTitle("/teknisi/antrean")).toBe("Antrean");
    expect(tekRouteTitle("/teknisi/akun")).toBe("Akun");
    expect(tekRouteTitle("/teknisi/wo/abc")).toBe("Detail work order");
    expect(tekRouteTitle("/teknisi/wo/abc/isi")).toBe("Isi hasil kerja");
  });
});

describe("activeTab", () => {
  it("halaman tab = aria-current page; detail WO menyalakan Tugas sebagai bagian", () => {
    expect(activeTab("/teknisi")).toEqual({ tab: "tugas", current: "page" });
    expect(activeTab("/teknisi/")).toEqual({ tab: "tugas", current: "page" });
    expect(activeTab("/teknisi/wo/abc")).toEqual({ tab: "tugas", current: "true" });
    expect(activeTab("/teknisi/antrean")).toEqual({ tab: "antrean", current: "page" });
    expect(activeTab("/teknisi/akun")).toEqual({ tab: "akun", current: "page" });
    expect(activeTab("/customers")).toBeNull();
  });
});

describe("statusStrip", () => {
  it("versi baru menang atas semuanya", () => {
    expect(statusStrip({ online: false, updateReady: true, loaded: true, summary: { ...empty, total: 2, pending: 2 } })).toEqual({
      kind: "update",
      text: "Versi baru tersedia.",
    });
  });

  it("tanpa sinyal menyebut jumlah kiriman yang menunggu", () => {
    expect(statusStrip({ online: false, updateReady: false, loaded: true, summary: empty }).text).toBe("Tidak ada sinyal. Isian tetap tersimpan di HP.");
    const s = statusStrip({ online: false, updateReady: false, loaded: true, summary: { ...empty, total: 3, pending: 3 } });
    expect(s).toEqual({ kind: "offline", text: "Tidak ada sinyal. Isian tetap tersimpan di HP. 3 kiriman menunggu." });
  });

  it("kiriman bentrok/ditolak lebih penting dari yang menunggu", () => {
    expect(statusStrip({ online: true, updateReady: false, loaded: true, summary: { total: 3, pending: 1, conflict: 1, failed: 1 } })).toEqual({
      kind: "problem",
      text: "1 menunggu sinyal · 1 bentrok · 1 ditolak",
    });
    expect(statusStrip({ online: true, updateReady: false, loaded: true, summary: { ...empty, total: 2, pending: 2 } }).kind).toBe("queue");
  });

  it("tidak mengklaim kosong sebelum antrean terbaca", () => {
    expect(statusStrip({ online: true, updateReady: false, loaded: false, summary: empty }).kind).toBe("checking");
    expect(statusStrip({ online: true, updateReady: false, loaded: true, summary: empty })).toEqual({ kind: "ok", text: "Tidak ada kiriman tertunda." });
  });
});
