import { describe, expect, it } from "vitest";
import { alarmMapQuery, canViewAlarms } from "./api";

describe("akses alarm di peta", () => {
  it("hanya owner, super_admin, admin, noc yang boleh", () => {
    for (const r of ["owner", "super_admin", "admin", "noc"]) expect(canViewAlarms([r])).toBe(true);
    for (const r of ["kasir", "teknisi", "sales"]) expect(canViewAlarms([r])).toBe(false);
    expect(canViewAlarms([])).toBe(false);
  });

  it("query dinonaktifkan untuk peran tanpa akses", () => {
    expect(alarmMapQuery(false).enabled).toBe(false);
    expect(alarmMapQuery(true).enabled).toBe(true);
  });
});
