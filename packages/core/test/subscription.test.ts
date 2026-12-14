import { describe, expect, it } from "vitest";
import {
  allowedStatusTransitions,
  canTransitionStatus,
  dueSoonUntil,
  escapeLikePattern,
  isLiveSubscription,
  isValidManualCustomerId,
  isValidPppoeUsername,
  nextPppoeUsername,
  normalizeNik,
  phoneSearchDigits,
  pickMainSubscription,
  planActivation,
  planStatusChange,
  SUBSCRIPTION_STATUSES,
  subscriptionDueState,
  type SubscriptionStatus,
} from "../src";

const today = "2026-12-14";
const now = new Date("2026-12-14T03:00:00Z");
const base = { today, now, isFasum: false, nextDueDate: "2027-01-10" };

describe("transisi status layanan", () => {
  it("tabel transisi yang diizinkan", () => {
    expect(allowedStatusTransitions("pending_install")).toEqual(["active", "terminated"]);
    expect(allowedStatusTransitions("active")).toEqual(["isolated", "suspended", "terminated"]);
    expect(allowedStatusTransitions("isolated")).toEqual(["active", "suspended", "terminated"]);
    expect(allowedStatusTransitions("suspended")).toEqual(["active", "terminated"]);
    expect(allowedStatusTransitions("terminated")).toEqual([]);
  });

  it("terminated bersifat final", () => {
    for (const to of SUBSCRIPTION_STATUSES) expect(canTransitionStatus("terminated", to)).toBe(false);
    expect(() => planStatusChange({ ...base, from: "terminated", to: "active" })).toThrow(/sudah berhenti/);
  });

  it("tidak ada status yang bisa kembali ke menunggu pasang", () => {
    for (const from of SUBSCRIPTION_STATUSES) expect(canTransitionStatus(from, "pending_install")).toBe(false);
  });

  it("transisi tidak sah & status sama ditolak dengan pesan jelas", () => {
    expect(() => planStatusChange({ ...base, from: "pending_install", to: "isolated" })).toThrow(
      "Status tidak bisa diubah dari Menunggu pasang ke Isolir",
    );
    expect(() => planStatusChange({ ...base, from: "active", to: "active" })).toThrow("Status layanan sudah Aktif");
  });

  it("berhenti wajib alasan; mencatat waktu & alasan", () => {
    expect(() => planStatusChange({ ...base, from: "active", to: "terminated" })).toThrow("Alasan berhenti wajib diisi");
    expect(() => planStatusChange({ ...base, from: "active", to: "terminated", reason: "   " })).toThrow();
    const plan = planStatusChange({ ...base, from: "pending_install", to: "terminated", reason: "  Batal pasang " });
    expect(plan).toEqual({ status: "terminated", changes: { terminatedAt: now, terminationReason: "Batal pasang" }, isolationEvent: null });
  });

  it("isolir mencatat tanggal mulai isolir & event isolate; buka isolir menghapusnya", () => {
    const iso = planStatusChange({ ...base, from: "active", to: "isolated" });
    expect(iso.changes).toEqual({ isolatedSince: today });
    expect(iso.isolationEvent).toEqual({ action: "isolate" });

    const restore = planStatusChange({ ...base, from: "isolated", to: "active" });
    expect(restore.changes).toEqual({ isolatedSince: null });
    expect(restore.isolationEvent).toEqual({ action: "restore" });
  });

  it("keluar dari isolir lewat ditangguhkan: tanggal isolir dihapus & riwayat ditutup; isolir berikutnya mulai hari ini", () => {
    // isolir -> ditangguhkan: masa isolir selesai
    const suspend = planStatusChange({ ...base, from: "isolated", to: "suspended" });
    expect(suspend.changes).toEqual({ isolatedSince: null });
    expect(suspend.isolationEvent).toEqual({ action: "restore" });

    // ditangguhkan -> aktif -> isolir lagi: tanggal mulai isolir = hari isolir yang baru
    expect(planStatusChange({ ...base, from: "suspended", to: "active" }).changes.isolatedSince).toBeUndefined();
    const later = "2027-02-01";
    const again = planStatusChange({ ...base, today: later, from: "active", to: "isolated" });
    expect(again.changes).toEqual({ isolatedSince: later });
    expect(again.isolationEvent).toEqual({ action: "isolate" });
  });

  it("berhenti saat isolir: tanggal isolir dihapus, tidak dicatat sebagai buka isolir", () => {
    const plan = planStatusChange({ ...base, from: "isolated", to: "terminated", reason: "Tidak bayar" });
    expect(plan.changes).toEqual({ isolatedSince: null, terminatedAt: now, terminationReason: "Tidak bayar" });
    expect(plan.isolationEvent).toBeNull();
  });

  it("aktivasi dari menunggu pasang: tanggal PSB, waktu aktif & jatuh tempo pertama (+30 hari)", () => {
    const plan = planStatusChange({ ...base, from: "pending_install", to: "active" });
    expect(plan.changes).toEqual({ psbDate: today, activatedAt: now, nextDueDate: "2027-01-13" });
    expect(plan.isolationEvent).toBeNull();
  });

  it("ditangguhkan lalu aktif lagi tidak mengubah tanggal", () => {
    expect(planStatusChange({ ...base, from: "active", to: "suspended" }).changes).toEqual({});
    expect(planStatusChange({ ...base, from: "suspended", to: "active" }).changes).toEqual({});
  });

  it("aktif kembali tanpa jatuh tempo (non-fasum): jatuh tempo baru = hari ini + siklus atau tanggal manual", () => {
    // mis. fasum dimatikan saat ditangguhkan: layanan ditagih wajib punya jatuh tempo
    const noDue = { ...base, nextDueDate: null };
    expect(planStatusChange({ ...noDue, from: "suspended", to: "active" }).changes).toEqual({ nextDueDate: "2027-01-13" });
    expect(planStatusChange({ ...noDue, from: "suspended", to: "active", activation: { cycleDays: 7 } }).changes).toEqual({
      nextDueDate: "2026-12-21",
    });
    expect(planStatusChange({ ...noDue, from: "suspended", to: "active", activation: { nextDueDate: "2026-12-24" } }).changes).toEqual({
      nextDueDate: "2026-12-24",
    });
    expect(planStatusChange({ ...noDue, from: "isolated", to: "active" }).changes).toEqual({ isolatedSince: null, nextDueDate: "2027-01-13" });
    // fasum tetap tanpa jatuh tempo
    expect(planStatusChange({ ...noDue, isFasum: true, from: "suspended", to: "active" }).changes).toEqual({});
  });

  it("isLiveSubscription", () => {
    const live = SUBSCRIPTION_STATUSES.filter((s) => isLiveSubscription(s));
    expect(live).toEqual(["pending_install", "active", "isolated", "suspended"]);
  });
});

