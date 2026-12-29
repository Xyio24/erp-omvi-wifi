import { describe, expect, it } from "vitest";
import type { WaTarget } from "../../lib/types";
import { canManageWaGroups, draftOf, isWaGroupDirty, WA_GROUP_DEFS, waGroupRequest } from "./wa-group-form";

const noc = WA_GROUP_DEFS.find((d) => d.key === "noc_group")!;

const row = (patch: Partial<WaTarget> = {}): WaTarget => ({
  id: "11111111-1111-4111-8111-111111111111",
  key: "noc_group",
  name: "Grup NOC",
  chatId: "120363000000000001@g.us",
  active: true,
  isBuiltIn: true,
  ...patch,
});

describe("grup WhatsApp bawaan", () => {
  it("memakai kunci yang dipakai alarm NOC dan work order", () => {
    expect(WA_GROUP_DEFS.map((d) => d.key)).toEqual(["noc_group", "technician_group"]);
  });
});

describe("draftOf", () => {
  it("mengambil chat ID dan status aktif dari baris tersimpan", () => {
    expect(draftOf(row())).toEqual({ chatId: "120363000000000001@g.us", active: true });
  });

  it("chat ID kosong di database jadi teks kosong", () => {
    expect(draftOf(row({ chatId: null, active: false }))).toEqual({ chatId: "", active: false });
  });

  it("baris yang belum ada dianggap kosong dan aktif", () => {
    expect(draftOf(undefined)).toEqual({ chatId: "", active: true });
  });
});

describe("isWaGroupDirty", () => {
  it("bersih bila isian sama dengan yang tersimpan", () => {
    expect(isWaGroupDirty(row(), draftOf(row()))).toBe(false);
    expect(isWaGroupDirty(undefined, draftOf(undefined))).toBe(false);
  });

  it("spasi di tepi tidak dianggap perubahan", () => {
    expect(isWaGroupDirty(row(), { chatId: "  120363000000000001@g.us ", active: true })).toBe(false);
  });

  it("kotor bila chat ID atau status aktif berubah", () => {
    expect(isWaGroupDirty(row(), { chatId: "120363000000000002@g.us", active: true })).toBe(true);
    expect(isWaGroupDirty(row(), { chatId: "120363000000000001@g.us", active: false })).toBe(true);
    expect(isWaGroupDirty(undefined, { chatId: "120363000000000002@g.us", active: true })).toBe(true);
  });

  it("mengosongkan chat ID yang sudah terisi adalah perubahan", () => {
    expect(isWaGroupDirty(row(), { chatId: "", active: true })).toBe(true);
  });
});

describe("waGroupRequest", () => {
  it("mengubah baris yang ada lewat PATCH tanpa menyentuh nama", () => {
    const req = waGroupRequest(noc, row(), { chatId: " 120363000000000002@g.us ", active: false });
    expect(req).toEqual({
      path: "/wa-targets/11111111-1111-4111-8111-111111111111",
      method: "PATCH",
      body: { chatId: "120363000000000002@g.us", active: false },
    });
    expect(req.body).not.toHaveProperty("name");
  });

  it("membuat baris bawaan yang belum ada lewat POST dengan kunci dan namanya", () => {
    expect(waGroupRequest(noc, undefined, { chatId: "120363000000000002@g.us", active: true })).toEqual({
      path: "/wa-targets",
      method: "POST",
      body: { key: "noc_group", name: "Grup NOC", chatId: "120363000000000002@g.us", active: true },
    });
  });

  it("mengosongkan chat ID mengirim teks kosong (server mengubahnya jadi null)", () => {
    expect(waGroupRequest(noc, row(), { chatId: "   ", active: true }).body).toEqual({ chatId: "", active: true });
  });
});

describe("setelah simpan", () => {
  it("isian disamakan dengan baris dari server, jadi tidak kotor lagi walau server menormalkan chat ID", () => {
    const diketik = { chatId: " 08123456789 ", active: true };
    expect(isWaGroupDirty(row(), diketik)).toBe(true);
    const saved = row({ chatId: "628123456789@c.us" });
    expect(draftOf(saved)).toEqual({ chatId: "628123456789@c.us", active: true });
    expect(isWaGroupDirty(saved, draftOf(saved))).toBe(false);
  });
});

describe("canManageWaGroups", () => {
  it("owner, super admin, admin, dan NOC boleh", () => {
    for (const r of ["owner", "super_admin", "admin", "noc"]) expect(canManageWaGroups([r]), r).toBe(true);
  });
  it("kasir, sales, teknisi, dan tanpa peran tidak boleh", () => {
    for (const r of ["kasir", "sales", "teknisi"]) expect(canManageWaGroups([r]), r).toBe(false);
    expect(canManageWaGroups([])).toBe(false);
  });
});
