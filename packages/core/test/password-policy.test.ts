import { describe, expect, it } from "vitest";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordPolicyIssues, passwordPolicyMessage } from "../src/password-policy";

describe("passwordPolicyIssues", () => {
  it("menolak password pendek dan terlalu panjang", () => {
    expect(passwordPolicyIssues("pendek1")[0]).toContain("minimal 8");
    expect(passwordPolicyIssues("x".repeat(PASSWORD_MAX_LENGTH + 1))[0]).toContain("maksimal");
  });

  it("batas minimal 8 karakter (keputusan owner #128): 7 ditolak, 8 diterima", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(8);
    expect(passwordPolicyIssues("kopi-uji")).toEqual([]);
    expect(passwordPolicyIssues("kopi-uj")[0]).toContain("minimal 8");
    // Password umum 8-9 karakter yang kini masuk jangkauan tetap ditolak
    for (const p of ["password", "Password1", "12345678", "qwerty123", "abcd1234", "iloveyou"]) expect(passwordPolicyMessage(p), p).not.toBeNull();
  });

  it("menolak password umum, sederhana, dan berurutan", () => {
    expect(passwordPolicyMessage("password123")).toContain("umum");
    expect(passwordPolicyMessage("aaaaaaaaaaaa")).toContain("sederhana");
    expect(passwordPolicyMessage("1234567890")).not.toBeNull();
  });

  it("menolak password yang memuat bagian email atau nama", () => {
    expect(passwordPolicyMessage("budi.contoh-2026", { email: "budi.contoh@test.local" })).toContain("email");
    expect(passwordPolicyMessage("PelangganContoh99", { name: "Pelanggan Contoh" })).toContain("nama");
  });

  it("menerima password panjang yang wajar", () => {
    expect(passwordPolicyIssues("rahasia-uji-123", { email: "owner@test.local", name: "Uji owner" })).toEqual([]);
    expect(passwordPolicyIssues("kuda-biru-minum-kopi")).toEqual([]);
  });
});
