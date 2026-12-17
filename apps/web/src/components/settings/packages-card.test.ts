import { describe, expect, it } from "vitest";
import { packageFormProblems } from "./packages-card";

const ok = { name: "20 Mbps", speedMbps: "20", price: "175000", mikrotikProfile: "20 Mbps", active: true };

describe("form paket layanan", () => {
  it("isian lengkap tidak punya masalah", () => {
    expect(packageFormProblems(ok)).toEqual([]);
    expect(packageFormProblems({ ...ok, price: "0" })).toEqual([]);
  });

  it("profil MikroTik kosong atau spasi saja ditolak", () => {
    expect(packageFormProblems({ ...ok, mikrotikProfile: "" })).toContain("Profil MikroTik wajib diisi");
    expect(packageFormProblems({ ...ok, mikrotikProfile: "   " })).toContain("Profil MikroTik wajib diisi");
  });

  it("nama, kecepatan, dan harga divalidasi", () => {
    expect(packageFormProblems({ ...ok, name: " " })).toContain("Nama paket wajib diisi");
    for (const speedMbps of ["", "0", "-5", "1.5", "abc", "10001"]) expect(packageFormProblems({ ...ok, speedMbps }).join()).toContain("Kecepatan");
    for (const price of ["", "-1", "1.000", "Rp1000"]) expect(packageFormProblems({ ...ok, price }).join()).toContain("Harga");
  });
});