describe("aktivasi (PSB)", () => {
  it("default: PSB hari ini, jatuh tempo = hari aktivasi + siklus", () => {
    expect(planActivation({ today, now, isFasum: false })).toEqual({ psbDate: today, activatedAt: now, nextDueDate: "2027-01-13" });
    expect(planActivation({ today, now, isFasum: false, cycleDays: 7 }).nextDueDate).toBe("2026-12-21");
  });

  it("fasum tidak punya jatuh tempo walaupun diisi", () => {
    expect(planActivation({ today, now, isFasum: true, nextDueDate: "2027-01-01" }).nextDueDate).toBeNull();
  });

  it("tanggal manual dipakai bila valid", () => {
    expect(planActivation({ today, now, isFasum: false, psbDate: "2026-11-02", nextDueDate: "2026-12-20" })).toEqual({
      psbDate: "2026-11-02",
      activatedAt: now,
      nextDueDate: "2026-12-20",
    });
  });

  it("PSB di masa depan atau jatuh tempo sebelum PSB ditolak", () => {
    expect(() => planActivation({ today, now, isFasum: false, psbDate: "2026-12-15" })).toThrow("Tanggal PSB tidak boleh di masa depan");
    expect(() => planActivation({ today, now, isFasum: false, psbDate: "2026-12-10", nextDueDate: "2026-12-10" })).toThrow(
      "Jatuh tempo harus setelah tanggal PSB",
    );
  });
});

