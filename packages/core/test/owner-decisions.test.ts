import { describe, expect, it } from "vitest";
import {
  buildHotspotSsid,
  canDeferIsolation,
  canRegeneratePppoePassword,
  canReadCustomers,
  canRevealPppoePassword,
  canViewCustomerFinance,
  canViewNik,
  canWriteCustomers,
  DEFAULT_SSID_TEMPLATE,
  generatePppoePassword,
  isIsolationDeferred,
  looksGeneratedPppoePassword,
  MAX_ISOLATION_DEFERRAL_DAYS,
  PPPOE_PASSWORD_ALPHABET,
  shouldAutoIsolate,
  ssidTemplateIssues,
  validateIsolationDeferral,
  type RandomBytes,
} from "../src";

describe("password PPPoE", () => {
  it("panjang 12 bawaan, memuat huruf besar, kecil, dan angka, hanya alfabet tak-ambigu", () => {
    for (let i = 0; i < 300; i++) {
      const p = generatePppoePassword();
      expect(p).toHaveLength(12);
      expect(looksGeneratedPppoePassword(p)).toBe(true);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p).not.toMatch(/[0O1lIo]/);
    }
  });

  it("tidak berisi karakter yang merusak kutipan RouterOS atau CLI ZTE", () => {
    expect(PPPOE_PASSWORD_ALPHABET).toMatch(/^[A-Za-z0-9]+$/);
    for (const bad of ['"', "'", "\\", "$", "`", "|", "?", " ", ";", "{", "}", "[", "]"]) {
      expect(PPPOE_PASSWORD_ALPHABET.includes(bad)).toBe(false);
    }
  });

  it("panjang 10-12 saja", () => {
    expect(generatePppoePassword(10)).toHaveLength(10);
    expect(generatePppoePassword(11)).toHaveLength(11);
    expect(() => generatePppoePassword(9)).toThrow(RangeError);
    expect(() => generatePppoePassword(13)).toThrow(RangeError);
    expect(() => generatePppoePassword(10.5)).toThrow(RangeError);
  });

  it("unik antar pemanggilan dan semua karakter alfabet muncul (tanpa bias jelas)", () => {
    const seen = new Set<string>();
    const chars = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const p = generatePppoePassword();
      seen.add(p);
      for (const ch of p) chars.add(ch);
    }
    expect(seen.size).toBe(500); // 500 x 12 karakter: peluang satu karakter alfabet tak muncul < e^-100
    expect(chars.size).toBe(PPPOE_PASSWORD_ALPHABET.length);
  });

  it("memakai sumber acak yang diberikan dan menolak byte di luar batas rejection sampling", () => {
    // 255 >= limit (240 untuk 24 karakter): harus dilewati, bukan di-modulo
    let calls = 0;
    const random: RandomBytes = (n) => {
      calls++;
      return new Uint8Array(n).fill(calls === 1 ? 255 : 0);
    };
    const p = generatePppoePassword(10, random);
    expect(p).toHaveLength(10);
    expect(calls).toBeGreaterThan(1);
  });
});

describe("hak akses data pelanggan", () => {
  const roles = ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"] as const;
  const who = (fn: (r: readonly string[]) => boolean) => roles.filter((r) => fn([r]));

  it("baca: semua role (sales ikut), tulis: admin saja (+owner/super_admin)", () => {
    expect(who(canReadCustomers)).toEqual([...roles]);
    expect(who(canWriteCustomers)).toEqual(["owner", "super_admin", "admin"]);
    expect(canReadCustomers([])).toBe(false);
  });

  it("NIK: admin & kasir saja (+owner/super_admin)", () => {
    expect(who(canViewNik)).toEqual(["owner", "super_admin", "admin", "kasir"]);
  });

  it("password PPPoE: buka hanya owner/super_admin/noc, buat ulang admin+", () => {
    expect(who(canRevealPppoePassword)).toEqual(["owner", "super_admin", "noc"]);
    expect(who(canRegeneratePppoePassword)).toEqual(["owner", "super_admin", "admin"]);
  });

  it("tunda isolir: admin & kasir; data keuangan profil tidak untuk sales", () => {
    expect(who(canDeferIsolation)).toEqual(["owner", "super_admin", "admin", "kasir"]);
    expect(who(canViewCustomerFinance)).toEqual(["owner", "super_admin", "admin", "kasir", "noc", "teknisi"]);
  });

  it("role gabungan: satu role berhak sudah cukup", () => {
    expect(canViewNik(["sales", "kasir"])).toBe(true);
    expect(canViewNik(["sales", "teknisi"])).toBe(false);
  });
});

