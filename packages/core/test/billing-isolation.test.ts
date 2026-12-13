import { describe, expect, it } from "vitest";
import {
  billingStatus,
  computeNextDueDate,
  firstDueDate,
  isPastIsolationDeadline,
  isolationDeadline,
  reminderOffsetForToday,
  tenureBeforeIsolation,
} from "../src";

describe("jatuh tempo (validasiWorkOrderPSB + Kasir C18/C19)", () => {
  it("PSB: jatuh tempo pertama = tanggal validasi + 30 hari", () => {
    expect(firstDueDate("2026-12-14")).toBe("2027-01-13");
  });

  it("pelanggan AKTIF bayar sebelum jatuh tempo: diperpanjang dari jatuh tempo lama", () => {
    // Pola di DB Pelanggan Active: bayar 2026-12-05, Expired menjadi 2027-01-10 (= 2026-12-11 + 30)
    expect(computeNextDueDate({ previousDueDate: "2026-12-11", paymentDate: "2026-12-05" })).toEqual({
      base: "2026-12-11",
      next: "2027-01-10",
      restartedFromPayment: false,
    });
  });

  it("pelanggan ISOLIR: dihitung ulang dari tanggal bayar", () => {
    expect(computeNextDueDate({ previousDueDate: "2026-11-01", paymentDate: "2026-12-14" })).toEqual({
      base: "2026-12-14",
      next: "2027-01-13",
      restartedFromPayment: true,
    });
  });

  it("bayar tepat di hari jatuh tempo = sudah ISOLIR (Expired <= TODAY), mulai dari tanggal bayar", () => {
    const r = computeNextDueDate({ previousDueDate: "2026-12-14", paymentDate: "2026-12-14" });
    expect(r.next).toBe("2027-01-13");
    expect(r.restartedFromPayment).toBe(true);
  });

  it("bayar beberapa periode sekaligus", () => {
    expect(computeNextDueDate({ previousDueDate: "2026-12-20", paymentDate: "2026-12-14", periods: 3 }).next).toBe("2027-03-20");
  });
});

describe("status tagihan (DB Pelanggan Active AE7)", () => {
  const today = "2026-12-14";
  it("FASUM menang atas tanggal", () => {
    expect(billingStatus({ isFasum: true, nextDueDate: null, today })).toBe("FASUM");
  });
  it("tanpa tanggal = ISOLIR, jatuh tempo hari ini = ISOLIR, besok = AKTIF", () => {
    expect(billingStatus({ isFasum: false, nextDueDate: null, today })).toBe("ISOLIR");
    expect(billingStatus({ isFasum: false, nextDueDate: "2026-12-14", today })).toBe("ISOLIR");
    expect(billingStatus({ isFasum: false, nextDueDate: "2026-12-15", today })).toBe("AKTIF");
  });
});

describe("masa isolir (C. Masa Isolir)", () => {
  it("deadline = EDATE(tanggal isolir, 3), dipotong ke akhir bulan", () => {
    expect(isolationDeadline("2026-11-30")).toBe("2027-02-28");
    expect(isolationDeadline("2026-12-31")).toBe("2027-03-31");
  });
  it("'Lewat' hanya bila deadline < hari ini", () => {
    expect(isPastIsolationDeadline("2026-09-01", "2026-12-01")).toBe(false);
    expect(isPastIsolationDeadline("2026-09-01", "2026-12-02")).toBe(true);
  });
  it("kelompok K (< 6 bulan) dan L (>= 6 bulan) dari DATEDIF M", () => {
    expect(tenureBeforeIsolation("2026-07-16", "2026-12-15")).toEqual({ months: 4, group: "K" });
    expect(tenureBeforeIsolation("2026-01-10", "2026-07-10")).toEqual({ months: 6, group: "L" });
  });
});

describe("reminder H-n", () => {
  it("default H-2 dan H-1", () => {
    expect(reminderOffsetForToday("2026-12-16", "2026-12-14")).toBe(2);
    expect(reminderOffsetForToday("2026-12-16", "2026-12-15")).toBe(1);
    expect(reminderOffsetForToday("2026-12-16", "2026-12-13")).toBeNull();
    expect(reminderOffsetForToday("2026-12-16", "2026-12-16")).toBeNull();
  });
  it("offset bisa diatur", () => {
    expect(reminderOffsetForToday("2026-12-17", "2026-12-14", [3])).toBe(3);
  });
});
