import { ONU_STATUSES, PURCHASE_REQUEST_STATUSES } from "@omvi/core";
import { describe, expect, it } from "vitest";
import { parseInventorySearch } from "./search";
import { approvalNotice, detailRowLinkSelector, ONU_ASSET_STATUS, PURCHASE_STATUS, signedMovementQty, signPrefix, STOCK_LEVEL } from "./model";

describe("peta status inventaris", () => {
  it("setiap status ONT dan RAB punya label dan keluarga; biru (info) tidak dipakai sebagai status", () => {
    for (const s of ONU_STATUSES) {
      expect(ONU_ASSET_STATUS[s].label).toBeTruthy();
      expect(ONU_ASSET_STATUS[s].family).not.toBe("info");
    }
    for (const s of PURCHASE_REQUEST_STATUSES) {
      expect(PURCHASE_STATUS[s].label).toBeTruthy();
      expect(PURCHASE_STATUS[s].family).not.toBe("info");
    }
  });

  it("tingkat stok mengikuti tabel konsep: aman sukses, menipis peringatan, habis bahaya", () => {
    expect(STOCK_LEVEL.ok).toEqual({ label: "Aman", family: "success" });
    expect(STOCK_LEVEL.low.family).toBe("warning");
    expect(STOCK_LEVEL.empty.family).toBe("danger");
  });
});

describe("mutasi bertanda", () => {
  it("keluar mengurangi saldo, jenis lain menambah", () => {
    expect(signedMovementQty("out", 3)).toBe(-3);
    expect(signedMovementQty("in", 3)).toBe(3);
    expect(signedMovementQty("return", 2)).toBe(2);
    expect(signedMovementQty("adjust", -4)).toBe(-4);
  });

  it("tanda minus tipografis", () => {
    expect(signPrefix(-1)).toBe("−");
    expect(signPrefix(0)).toBe("+");
  });
});

describe("approvalNotice", () => {
  it("kosong bila pengguna boleh menyetujui", () => {
    expect(approvalNotice({ canApprove: true, denyReason: null })).toBeNull();
  });

  it("memakai alasan dari server, atau kalimat bawaan", () => {
    expect(approvalNotice({ canApprove: false, denyReason: "Melebihi batas Rp 5.000.000 untuk admin." })).toBe("Melebihi batas Rp 5.000.000 untuk admin.");
    expect(approvalNotice({ canApprove: false, denyReason: null })).toMatch(/owner atau super admin/);
  });
});

describe("target fokus cadangan detail dari URL", () => {
  const ID = "33333333-3333-4333-8333-333333333333";

  it("menunjuk tautan baris ?onu=<id> dan ?rab=<id> yang membuka detail", () => {
    expect(detailRowLinkSelector("onu", ID)).toBe(`a[href*="onu=${ID}"]`);
    expect(detailRowLinkSelector("rab", ID)).toBe(`a[href*="rab=${ID}"]`);
  });

  it("nilai dikodekan seperti parameter URL, tanda kutip tidak memecah selektor", () => {
    expect(detailRowLinkSelector("onu", 'a"b c')).toBe('a[href*="onu=a%22b+c"]');
  });
});

describe("parseInventorySearch", () => {
  const ID = "33333333-3333-4333-8333-333333333333";

  it("membaca tab dan id detail yang valid", () => {
    expect(parseInventorySearch({ tab: "aset", onu: ID })).toEqual({ tab: "aset", onu: ID });
    expect(parseInventorySearch({ tab: "rab", rab: ID })).toEqual({ tab: "rab", rab: ID });
  });

  it("membuang nilai yang bukan UUID dan tab yang tidak dikenal", () => {
    expect(parseInventorySearch({ tab: "lain", onu: "x", rab: "<script>" })).toEqual({});
  });
});
