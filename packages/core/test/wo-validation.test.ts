import { describe, expect, it } from "vitest";
import {
  canValidateWorkOrder,
  DEFAULT_WORK_ORDER_SETTINGS,
  describeShortages,
  dismantleOnuOutcome,
  firstPaymentTime,
  networkActionFor,
  planFirstPayment,
  resolveInstallDate,
  skippedStockNote,
  stockShortages,
  swapReleaseStatus,
  unpaidFirstDueDate,
  validationBlockers,
  woAvailableActions,
  woPermissions,
} from "../src";

describe("siapa boleh memvalidasi WO", () => {
  it("owner selalu boleh; super_admin dan admin menurut pengaturan bawaan (#73); admin dicabut bila dikeluarkan", () => {
    expect(canValidateWorkOrder(["owner"], [])).toBe(true);
    expect(canValidateWorkOrder(["super_admin"])).toBe(true);
    expect(canValidateWorkOrder(["admin"])).toBe(true);
    expect(DEFAULT_WORK_ORDER_SETTINGS.validatorRoles).toEqual(["super_admin", "admin"]);
    expect(canValidateWorkOrder(["admin"], ["super_admin"])).toBe(false);
    expect(canValidateWorkOrder(["admin"], ["super_admin", "admin"])).toBe(true);
    expect(canValidateWorkOrder(["super_admin"], [])).toBe(false);
    expect(canValidateWorkOrder(["teknisi", "kasir", "noc", "sales"], ["super_admin", "admin"])).toBe(false);
  });

  it("aksi validate hanya muncul bila boleh dan WO menunggu validasi", () => {
    const perms = woPermissions(["super_admin"]);
    expect(woAvailableActions(perms, { type: "psb", status: "submitted" }, { isAssignee: false, canValidate: true }).validate).toBe(true);
    expect(woAvailableActions(perms, { type: "psb", status: "submitted" }, { isAssignee: false }).validate).toBe(false);
    expect(woAvailableActions(perms, { type: "psb", status: "in_progress" }, { isAssignee: false, canValidate: true }).validate).toBe(false);
    expect(woAvailableActions(perms, { type: "psb", status: "closed" }, { isAssignee: false, canValidate: true }).validate).toBe(false);
  });
});

describe("kelengkapan sebelum validasi", () => {
  it("hasil kosong -> semua isian wajib jadi penghalang", () => {
    const blockers = validationBlockers("psb", {});
    expect(blockers.length).toBeGreaterThan(5);
    expect(blockers.every((b) => b.endsWith("belum diisi"))).toBe(true);
    expect(validationBlockers("open_area", { summary: "Survei contoh" })).toEqual([]);
  });
});

describe("tanggal pemasangan & jatuh tempo pertama", () => {
  it("prioritas: pilihan validator > hasil teknisi > hari ini; tidak boleh di masa depan", () => {
    const today = "2026-12-15";
    expect(resolveInstallDate({ today })).toBe(today);
    expect(resolveInstallDate({ submitted: "2026-12-07", today })).toBe("2026-12-07");
    expect(resolveInstallDate({ override: "2026-12-10", submitted: "2026-12-07", today })).toBe("2026-12-10");
    // #74: tanggal kosong -> tanggal hasil kerja diterima (WIB), bukan tanggal validasi
    expect(resolveInstallDate({ submittedAtDate: "2026-12-05", today })).toBe("2026-12-05");
    expect(resolveInstallDate({ submitted: "2026-12-07", submittedAtDate: "2026-12-05", today })).toBe("2026-12-07");
    expect(resolveInstallDate({ override: "2026-12-10", submittedAtDate: "2026-12-05", today })).toBe("2026-12-10");
    expect(resolveInstallDate({ submittedAtDate: null, today })).toBe(today);
    expect(() => resolveInstallDate({ override: "2026-12-16", today })).toThrow(/masa depan/);
    expect(() => resolveInstallDate({ override: "15-12-2026", today })).toThrow(/tidak valid/);
  });

  it("waktu bayar pertama: sekarang bila hari ini, selain itu tengah hari WIB di tanggal pasang", () => {
    const now = new Date("2026-12-15T03:00:00Z"); // 10:00 WIB
    expect(firstPaymentTime("2026-12-15", now)).toBe(now);
    expect(firstPaymentTime("2026-12-07", now).toISOString()).toBe("2026-12-07T05:00:00.000Z");
  });

  it("jatuh tempo pertama tanpa pembayaran = tanggal pasang + siklus", () => {
    expect(unpaidFirstDueDate("2026-12-07", 30)).toBe("2027-01-06");
  });
});

