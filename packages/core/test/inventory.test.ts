import { describe, expect, it } from "vitest";
import {
  allowedOnuTransitions,
  allowedPurchaseTransitions,
  assertOnuTransition,
  assertPurchaseTransition,
  assertReturnWithinOutstanding,
  assertSufficientStock,
  canReceivePurchase,
  canTransitionOnu,
  formatPurchaseRequestCode,
  isLowStock,
  isPurchaseRequestEditable,
  isValidGponSn,
  mergeMaterialLines,
  normalizeAssetPrefix,
  ONU_STATUSES,
  parseBulkOnuInput,
  parseGponSn,
  planPurchaseReceipt,
  purchaseCounterPeriod,
  purchaseRequestTotal,
  signedQty,
  stockBalance,
  stockLevel,
  validateMovement,
} from "../src";

describe("mutasi stok", () => {
  it("tanda saldo per jenis mutasi", () => {
    expect(signedQty("in", 5)).toBe(5);
    expect(signedQty("return", 2)).toBe(2);
    expect(signedQty("out", 3)).toBe(-3);
    expect(signedQty("adjust", -4)).toBe(-4);
    expect(
      stockBalance([
        { type: "in", qty: 10 },
        { type: "out", qty: 3.5 },
        { type: "return", qty: 0.2 },
        { type: "adjust", qty: -0.1 },
      ]),
    ).toBe(6.6);
  });

  it("validasi jumlah & alasan penyesuaian", () => {
    expect(() => validateMovement({ type: "in", qty: 1 })).not.toThrow();
    expect(() => validateMovement({ type: "out", qty: 0 })).toThrow("lebih dari 0");
    expect(() => validateMovement({ type: "return", qty: -1 })).toThrow("lebih dari 0");
    expect(() => validateMovement({ type: "adjust", qty: -2, reason: "Stock opname" })).not.toThrow();
    expect(() => validateMovement({ type: "adjust", qty: -2, reason: "  " })).toThrow("Alasan penyesuaian");
    expect(() => validateMovement({ type: "adjust", qty: 0, reason: "x" })).toThrow("tidak boleh 0");
    expect(() => validateMovement({ type: "in", qty: 1.5, serialized: true })).toThrow("bilangan bulat");
    expect(() => validateMovement({ type: "in", qty: 2_000_000 })).toThrow("maksimal");
    expect(() => validateMovement({ type: "in", qty: Number.NaN })).toThrow("tidak valid");
  });

  it("stok tidak boleh minus karena barang keluar", () => {
    expect(() => assertSufficientStock({ name: "Kabel Drop", unit: "m" }, 10, 10)).not.toThrow();
    expect(() => assertSufficientStock({ name: "Kabel Drop", unit: "m" }, 10, 10.5)).toThrow(
      "Stok Kabel Drop tidak cukup: tersedia 10 m, diminta 10,5 m",
    );
    // saldo 0.3 dari 0.1 + 0.2 tidak boleh gagal karena galat floating point
    expect(() => assertSufficientStock({ name: "X" }, 0.1 + 0.2, 0.3)).not.toThrow();
  });

  it("barang kembali tidak boleh melebihi yang dibawa", () => {
    const item = { name: "Kabel Drop", unit: "m" };
    expect(() => assertReturnWithinOutstanding(item, 10, 10, "teknisi ini")).not.toThrow();
    expect(() => assertReturnWithinOutstanding(item, 10, 10.5, "teknisi ini")).toThrow(
      "Pengembalian Kabel Drop melebihi yang dibawa teknisi ini: sisa 10 m, dikembalikan 10,5 m",
    );
    expect(() => assertReturnWithinOutstanding(item, -2, 1, "teknisi ini")).toThrow("sisa 0 m");
    expect(() => assertReturnWithinOutstanding(item, 0.1 + 0.2, 0.3, "x")).not.toThrow();
  });

  it("status saldo & stok menipis", () => {
    expect(stockLevel(0, 5)).toBe("empty");
    expect(stockLevel(-1, 0)).toBe("empty");
    expect(stockLevel(5, 5)).toBe("low");
    expect(stockLevel(6, 5)).toBe("ok");
    expect(stockLevel(1, 0)).toBe("ok");
    expect(isLowStock(5, 5)).toBe(true);
    expect(isLowStock(0, 0)).toBe(true);
    expect(isLowStock(1, 0)).toBe(false);
    expect(isLowStock(-1, 0)).toBe(true);
  });

  it("baris material digabung per barang", () => {
    expect(
      mergeMaterialLines([
        { itemId: "a", qty: 1 },
        { itemId: "b", qty: 2 },
        { itemId: "a", qty: 0.5 },
      ]),
    ).toEqual([
      { itemId: "a", qty: 1.5 },
      { itemId: "b", qty: 2 },
    ]);
  });
});