describe("status jatuh tempo", () => {
  const due = (status: SubscriptionStatus, nextDueDate: string | null, isFasum = false) =>
    subscriptionDueState({ status, isFasum, nextDueDate, today });

  it("lewat / hari ini = overdue (sama dengan ISOLIR di sheet)", () => {
    expect(due("active", "2026-12-13")).toBe("overdue");
    expect(due("active", "2026-12-14")).toBe("overdue");
    expect(due("isolated", "2026-11-01")).toBe("overdue");
  });

  it("H-1..H-3 = soon, lebih dari itu ok", () => {
    expect(due("active", "2026-12-15")).toBe("soon");
    expect(due("active", "2026-12-17")).toBe("soon");
    expect(due("active", "2026-12-18")).toBe("ok");
    expect(subscriptionDueState({ status: "active", isFasum: false, nextDueDate: "2026-12-18", today, soonDays: 5 })).toBe("soon");
  });

  it("fasum, belum ditagih, atau berhenti", () => {
    expect(due("active", null, true)).toBe("fasum");
    expect(due("active", null)).toBe("none");
    expect(due("pending_install", "2026-12-01")).toBe("none");
    expect(due("suspended", "2026-12-01")).toBe("none");
    expect(due("terminated", "2026-12-01")).toBe("none");
  });

  it("batas filter segera jatuh tempo", () => {
    expect(dueSoonUntil(today)).toBe("2026-12-17");
  });
});

describe("layanan utama & username PPPoE", () => {
  it("layanan hidup paling awal; bila semua berhenti, yang paling awal", () => {
    const a = { id: "a", status: "terminated" as const, createdAt: "2026-01-01T00:00:00Z" };
    const b = { id: "b", status: "active" as const, createdAt: "2026-03-01T00:00:00Z" };
    const c = { id: "c", status: "pending_install" as const, createdAt: "2026-02-01T00:00:00Z" };
    expect(pickMainSubscription([a, b, c])?.id).toBe("c");
    expect(pickMainSubscription([a, { ...b, status: "terminated" as const }])?.id).toBe("a");
    expect(pickMainSubscription([])).toBeNull();
  });

  it("validasi username PPPoE & ID manual", () => {
    expect(isValidPppoeUsername("137137")).toBe(true);
    expect(isValidPppoeUsername("137137-2")).toBe(true);
    expect(isValidPppoeUsername("pelanggan.contoh@omvi")).toBe(true);
    expect(isValidPppoeUsername("ada spasi")).toBe(false);
    expect(isValidPppoeUsername("-awalan")).toBe(false);
    expect(isValidManualCustomerId("TSTM-B1")).toBe(true);
    expect(isValidManualCustomerId("a".repeat(33))).toBe(false);
    expect(isValidManualCustomerId("ID baru")).toBe(false);
  });

  it("username layanan tambahan: <ID>, <ID>-2, <ID>-3, ...", async () => {
    const taken = new Set(["111137", "111137-2"]);
    expect(await nextPppoeUsername("111137", (u) => taken.has(u))).toBe("111137-3");
    expect(await nextPppoeUsername("111138", (u) => taken.has(u))).toBe("111138");
    await expect(nextPppoeUsername("111137", () => true, 3)).rejects.toThrow();
  });
});

describe("data pelanggan", () => {
  it("NIK 16 digit, pemisah diabaikan", () => {
    expect(normalizeNik("3507 0000 0000 0001")).toBe("3507000000000001");
    expect(normalizeNik("")).toBeNull();
    expect(normalizeNik(null)).toBeNull();
    expect(() => normalizeNik("12345")).toThrow("NIK harus 16 digit angka");
  });

  it("pencarian: wildcard LIKE di-escape & nomor HP dinormalkan ke 62", () => {
    expect(escapeLikePattern("50%_a\\b")).toBe("50\\%\\_a\\\\b");
    expect(phoneSearchDigits("0812-0000")).toBe("628120000");
    expect(phoneSearchDigits("+62 812 0000 0001")).toBe("6281200000001");
    expect(phoneSearchDigits("137137")).toBe("137137");
    expect(phoneSearchDigits("Pelanggan")).toBeNull();
    expect(phoneSearchDigits("12")).toBeNull();
  });
});
