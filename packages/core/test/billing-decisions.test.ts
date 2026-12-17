import { describe, expect, it } from "vitest";
import {
  COMPANY_ADDRESS_MAX,
  COMPANY_LOGO_MAX_BYTES,
  COMPANY_LOGO_MIME_TYPES,
  detectFileType,
  dueDateCorrectionBlockedReason,
  isCompanyLogoMime,
  voidBlockedReason,
} from "../src";

const today = "2026-12-17";
const base = { status: "active", isFasum: false, current: "2026-12-10", next: "2026-12-30", today } as const;

describe("koreksi jatuh tempo layanan (#53)", () => {
  it("boleh untuk layanan aktif dan terisolir dengan tanggal berbeda", () => {
    expect(dueDateCorrectionBlockedReason(base)).toBeNull();
    expect(dueDateCorrectionBlockedReason({ ...base, status: "isolated" })).toBeNull();
    expect(dueDateCorrectionBlockedReason({ ...base, next: "2026-12-01" })).toBeNull();
  });

  it("menolak status lain, fasum, tanggal sama", () => {
    for (const status of ["suspended", "terminated", "pending_install"] as const) {
      expect(dueDateCorrectionBlockedReason({ ...base, status })).toMatch(/aktif atau terisolir/);
    }
    expect(dueDateCorrectionBlockedReason({ ...base, isFasum: true })).toMatch(/fasum/i);
    expect(dueDateCorrectionBlockedReason({ ...base, next: base.current })).toMatch(/sama/);
  });

  it("menolak tanggal terlalu jauh di masa lalu atau masa depan; batas tepat diterima", () => {
    expect(dueDateCorrectionBlockedReason({ ...base, next: "2020-01-01" })).toMatch(/masa lalu/);
    expect(dueDateCorrectionBlockedReason({ ...base, next: "2029-01-01" })).toMatch(/masa depan/);
    expect(dueDateCorrectionBlockedReason({ ...base, next: "2023-12-18" })).toBeNull(); // 1095 hari lalu
    expect(dueDateCorrectionBlockedReason({ ...base, next: "2028-12-16" })).toBeNull(); // 730 hari ke depan
    expect(dueDateCorrectionBlockedReason({ ...base, current: null })).toBeNull();
  });

  it("pesan batal pembayaran menunjuk ke koreksi jatuh tempo", () => {
    const reason = voidBlockedReason({
      payment: { id: "p1", code: "KW-1", source: "cashier", subscriptionId: "s1", voidedAt: null, periodEnd: "2026-12-01" },
      latest: { id: "p1", code: "KW-1" },
      currentDueDate: "2026-12-15",
    });
    expect(reason).toMatch(/Koreksi jatuh tempo/);
    expect(reason).not.toMatch(/secara manual/);
  });
});

describe("logo perusahaan (#54)", () => {
  it("hanya PNG/JPEG/WebP, maksimal 512 KB, alamat maksimal 300", () => {
    expect([...COMPANY_LOGO_MIME_TYPES]).toEqual(["image/png", "image/jpeg", "image/webp"]);
    expect(COMPANY_LOGO_MAX_BYTES).toBe(524_288);
    expect(COMPANY_ADDRESS_MAX).toBe(300);
    expect(isCompanyLogoMime("image/png")).toBe(true);
    for (const mime of ["image/svg+xml", "image/gif", "image/heic", "application/pdf", "", null, undefined]) expect(isCompanyLogoMime(mime)).toBe(false);
  });

  it("jenis file dari magic bytes: PDF/HEIC lolos detectFileType tetapi bukan jenis logo", () => {
    const pdf = detectFileType(new TextEncoder().encode("%PDF-1.4"));
    expect(pdf?.mime).toBe("application/pdf");
    expect(isCompanyLogoMime(pdf?.mime)).toBe(false);
    expect(detectFileType(new TextEncoder().encode("<svg></svg>"))).toBeNull();
  });
});