describe("RAB / pembelian", () => {
  it("kode RAB per bulan", () => {
    expect(formatPurchaseRequestCode("2026-12-14", 7)).toBe("RAB-2612-007");
    expect(formatPurchaseRequestCode("2027-01-01", 1234)).toBe("RAB-2701-1234");
    expect(purchaseCounterPeriod("2026-03-31")).toBe("2603");
    expect(() => formatPurchaseRequestCode("2026-12-14", 0)).toThrow();
  });

  it("alur status RAB", () => {
    expect(allowedPurchaseTransitions("draft")).toEqual(["submitted", "cancelled"]);
    expect(allowedPurchaseTransitions("submitted")).toEqual(["approved", "draft", "cancelled"]);
    expect(allowedPurchaseTransitions("approved")).toEqual(["ordered", "cancelled"]);
    expect(allowedPurchaseTransitions("ordered")).toEqual(["cancelled"]);
    expect(allowedPurchaseTransitions("received")).toEqual([]);
    expect(allowedPurchaseTransitions("cancelled")).toEqual([]);
    expect(() => assertPurchaseTransition("draft", "approved")).toThrow("Draft ke Disetujui");
    expect(() => assertPurchaseTransition("ordered", "received")).toThrow();
    expect(isPurchaseRequestEditable("draft")).toBe(true);
    expect(isPurchaseRequestEditable("submitted")).toBe(false);
    expect(canReceivePurchase("ordered")).toBe(true);
    expect(canReceivePurchase("approved")).toBe(false);
  });

  it("total RAB", () => {
    expect(purchaseRequestTotal([{ qty: 2, unitPrice: 150_000 }, { qty: 0.5, unitPrice: 3_000 }])).toBe(301_500);
    expect(purchaseRequestTotal([])).toBe(0);
  });

  it("penerimaan sebagian lalu lengkap", () => {
    const lines = [
      { id: "l1", itemName: "Kabel Drop", qty: 100, receivedQty: 0, itemId: "i1" },
      { id: "l2", itemName: "Tang", qty: 1, receivedQty: 0, itemId: null },
    ];
    const first = planPurchaseReceipt(lines, [{ lineId: "l1", qty: 60 }]);
    expect(first).toEqual({ lines: [{ id: "l1", itemId: "i1", qty: 60, receivedQty: 60 }], complete: false });

    const after = [{ ...lines[0]!, receivedQty: 60 }, lines[1]!];
    const second = planPurchaseReceipt(after, [
      { lineId: "l1", qty: 40 },
      { lineId: "l2", qty: 1 },
    ]);
    expect(second.complete).toBe(true);
    expect(second.lines.map((l) => l.receivedQty)).toEqual([100, 1]);

    expect(() => planPurchaseReceipt(after, [{ lineId: "l1", qty: 41 }])).toThrow("melebihi sisa pesanan (40)");
    expect(() => planPurchaseReceipt(after, [{ lineId: "x", qty: 1 }])).toThrow("tidak ditemukan");
    expect(() => planPurchaseReceipt(after, [{ lineId: "l1", qty: 0 }])).toThrow("Isi jumlah");
  });
});

