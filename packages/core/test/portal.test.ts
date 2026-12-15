import { describe, expect, it } from "vitest";
import {
  PORTAL_LINK_TTL_MS,
  PORTAL_OTP_MAX_ATTEMPTS,
  PORTAL_OTP_TTL_MS,
  PORTAL_SESSION_TTL_MS,
  TICKET_CHANNELS,
  TICKET_CHANNEL_LABELS,
  TICKET_MANUAL_CHANNELS,
  customerTicketTimeline,
  formatDateTimeId,
  isPortalOtpFormat,
  isPortalPath,
  maskPhone,
  portalDueText,
  portalLinkExpiry,
  portalLinkState,
  portalOtpExpiry,
  portalOtpState,
  portalSessionAlive,
  portalSessionExpiry,
  portalSessionNeedsTouch,
  portalWifiProblems,
  portalWifiRunState,
} from "../src";

const T0 = new Date("2026-12-15T01:00:00.000Z");
const plus = (ms: number) => new Date(T0.getTime() + ms);

describe("OTP portal", () => {
  it("format 6 angka", () => {
    expect(isPortalOtpFormat("123456")).toBe(true);
    for (const bad of ["12345", "1234567", "12345a", "", " 12345"]) expect(isPortalOtpFormat(bad)).toBe(false);
  });
  it("berlaku 5 menit, maksimal 5 percobaan, sekali pakai", () => {
    const otp = { expiresAt: portalOtpExpiry(T0), attempts: 0, consumedAt: null };
    expect(PORTAL_OTP_TTL_MS).toBe(5 * 60_000);
    expect(portalOtpState(otp, plus(299_000))).toBe("ok_to_compare");
    expect(portalOtpState(otp, plus(300_000))).toBe("expired");
    expect(portalOtpState({ ...otp, attempts: PORTAL_OTP_MAX_ATTEMPTS - 1 }, T0)).toBe("ok_to_compare");
    expect(portalOtpState({ ...otp, attempts: PORTAL_OTP_MAX_ATTEMPTS }, T0)).toBe("locked");
    expect(portalOtpState({ ...otp, consumedAt: T0 }, T0)).toBe("consumed");
  });
});

describe("tautan login & sesi", () => {
  it("tautan 24 jam, sekali pakai, bisa dicabut", () => {
    const link = { expiresAt: portalLinkExpiry(T0), usedAt: null, revokedAt: null };
    expect(PORTAL_LINK_TTL_MS).toBe(24 * 3_600_000);
    expect(portalLinkState(link, plus(PORTAL_LINK_TTL_MS - 1))).toBe("ok");
    expect(portalLinkState(link, plus(PORTAL_LINK_TTL_MS))).toBe("expired");
    expect(portalLinkState({ ...link, usedAt: T0 }, T0)).toBe("used");
    expect(portalLinkState({ ...link, revokedAt: T0 }, T0)).toBe("revoked");
  });
  it("sesi 30 hari bergulir; disentuh paling sering sekali per jam", () => {
    expect(PORTAL_SESSION_TTL_MS).toBe(30 * 86_400_000);
    const s = { expiresAt: portalSessionExpiry(T0), revokedAt: null };
    expect(portalSessionAlive(s, plus(PORTAL_SESSION_TTL_MS - 1))).toBe(true);
    expect(portalSessionAlive(s, plus(PORTAL_SESSION_TTL_MS))).toBe(false);
    expect(portalSessionAlive({ ...s, revokedAt: T0 }, T0)).toBe(false);
    expect(portalSessionNeedsTouch(T0, plus(3_599_000))).toBe(false);
    expect(portalSessionNeedsTouch(T0, plus(3_600_000))).toBe(true);
  });
});

describe("tampilan", () => {
  it("nomor HP disamarkan", () => {
    expect(maskPhone("0812-0000-0001")).toBe("0812****0001");
    expect(maskPhone("628120000123")).toBe("6281****0123");
    expect(maskPhone("123")).toBeNull();
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone("0812-0000-0001")).not.toContain("0000");
  });
  it("path portal", () => {
    expect(isPortalPath("/portal")).toBe(true);
    expect(isPortalPath("/portal/masuk")).toBe(true);
    expect(isPortalPath("/portalx")).toBe(false);
    expect(isPortalPath("/customers")).toBe(false);
  });
  it("teks jatuh tempo", () => {
    expect(portalDueText(null, "2026-12-15")).toBeNull();
    expect(portalDueText("2026-12-15", "2026-12-15")).toBe("Sudah jatuh tempo");
    expect(portalDueText("2026-12-20", "2026-12-15")).toBe("5 hari lagi");
  });
  it("tanggal-jam di zona Jakarta", () => {
    expect(formatDateTimeId(new Date("2026-12-15T01:05:00.000Z"))).toMatch(/^15 Des 2026 08[.:]05$/);
  });
});