describe("shouldAutoIsolate", () => {
  const today = "2026-12-14";
  const base = { status: "active", isFasum: false, nextDueDate: "2026-12-10", isolationDeferredUntil: null };
  const auto = { mode: "auto", graceDays: 0 } as const;

  it("mode manual: tidak pernah isolir otomatis", () => {
    expect(shouldAutoIsolate(base, today, { mode: "manual", graceDays: 0 })).toEqual({ isolate: false, reason: "mode_manual" });
  });

  it("mode auto: isolir yang sudah lewat jatuh tempo, termasuk tepat hari jatuh tempo", () => {
    expect(shouldAutoIsolate(base, today, auto)).toEqual({ isolate: true, reason: "overdue" });
    expect(shouldAutoIsolate({ ...base, nextDueDate: today }, today, auto).isolate).toBe(true);
    expect(shouldAutoIsolate({ ...base, nextDueDate: "2026-12-15" }, today, auto)).toEqual({ isolate: false, reason: "within_grace" });
  });

  it("fasum, tanpa jatuh tempo, dan status selain aktif tidak diisolir", () => {
    expect(shouldAutoIsolate({ ...base, isFasum: true }, today, auto).reason).toBe("fasum");
    expect(shouldAutoIsolate({ ...base, nextDueDate: null }, today, auto).reason).toBe("no_due_date");
    for (const status of ["pending_install", "isolated", "suspended", "terminated"]) {
      expect(shouldAutoIsolate({ ...base, status }, today, auto)).toEqual({ isolate: false, reason: "not_active" });
    }
  });

  it("toleransi hari: baru diisolir setelah lewat jatuh tempo + graceDays", () => {
    const s = { ...base, nextDueDate: "2026-12-12" };
    expect(shouldAutoIsolate(s, today, { mode: "auto", graceDays: 3 })).toEqual({ isolate: false, reason: "within_grace" });
    expect(shouldAutoIsolate({ ...s, nextDueDate: "2026-12-11" }, today, { mode: "auto", graceDays: 3 }).isolate).toBe(true);
    // graceDays kosong / negatif dianggap 0
    expect(shouldAutoIsolate(s, today, { mode: "auto" }).isolate).toBe(true);
    expect(shouldAutoIsolate(s, today, { mode: "auto", graceDays: -5 }).isolate).toBe(true);
  });

  it("tunda isolir berlaku sampai akhir tanggalnya, lalu tidak berlaku lagi", () => {
    expect(shouldAutoIsolate({ ...base, isolationDeferredUntil: "2026-12-14" }, today, auto)).toEqual({ isolate: false, reason: "deferred" });
    expect(shouldAutoIsolate({ ...base, isolationDeferredUntil: "2026-12-20" }, today, auto).reason).toBe("deferred");
    expect(shouldAutoIsolate({ ...base, isolationDeferredUntil: "2026-12-13" }, today, auto)).toEqual({ isolate: true, reason: "overdue" });
    expect(isIsolationDeferred(null, today)).toBe(false);
    expect(isIsolationDeferred(undefined, today)).toBe(false);
    expect(isIsolationDeferred("2026-12-14", today)).toBe(true);
  });

  it("belum jatuh tempo tidak dilaporkan sebagai ditunda (alasan terdekat menang)", () => {
    expect(shouldAutoIsolate({ ...base, nextDueDate: "2027-01-01", isolationDeferredUntil: "2026-12-20" }, today, auto).reason).toBe("within_grace");
  });
});