describe("aset ONT", () => {
  it("validasi & normalisasi GPON SN", () => {
    expect(parseGponSn(" sn: zteg00000001 ")).toBe("ZTEG00000001");
    expect(parseGponSn("HWTC1A2B3C4D")).toBe("HWTC1A2B3C4D");
    // bentuk heksadesimal 16 digit ("ZTEG" = 5A544547)
    expect(parseGponSn("5A54454700000001")).toBe("ZTEG00000001");
    expect(parseGponSn("ZTEG0000001")).toBeNull();
    expect(parseGponSn("ZTEG0000000G")).toBeNull();
    expect(parseGponSn("ZT3G00000001")).toBeNull();
    expect(parseGponSn("")).toBeNull();
    expect(isValidGponSn("ZTEG00000001")).toBe(true);
    expect(isValidGponSn("zteg00000001")).toBe(false);
  });

  it("prefix kode aset", () => {
    expect(normalizeAssetPrefix(" f609 v3 ")).toBe("F609V3");
    expect(normalizeAssetPrefix("hg-v5")).toBe("HGV5");
    expect(() => normalizeAssetPrefix("")).toThrow("wajib");
    expect(() => normalizeAssetPrefix("F609/V3")).toThrow("huruf dan angka");
    expect(() => normalizeAssetPrefix("A".repeat(17))).toThrow("maksimal");
  });

  it("tabel transisi status", () => {
    expect(allowedOnuTransitions("stock")).toEqual(["installed", "faulty", "lost"]);
    expect(allowedOnuTransitions("installed")).toEqual(["returned", "faulty", "lost"]);
    expect(allowedOnuTransitions("returned")).toEqual(["stock", "faulty"]);
    expect(allowedOnuTransitions("faulty")).toEqual(["stock", "lost"]);
    expect(allowedOnuTransitions("lost")).toEqual([]);
    for (const from of ONU_STATUSES) expect(canTransitionOnu(from, from)).toBe(false);
  });

  it("aturan transisi: pasang butuh layanan, tarikan butuh QC", () => {
    expect(() => assertOnuTransition({ from: "stock", to: "installed" })).toThrow("Pilih layanan");
    expect(() => assertOnuTransition({ from: "stock", to: "installed", subscriptionId: "s1" })).not.toThrow();
    expect(() => assertOnuTransition({ from: "returned", to: "stock" })).toThrow("QC");
    expect(() => assertOnuTransition({ from: "returned", to: "stock", qcStaffId: "p1" })).not.toThrow();
    expect(() => assertOnuTransition({ from: "faulty", to: "stock" })).not.toThrow();
    expect(() => assertOnuTransition({ from: "stock", to: "returned" })).toThrow("Stok ke Ditarik");
    expect(() => assertOnuTransition({ from: "lost", to: "stock" })).toThrow();
    expect(() => assertOnuTransition({ from: "stock", to: "stock" })).toThrow("sudah berstatus");
  });

  it("tempel daftar SN (dengan kredensial opsional)", () => {
    const text = [
      "SN\tUser\tPassword",
      "ZTEG00000001\tsuperadmin\tRahasia-1",
      "",
      "zteg00000002",
      "ZTEG00000003;admin;pass;lebih",
      "ZTEG0000000X",
      "ZTEG00000001",
      "5A54454700000004 user4 pass4",
    ].join("\n");
    const { rows, errors } = parseBulkOnuInput(text);
    expect(rows).toEqual([
      { line: 2, gponSn: "ZTEG00000001", superadminUser: "superadmin", superadminPassword: "Rahasia-1" },
      { line: 4, gponSn: "ZTEG00000002", superadminUser: null, superadminPassword: null },
      { line: 5, gponSn: "ZTEG00000003", superadminUser: "admin", superadminPassword: "pass" },
      { line: 8, gponSn: "ZTEG00000004", superadminUser: "user4", superadminPassword: "pass4" },
    ]);
    expect(errors).toEqual([
      { line: 6, message: expect.stringContaining("4 huruf + 8 heksadesimal") },
      { line: 7, message: "SN ZTEG00000001 ganda (sudah ada di baris 2)" },
    ]);
  });

  it("batas jumlah daftar massal", () => {
    const text = Array.from({ length: 201 }, (_, i) => `ZTEG${String(i).padStart(8, "0")}`).join("\n");
    const { rows, errors } = parseBulkOnuInput(text);
    expect(rows).toHaveLength(201);
    expect(errors).toEqual([{ line: 0, message: "Maksimal 200 ONT sekali daftar" }]);
  });
});
