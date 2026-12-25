import { describe, expect, it } from "vitest";
import { staffMatches } from "./staff-search";

const s = { name: "Pegawai Contoh", email: "pegawai@test.local", phone: "081200000001", roles: ["teknisi" as const, "kasir" as const] };

describe("cari pegawai", () => {
  it("cocok ke nama, email, nomor, dan nama role", () => {
    expect(staffMatches(s, "")).toBe(true);
    expect(staffMatches(s, "contoh")).toBe(true);
    expect(staffMatches(s, "TEST.LOCAL")).toBe(true);
    expect(staffMatches(s, "0812")).toBe(true);
    expect(staffMatches(s, "kasir")).toBe(true);
    expect(staffMatches(s, "noc")).toBe(false);
  });
});