describe("pembayaran pertama PSB", () => {
  it("fasum & nominal 0 tidak dicatat; nominal beda dari harga paket = nominal manual", () => {
    expect(planFirstPayment({ isFasum: true, submittedAmount: 150000, packagePrice: 150000 })).toMatchObject({ pay: false, reason: "fasum" });
    expect(planFirstPayment({ isFasum: false, submittedAmount: 0, packagePrice: 150000 })).toMatchObject({ pay: false, reason: "no_amount" });
    expect(planFirstPayment({ isFasum: false, submittedAmount: null, packagePrice: 150000 })).toMatchObject({ pay: false });
    expect(planFirstPayment({ isFasum: false, submittedAmount: 150000, packagePrice: 150000 })).toEqual({ pay: true, reason: null, override: false, amount: 150000 });
    expect(planFirstPayment({ isFasum: false, submittedAmount: 100000, packagePrice: 150000 })).toMatchObject({ pay: true, override: true, amount: 100000 });
  });
});

describe("nasib ONT", () => {
  it("cabut: SN cocok = ditarik; tidak dikembalikan = hilang; SN beda = tinjau, status tidak diubah", () => {
    expect(dismantleOnuOutcome({ ontReturned: true, returnedSn: "zteg00000001", installedSn: "ZTEG00000001" })).toMatchObject({ action: "release", status: "returned" });
    expect(dismantleOnuOutcome({ ontReturned: false, returnedSn: null, installedSn: "ZTEG00000001" })).toMatchObject({ action: "release", status: "lost" });
    const review = dismantleOnuOutcome({ ontReturned: true, returnedSn: "ZTEG00000002", installedSn: "ZTEG00000001" });
    expect(review).toMatchObject({ action: "review", status: null });
    expect(review.review).toContain("ZTEG00000002");
    expect(dismantleOnuOutcome({ ontReturned: false, returnedSn: null, installedSn: null })).toMatchObject({ action: "none", review: null });
  });

  it("ganti perangkat: status ONT lama menurut kondisi", () => {
    expect(swapReleaseStatus("good")).toBe("returned");
    expect(swapReleaseStatus("faulty")).toBe("faulty");
    expect(swapReleaseStatus("lost")).toBe("lost");
    expect(swapReleaseStatus(null)).toBe("faulty");
  });
});

describe("stok material", () => {
  const lines = [
    { itemId: "a", name: "Kabel Drop", unit: "m", qty: 100, balance: 40 },
    { itemId: "b", name: "Konektor", unit: "pcs", qty: 2, balance: 10 },
    { itemId: "c", name: "Klem", unit: null, qty: 3, balance: -2 },
  ];

  it("kekurangan dihitung per barang (saldo minus dianggap 0)", () => {
    const s = stockShortages(lines);
    expect(s.map((x) => [x.itemId, x.shortage])).toEqual([
      ["a", 60],
      ["c", 3],
    ]);
    expect(describeShortages(s)).toBe("Kabel Drop kurang 60 m (butuh 100, stok 40); Klem kurang 3 (butuh 3, stok -2)");
  });

  it("catatan event tanpa potong stok memuat alasan dan baris material", () => {
    const note = skippedStockNote([lines[0]!, lines[1]!], " stok belum dimigrasi ", "keluar");
    expect(note).toBe("Validasi tanpa potong stok (alasan: stok belum dimigrasi). Material keluar yang belum dicatat di stok: Kabel Drop 100 m; Konektor 2 pcs");
  });
});

describe("aksi router setelah validasi", () => {
  it("aktivasi & pindah = sync_secret, cabut = disable_secret, lainnya tidak ada", () => {
    expect(networkActionFor("psb")).toBe("sync_secret");
    expect(networkActionFor("relocate")).toBe("sync_secret");
    expect(networkActionFor("dismantle")).toBe("disable_secret");
    for (const t of ["gangguan", "device_swap", "build_rk", "build_odp", "open_area"] as const) expect(networkActionFor(t)).toBeNull();
  });
});