describe("saluran tiket portal", () => {
  it("portal ada di saluran, berlabel, tetapi bukan saluran manual staf", () => {
    expect(TICKET_CHANNELS).toContain("portal");
    expect(TICKET_CHANNEL_LABELS.portal).toBe("Portal pelanggan");
    expect(TICKET_MANUAL_CHANNELS).not.toContain("portal");
  });
});

describe("linimasa tiket untuk pelanggan", () => {
  const ev = (over: Partial<Parameters<typeof customerTicketTimeline>[0][number]>) => ({
    id: 1,
    kind: "comment",
    visibility: "internal",
    body: "rahasia internal",
    toStatus: null,
    meta: null,
    at: T0,
    ...over,
  });
  it("catatan internal, penugasan, WO, dan update tidak pernah ikut", () => {
    const out = customerTicketTimeline([
      ev({ id: 1, kind: "comment", visibility: "internal", body: "catatan internal" }),
      ev({ id: 2, kind: "assignment", visibility: "customer", body: "ditugaskan ke Budi" }),
      ev({ id: 3, kind: "work_order", visibility: "customer", body: "WO-1" }),
      ev({ id: 4, kind: "update", visibility: "customer", body: "prioritas diubah" }),
    ]);
    expect(out).toEqual([]);
    expect(JSON.stringify(out)).not.toContain("internal");
  });
  it("komentar berlabel pelanggan tampil; asal portal = pelanggan sendiri, selain itu tim", () => {
    const out = customerTicketTimeline([
      ev({ id: 1, visibility: "customer", body: "dari portal", meta: { source: "portal" } }),
      ev({ id: 2, visibility: "customer", body: "balasan tim" }),
    ]);
    expect(out.map((e) => [e.by, e.text])).toEqual([
      ["customer", "dari portal"],
      ["staff", "balasan tim"],
    ]);
  });
  it("perubahan status berupa teks baku; isi catatan staf dibuang kecuali customerNote", () => {
    const out = customerTicketTimeline([
      ev({ id: 1, kind: "status", toStatus: "in_progress", body: "kabel putus di tiang, tagih biaya" }),
      ev({ id: 2, kind: "status", toStatus: "resolved", body: "internal", meta: { customerNote: "Kabel diganti" } }),
      ev({ id: 3, kind: "created", body: "Tiket dibuat (internal)" }),
    ]);
    expect(out[0]!.text).toBe("Tiket sedang diproses tim kami");
    expect(out[1]!.text).toBe("Tiket sudah diselesaikan: Kabel diganti");
    expect(out[2]!.text).toBe("Laporan diterima");
    expect(JSON.stringify(out)).not.toMatch(/tiang|tagih|internal/);
  });
});

describe("WiFi", () => {
  it("validasi SSID dan password", () => {
    expect(portalWifiProblems({})).toHaveLength(1);
    expect(portalWifiProblems({ ssid: "OMVI-Rumah_01" })).toEqual([]);
    expect(portalWifiProblems({ ssid: "nama wifi" })).toHaveLength(1);
    expect(portalWifiProblems({ ssid: "a".repeat(33) })).toHaveLength(1);
    expect(portalWifiProblems({ password: "sandi-wifi-uji1" })).toEqual([]);
    expect(portalWifiProblems({ password: "pendek" })).toHaveLength(1);
    expect(portalWifiProblems({ password: "ada spasi disini" })).toHaveLength(1);
    expect(portalWifiProblems({ password: 'kutip"ganda-uji' })).toHaveLength(1);
  });
  it("status run dalam bahasa pelanggan; galat teknis tidak diteruskan", () => {
    expect(portalWifiRunState("queued")).toBe("pending");
    expect(portalWifiRunState("running")).toBe("pending");
    expect(portalWifiRunState("ok")).toBe("applied");
    expect(portalWifiRunState("dry_run")).toBe("recorded");
    expect(portalWifiRunState("failed")).toBe("failed");
    expect(portalWifiRunState("apa-saja")).toBe("failed");
  });
});
