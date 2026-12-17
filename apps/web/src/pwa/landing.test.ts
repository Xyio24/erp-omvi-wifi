import { describe, expect, it } from "vitest";
import { isInternalPath, landingPath } from "./landing";

describe("tujuan setelah login", () => {
  it("teknisi di HP masuk ke PWA", () => {
    expect(landingPath({ roles: ["teknisi"], isPhone: true })).toBe("/teknisi");
  });
  it("teknisi di komputer tetap ke dashboard", () => {
    expect(landingPath({ roles: ["teknisi"], isPhone: false })).toBe("/");
  });
  it("peran kantor tidak dialihkan walau di HP", () => {
    expect(landingPath({ roles: ["teknisi", "admin"], isPhone: true })).toBe("/");
    expect(landingPath({ roles: ["owner"], isPhone: true })).toBe("/");
    expect(landingPath({ roles: [], isPhone: true })).toBe("/");
  });
  it("tujuan eksplisit internal diutamakan; eksternal ditolak", () => {
    expect(landingPath({ roles: ["teknisi"], isPhone: true, redirectTo: "/work-orders/abc" })).toBe("/work-orders/abc");
    expect(landingPath({ roles: ["teknisi"], isPhone: true, redirectTo: "//evil.example" })).toBe("/teknisi");
    expect(landingPath({ roles: ["teknisi"], isPhone: true, redirectTo: "https://evil.example" })).toBe("/teknisi");
  });
  it("tujuan dengan backslash atau karakter kontrol ditolak (open redirect)", () => {
    for (const bad of ["/\\evil.example", "/\\\\evil.example", "/ok\\..\\x", "/tab\there", "/baris\nbaru", "javascript:alert(1)", ""]) {
      expect(isInternalPath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isInternalPath("/customers?x=1#a")).toBe(true);
  });
});
