import { distanceMeters } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { Issues } from "../src/issues";
import { extractTopology } from "../src/topology/extract";
import { row, sheetTime, syntheticWorkbooks, TEST_REFERENCE } from "../src/testing/fixtures";

function extract(opts?: Parameters<typeof syntheticWorkbooks>[0]) {
  const { das, dbAll } = syntheticWorkbooks(opts);
  const issues = new Issues();
  const plan = extractTopology(das, dbAll, issues, { reference: TEST_REFERENCE });
  return { plan, issues };
}

describe("ekstraksi topologi dari export sheet", () => {
  it("area, RK & ODP terbaca dengan kode yang konsisten", () => {
    const { plan, issues } = extract();
    expect(issues.hasErrors).toBe(false);
    expect(plan.areas).toEqual([
      { name: "Desa Uji", shortCode: "TSTM", ponCode: "1.2.3", openedAt: "2026-01-05", builtRkCount: 1, source: { sheet: "DAS AREA", row: 5 } },
    ]);
    expect(plan.rks.map((r) => [r.code, r.rkNo])).toEqual([["TSTM 1.2.3.1", 1]]);
    expect(plan.odps.map((o) => [o.code, o.rkPort])).toEqual([
      ["TSTM 1.2.3.1.1", 1],
      ["TSTM 1.2.3.1.2", 2],
      ["TSTM 1.2.3.1.3", 3],
    ]);
    expect(plan.reference.source).toBe("VITE_MAP_CENTER");
  });

  it("RK: koordinat instalasi diutamakan, redaman & foto lengkap", () => {
    const rk = extract().plan.rks[0]!;
    expect(rk.location).toEqual({ lat: -6.17541, lng: 106.82712 });
    expect(rk.locationRaw).toBe("-6.175410,106.827120");
    expect(rk.inputPowerDbm).toBe(1.5);
    expect(rk.portPowerDbm).toEqual([-9.1, -9.2, -9.3, -9.4, -9.5, -9.6, -9.7, -9.8]);
    expect(rk.cableUsedM).toBe(45);
    expect(rk.distanceM).toBe(40);
    expect(rk.picName).toBe("Teknisi Uji");
    expect(rk.builtAt).toBe("2026-01-07");
    expect(rk.installedAt?.toISOString()).toBe("2026-01-07T03:30:00.000Z");
    expect(rk.photos.map((p) => p.kind)).toEqual(["wo_location", "install_inside", "install_far"]);
  });

  it("ODP terusan, Plus Code, redaman salah ketik & kabel berupa teks", () => {
    const { plan, issues } = extract();
    const odp2 = plan.odps.find((o) => o.code === "TSTM 1.2.3.1.2")!;
    expect(odp2.parentCode).toBe("TSTM 1.2.3.1.1");
    expect(distanceMeters(odp2.location!, { lat: -6.176512, lng: 106.828734 })).toBeLessThan(15);
    expect(odp2.portPowerDbm[0]).toBe(-21.5);
    expect(odp2.cableUsedM).toBeNull();
    expect(odp2.cableNote).toBe("pakai kabel patchcore");
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "DB ODP!S10", ref: "TSTM 1.2.3.1.2" }));
  });

  it("kabel tidak wajar di DB diganti nilai form terbaru; keterangan feed masuk catatan", () => {
    const { plan, issues } = extract();
    const odp3 = plan.odps.find((o) => o.code === "TSTM 1.2.3.1.3")!;
    expect(odp3.cableUsedM).toBe(80);
    expect(odp3.inputPowerDbm).toBe(-9.9);
    expect(odp3.notes).toBe("Keterangan feed: Ambil dari RK");
    expect(odp3.parentCode).toBeNull();
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "DB ODP!AA11" }));
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "info", at: "Form Instalasi ODP!B4" }));
  });

  it("ID pelanggan per port dibaca dan dicek terhadap pola skema lama", () => {
    const { plan, issues } = extract({ odpOverrides: { "TSTM 1.2.3.1.3": { AD: 999999, AL: 1 } } });
    const odp1 = plan.odps.find((o) => o.code === "TSTM 1.2.3.1.1")!;
    expect(odp1.customerCodes).toEqual(["123111", "123112", null, null, null, null, null, null]);
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "DB ODP!AD11", ref: "TSTM 1.2.3.1.3" }));
  });

  it("ID pelanggan yang sama di dua ODP adalah error", () => {
    const { issues } = extract({ odpOverrides: { "TSTM 1.2.3.1.3": { AD: 123111, AL: 1 } } });
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "DB ODP!AD11" }));
  });

  it("kode ODP yang tidak cocok dengan RK & port adalah error", () => {
    const { plan, issues } = extract({ odpOverrides: { "TSTM 1.2.3.1.3": { E: 4 } } });
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "DB ODP!F11" }));
    expect(plan.odps.map((o) => o.code)).not.toContain("TSTM 1.2.3.1.3");
  });

  it("induk ODP terusan yang tidak ada adalah error", () => {
    const { issues } = extract({ odpOverrides: { "TSTM 1.2.3.1.2": { AC: "TSTM 1.2.3.1.8" } } });
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "DB ODP!AC10" }));
  });

  it("form instalasi yang belum divalidasi ke DB dilaporkan", () => {
    const { issues } = extract({ extraFormOdpRows: [row({ A: sheetTime("2026-01-11T10:00:00"), B: "TSTM 1.2.3.1.4" })] });
    expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", ref: "TSTM 1.2.3.1.4" }));
  });

  it("struktur kolom yang berubah menghentikan migrasi", () => {
    expect(() => extract({ brokenRkHeader: true })).toThrow(/Struktur DB RK berubah: M8/);
  });
});
