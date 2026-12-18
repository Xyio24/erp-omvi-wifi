import { describe, expect, it } from "vitest";
import { deviceLabel } from "./mode-chip";

describe("deviceLabel (ModeStrip)", () => {
  it("menggabungkan jenis dan nama", () => {
    expect(deviceLabel("OLT", "Contoh")).toBe("OLT Contoh");
  });
  it("tanpa spasi di depan bila jenis kosong", () => {
    expect(deviceLabel("", "OLT Contoh")).toBe("OLT Contoh");
  });
  it("tidak mengulang jenis yang sudah ada di nama", () => {
    expect(deviceLabel("OLT", "OLT Contoh")).toBe("OLT Contoh");
    expect(deviceLabel("Router", "router utama")).toBe("router utama");
  });
});