describe("validateIsolationDeferral", () => {
  const today = "2026-12-14";
  it("hari ini sampai batas maksimum", () => {
    expect(validateIsolationDeferral("2026-12-14", today)).toBeNull();
    expect(validateIsolationDeferral("2026-12-13", today)).toMatch(/sebelum hari ini/);
    expect(validateIsolationDeferral("2027-02-12", today)).toBeNull(); // tepat 60 hari
    expect(MAX_ISOLATION_DEFERRAL_DAYS).toBe(60);
    expect(validateIsolationDeferral("2027-02-13", today)).toMatch(/maksimal 60 hari/);
  });
});

describe("SSID hotspot", () => {
  it("bawaan OMVI-{{nomor_admin}} memakai nomor admin yang dinormalisasi", () => {
    expect(DEFAULT_SSID_TEMPLATE).toBe("OMVI-{{nomor_admin}}");
    expect(buildHotspotSsid(DEFAULT_SSID_TEMPLATE, { adminNumber: "0812-0000-0001" })).toEqual({ ssid: "OMVI-6281200000001", warnings: [] });
    expect(buildHotspotSsid("OMVI-{{ nomor_admin }}", { adminNumber: "6281200000001" }).ssid).toBe("OMVI-6281200000001");
  });

  it("nomor admin kosong atau tidak valid: SSID OMVI + peringatan", () => {
    for (const adminNumber of ["", "   ", null, undefined, "abc"]) {
      const r = buildHotspotSsid(DEFAULT_SSID_TEMPLATE, { adminNumber });
      expect(r.ssid).toBe("OMVI");
      expect(r.warnings).toHaveLength(1);
      expect(r.warnings[0]).toContain("Nomor WhatsApp admin belum diisi");
    }
  });

  it("template tanpa nomor admin tidak perlu nomor; id_pelanggan didukung", () => {
    expect(buildHotspotSsid("OMVI-{{id_pelanggan}}", { customerId: "TSTM-0001" })).toEqual({ ssid: "OMVI-TSTM-0001", warnings: [] });
    expect(buildHotspotSsid("OMVI-WIFI", {})).toEqual({ ssid: "OMVI-WIFI", warnings: [] });
    expect(buildHotspotSsid("OMVI-{{id_pelanggan}}", {}).warnings).toHaveLength(1);
  });

  it("template tidak valid ditolak dan SSID jatuh ke cadangan", () => {
    expect(ssidTemplateIssues("")).toEqual(["Template SSID wajib diisi"]);
    expect(ssidTemplateIssues("OMVI {{nomor_admin}}")[0]).toContain("tanpa spasi");
    expect(ssidTemplateIssues("OMVI-{{rahasia}}")[0]).toContain("tidak dikenal");
    expect(ssidTemplateIssues("OMVI-{{nomor_admin")[0]).toContain("tidak lengkap");
    expect(ssidTemplateIssues("OMVI;reload")[0]).toContain("tanpa spasi");
    expect(ssidTemplateIssues("x".repeat(65))[0]).toContain("maksimal");
    expect(ssidTemplateIssues(DEFAULT_SSID_TEMPLATE)).toEqual([]);
    const r = buildHotspotSsid("OMVI {{nomor_admin}}", { adminNumber: "6281200000001" });
    expect(r.ssid).toBe("OMVI");
    expect(r.warnings[0]).toContain("Template SSID tidak valid");
  });

  it("SSID lebih dari 32 karakter dipotong dengan peringatan", () => {
    const r = buildHotspotSsid("OMVI-WIFI-RUMAH-BESAR-{{nomor_admin}}", { adminNumber: "6281200000001" });
    expect(r.ssid).toHaveLength(32);
    expect(r.warnings[0]).toContain("dipotong");
  });
});
