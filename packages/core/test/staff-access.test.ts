import { describe, expect, it } from "vitest";
import { canEditStaffAccount, STAFF_ACCOUNT_BLOCK_MESSAGES, staffAccountEditBlock } from "../src";

describe("hak mengubah akun owner / super admin (keputusan owner #133)", () => {
  it("owner boleh mengubah siapa pun", () => {
    for (const target of [["owner"], ["super_admin"], ["admin"], ["kasir", "noc"], []]) expect(canEditStaffAccount(["owner"], target)).toBe(true);
  });

  it("akun owner hanya oleh owner sendiri (super admin dan admin tidak)", () => {
    expect(staffAccountEditBlock(["super_admin"], ["owner"])).toBe("owner");
    expect(staffAccountEditBlock(["admin"], ["owner"])).toBe("owner");
    expect(staffAccountEditBlock(["admin"], ["owner", "kasir"])).toBe("owner");
  });

  it("akun super admin oleh owner atau super admin, bukan admin", () => {
    expect(canEditStaffAccount(["super_admin"], ["super_admin"])).toBe(true);
    expect(staffAccountEditBlock(["admin"], ["super_admin"])).toBe("super_admin");
    expect(staffAccountEditBlock(["admin", "kasir"], ["super_admin", "noc"])).toBe("super_admin");
  });

  it("akun biasa boleh diubah admin dan super admin", () => {
    expect(canEditStaffAccount(["admin"], ["kasir"])).toBe(true);
    expect(canEditStaffAccount(["admin"], ["admin"])).toBe(true);
    expect(canEditStaffAccount(["super_admin"], ["teknisi"])).toBe(true);
  });

  it("pesan galat berbahasa Indonesia untuk kedua kasus", () => {
    expect(STAFF_ACCOUNT_BLOCK_MESSAGES.owner).toContain("owner");
    expect(STAFF_ACCOUNT_BLOCK_MESSAGES.super_admin).toContain("super admin");
  });
});
