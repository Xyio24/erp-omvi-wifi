import { describe, expect, it } from "vitest";
import {
  DEFAULT_BILLING_JOBS_SETTINGS,
  billingJobsSettingsSchema,
  dailyCron,
  isDismantleCandidate,
  isOverdueDeferred,
  isolationAgeGroup,
  isolationCandidate,
  isolationNoticeDedupeKey,
  reminderDedupeKey,
  reminderTemplateKey,
  summarizeIsolationAging,
} from "../src";

const TODAY = "2026-12-15";

describe("dailyCron", () => {
  it("mengubah HH:MM menjadi cron harian", () => {
    expect(dailyCron("00:10")).toBe("10 0 * * *");
    expect(dailyCron("09:00")).toBe("0 9 * * *");
    expect(dailyCron("23:59")).toBe("59 23 * * *");
  });
  it("menolak jam yang tidak valid", () => {
    expect(() => dailyCron("24:00")).toThrow();
    expect(() => dailyCron("9:00")).toThrow();
  });
});

describe("billingJobsSettingsSchema", () => {
  it("menerima nilai bawaan dan menolak jam / bulan tidak valid", () => {
    expect(billingJobsSettingsSchema.safeParse(DEFAULT_BILLING_JOBS_SETTINGS).success).toBe(true);
    expect(billingJobsSettingsSchema.safeParse({ ...DEFAULT_BILLING_JOBS_SETTINGS, isolationRunAt: "25:00" }).success).toBe(false);
    expect(billingJobsSettingsSchema.safeParse({ ...DEFAULT_BILLING_JOBS_SETTINGS, dismantleCandidateMonths: 0 }).success).toBe(false);
  });
});

describe("isolationCandidate", () => {
  const base = { status: "active", isFasum: false, nextDueDate: "2026-12-10" as string | null, isolationDeferredUntil: null as string | null };
  it("layanan aktif lewat jatuh tempo = kandidat dengan hitungan hari lewat", () => {
    expect(isolationCandidate(base, TODAY)).toEqual({ candidate: true, daysOverdue: 5 });
  });
  it("jatuh tempo hari ini sudah kandidat (sama dengan billingStatus ISOLIR)", () => {
    expect(isolationCandidate({ ...base, nextDueDate: TODAY }, TODAY).candidate).toBe(true);
  });
  it("belum jatuh tempo, fasum, bukan aktif, tanpa jatuh tempo, atau ditunda = bukan kandidat", () => {
    expect(isolationCandidate({ ...base, nextDueDate: "2026-12-16" }, TODAY).candidate).toBe(false);
    expect(isolationCandidate({ ...base, isFasum: true }, TODAY).candidate).toBe(false);
    expect(isolationCandidate({ ...base, status: "isolated" }, TODAY).candidate).toBe(false);
    expect(isolationCandidate({ ...base, nextDueDate: null }, TODAY)).toEqual({ candidate: false, daysOverdue: null });
    expect(isolationCandidate({ ...base, isolationDeferredUntil: TODAY }, TODAY).candidate).toBe(false);
  });
  it("tunda yang sudah lewat tidak berlaku lagi", () => {
    expect(isolationCandidate({ ...base, isolationDeferredUntil: "2026-12-14" }, TODAY).candidate).toBe(true);
  });
  it("toleransi hari menunda kandidat", () => {
    expect(isolationCandidate(base, TODAY, 5).candidate).toBe(true);
    expect(isolationCandidate(base, TODAY, 6).candidate).toBe(false);
  });
});

describe("isOverdueDeferred", () => {
  it("hanya layanan aktif non-fasum yang lewat jatuh tempo dan sedang ditunda", () => {
    const sub = { status: "active", isFasum: false, nextDueDate: "2026-12-01", isolationDeferredUntil: "2026-12-20" };
    expect(isOverdueDeferred(sub, TODAY)).toBe(true);
    expect(isOverdueDeferred({ ...sub, isolationDeferredUntil: null }, TODAY)).toBe(false);
    expect(isOverdueDeferred({ ...sub, isFasum: true }, TODAY)).toBe(false);
    expect(isOverdueDeferred({ ...sub, nextDueDate: "2026-12-30" }, TODAY)).toBe(false);
  });
});

describe("reminder", () => {
  it("hari-H memakai REMINDER_H0, H-1 memakai REMINDER_H1, H-2 atau lebih memakai REMINDER_H2", () => {
    expect(reminderTemplateKey(5)).toBe("REMINDER_H2");
    expect(reminderTemplateKey(2)).toBe("REMINDER_H2");
    expect(reminderTemplateKey(1)).toBe("REMINDER_H1");
    expect(reminderTemplateKey(0)).toBe("REMINDER_H0");
  });
  it("kunci idempoten unik per layanan, jatuh tempo, dan offset", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(reminderDedupeKey(id, "2026-12-17", 2)).toBe(`reminder:${id}:2026-12-17:h2`);
    expect(reminderDedupeKey(id, "2026-12-17", 1)).not.toBe(reminderDedupeKey(id, "2026-12-17", 2));
    expect(reminderDedupeKey(id, "2027-01-16", 2)).not.toBe(reminderDedupeKey(id, "2026-12-17", 2));
    expect(isolationNoticeDedupeKey(id, TODAY)).toBe(`isolir:${id}:${TODAY}`);
  });
});

describe("kandidat cabut & umur isolir", () => {
  it("kandidat cabut setelah melewati batas bulan", () => {
    expect(isDismantleCandidate("2026-09-15", TODAY, 3)).toBe(false); // batas 15 Des = hari ini, belum "lewat"
    expect(isDismantleCandidate("2026-09-14", TODAY, 3)).toBe(true);
    expect(isDismantleCandidate("2026-09-13", TODAY, 6)).toBe(false);
    expect(isDismantleCandidate(null, TODAY, 3)).toBe(false);
  });
  it("kelompok umur isolir 6 bulan", () => {
    expect(isolationAgeGroup("2026-06-16", TODAY)).toBe("under_6_months");
    expect(isolationAgeGroup("2026-06-15", TODAY)).toBe("over_6_months");
    expect(isolationAgeGroup("2025-01-01", TODAY)).toBe("over_6_months");
  });
  it("ringkasan umur menjumlah tagihan per kelompok", () => {
    const s = summarizeIsolationAging(
      [
        { isolatedSince: "2026-12-01", amount: 150_000 },
        { isolatedSince: "2026-10-01", amount: 200_000 },
        { isolatedSince: "2026-01-01", amount: 150_000 },
        { isolatedSince: null, amount: 100_000 },
      ],
      TODAY,
    );
    expect(s.groups).toEqual([
      { group: "under_6_months", count: 3, outstanding: 450_000 },
      { group: "over_6_months", count: 1, outstanding: 150_000 },
    ]);
    expect(s.total).toEqual({ count: 4, outstanding: 600_000 });
  });
});
