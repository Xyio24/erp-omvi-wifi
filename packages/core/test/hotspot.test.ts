import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  csvCell,
  DEFAULT_HOTSPOT_SETTINGS,
  formatRupiahCard,
  groupVoucherCode,
  hotspotPermissions,
  hotspotSettingsSchema,
  evaluateVoucherUsage,
  formatQuota,
  formatUptimeLimit,
  generateVoucherCodes,
  isVoucherComment,
  maskVoucherCode,
  maskVoucherCommand,
  normalizeVoucherCode,
  planVoucherSale,
  resellerCommission,
  routerDurationSeconds,
  voucherCsv,
  voucherBatchCode,
  voucherCodeSpace,
  voucherComment,
  voucherLoginUrl,
  VOUCHER_CODE_ALPHABET,
  type VoucherUsageState,
} from "../src/hotspot";

describe("generator kode voucher", () => {
  it("menghasilkan kode unik dengan karakter yang tidak ambigu", () => {
    const codes = generateVoucherCodes({ count: 500, length: 8, randomInt });
    expect(new Set(codes).size).toBe(500);
    for (const code of codes) {
      expect(code).toHaveLength(8);
      for (const ch of code) expect(VOUCHER_CODE_ALPHABET).toContain(ch);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it("awalan dipertahankan dan kode yang sudah terpakai dihindari", () => {
    // randomInt deterministik: kode pertama = "VCABCDEF" -> bentrok dengan `taken`
    let n = 0;
    const seq = (max: number) => n++ % max;
    const taken = new Set(["VCABCDEF"]);
    const codes = generateVoucherCodes({ count: 3, length: 6, prefix: "VC", randomInt: seq, taken });
    expect(codes).toHaveLength(3);
    expect(codes.every((c) => c.startsWith("VC") && c.length === 8)).toBe(true);
    expect(codes).not.toContain("VCABCDEF");
    expect(new Set(codes).size).toBe(3);
  });

  it("menolak masukan tidak valid dan ruang kode yang terlalu sempit", () => {
    expect(() => generateVoucherCodes({ count: 0, length: 8, randomInt })).toThrow(/Jumlah/);
    expect(() => generateVoucherCodes({ count: 1, length: 3, randomInt })).toThrow(/Panjang/);
    expect(() => generateVoucherCodes({ count: 1, length: 8, prefix: "ab", randomInt })).toThrow(/Awalan/);
    expect(() => generateVoucherCodes({ count: voucherCodeSpace(4), length: 4, randomInt })).toThrow(/terlalu pendek/);
  });

  it("normalisasi, penyamaran, dan penanda komentar", () => {
    expect(normalizeVoucherCode(" ab-cd 23 ")).toBe("ABCD23");
    expect(maskVoucherCode("ABCD2345")).toBe("AB••••••");
    expect(maskVoucherCommand("/ip/hotspot/user/add =name=ABCD2345 =password=*** =comment=omvi-v:HV-2612-001")).toBe(
      "/ip/hotspot/user/add =name=AB****** =password=*** =comment=omvi-v:HV-2612-001",
    );
    expect(voucherComment("HV-2612-001")).toBe("omvi-v:HV-2612-001");
    expect(isVoucherComment("omvi-v:HV-2612-001")).toBe(true);
    expect(isVoucherComment("omvi:PLG001")).toBe(false);
    expect(isVoucherComment("omvi-v:")).toBe(false);
    expect(isVoucherComment(null)).toBe(false);
    expect(voucherBatchCode("2612", 7)).toBe("HV-2612-007");
  });
});

describe("penjualan voucher", () => {
  const v = (id: string, status: "generated" | "synced" | "sold" | "active", price = 5000) => ({ id, status, price, syncedAt: null });

  it("hanya voucher siap jual yang bisa dijual; belum tersinkron butuh izin", () => {
    expect(planVoucherSale([v("a", "synced"), v("b", "synced", 7000)], false)).toEqual({ ok: true, total: 12000, rejected: [] });
    const strict = planVoucherSale([v("a", "synced"), v("b", "generated"), v("c", "sold"), v("d", "active")], false);
    expect(strict.ok).toBe(false);
    expect(strict.rejected.map((r) => r.id)).toEqual(["b", "c", "d"]);
    expect(strict.rejected[0]!.reason).toMatch(/belum ada di router/);
    expect(planVoucherSale([v("b", "generated")], true)).toMatchObject({ ok: true, total: 5000 });
    expect(planVoucherSale([], true).ok).toBe(false);
  });

  it("komisi reseller dibulatkan ke bawah dan dibatasi", () => {
    expect(resellerCommission(10_000, 0)).toBe(0);
    expect(resellerCommission(10_001, 10)).toBe(1000);
    expect(resellerCommission(10_000, 100)).toBe(5000);
    expect(resellerCommission(0, 10)).toBe(0);
  });
});

describe("durasi, kuota, tautan", () => {
  it("durasi RouterOS", () => {
    expect(routerDurationSeconds("3h")).toBe(10_800);
    expect(routerDurationSeconds("1d2h30m")).toBe(86_400 + 7_200 + 1_800);
    expect(routerDurationSeconds("abc")).toBeNull();
    expect(routerDurationSeconds("")).toBeNull();
    expect(formatUptimeLimit("1d2h")).toBe("1 hari 2 jam");
    expect(formatUptimeLimit(null)).toBe("Tanpa batas");
  });

  it("kuota", () => {
    expect(formatQuota(null)).toBe("Tanpa batas");
    expect(formatQuota(512 * 1024 ** 2)).toBe("512 MB");
    expect(formatQuota(1024 ** 3)).toBe("1 GB");
  });

  it("tautan login hanya http(s) dan memuat kode", () => {
    expect(voucherLoginUrl("http://hotspot.contoh.test/login", "ABCD2345")).toBe("http://hotspot.contoh.test/login?username=ABCD2345&password=ABCD2345");
    expect(voucherLoginUrl("javascript:alert(1)", "ABCD2345")).toBeNull();
    expect(voucherLoginUrl("bukan url", "ABCD2345")).toBeNull();
    expect(voucherLoginUrl("", "ABCD2345")).toBeNull();
  });
});

describe("evaluasi pemakaian", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  const base: VoucherUsageState = { status: "sold", usedUptimeSec: 0, usedBytes: 0, firstUsedAt: null, expiresAt: null, lastUsedAt: null };
  const limits = { limitUptimeSec: 3600, limitBytes: null, validityDays: 7 };

  it("belum dipakai: tidak berubah", () => {
    const r = evaluateVoucherUsage(base, limits, { uptimeSec: 0, bytes: 0, disabled: false }, now);
    expect(r.changed).toBe(false);
    expect(r.status).toBe("sold");
  });

  it("mulai dipakai -> aktif, masa berlaku dihitung dari pemakaian pertama", () => {
    const r = evaluateVoucherUsage(base, limits, { uptimeSec: 120, bytes: 1000, disabled: false }, now);
    expect(r).toMatchObject({ status: "active", changed: true, usedUptimeSec: 120, usedBytes: 1000, disableOnRouter: false });
    expect(r.firstUsedAt).toEqual(now);
    expect(r.expiresAt).toEqual(new Date("2026-12-22T10:00:00Z"));
    expect(r.lastUsedAt).toEqual(now);
  });

  it("batas waktu tercapai -> habis dipakai; kuota tercapai -> habis dipakai", () => {
    expect(evaluateVoucherUsage(base, limits, { uptimeSec: 3600, bytes: 0, disabled: false }, now).status).toBe("used");
    expect(evaluateVoucherUsage(base, { ...limits, limitUptimeSec: null, limitBytes: 1000 }, { uptimeSec: 5, bytes: 1500, disabled: false }, now).status).toBe("used");
  });

  it("masa berlaku lewat -> kedaluwarsa dan perlu dinonaktifkan di router", () => {
    const active: VoucherUsageState = {
      ...base,
      status: "active",
      usedUptimeSec: 100,
      firstUsedAt: new Date("2026-12-01T00:00:00Z"),
      expiresAt: new Date("2026-12-08T00:00:00Z"),
      lastUsedAt: new Date("2026-12-01T00:00:00Z"),
    };
    const r = evaluateVoucherUsage(active, limits, { uptimeSec: 100, bytes: 0, disabled: false }, now);
    expect(r).toMatchObject({ status: "expired", disableOnRouter: true, changed: true });
    // sudah nonaktif di router -> tidak perlu menulis lagi
    expect(evaluateVoucherUsage(active, limits, { uptimeSec: 100, bytes: 0, disabled: true }, now).disableOnRouter).toBe(false);
  });

  it("status lain tidak dievaluasi; penghitung yang direset tidak menurunkan nilai", () => {
    const disabled: VoucherUsageState = { ...base, status: "disabled" };
    expect(evaluateVoucherUsage(disabled, limits, { uptimeSec: 999, bytes: 9, disabled: false }, now)).toMatchObject({ status: "disabled", changed: false });
    const active: VoucherUsageState = { ...base, status: "active", usedUptimeSec: 500, usedBytes: 50, firstUsedAt: now, expiresAt: null, lastUsedAt: now };
    const r = evaluateVoucherUsage(active, { ...limits, validityDays: null }, { uptimeSec: 10, bytes: 5, disabled: false }, now);
    expect(r.usedUptimeSec).toBe(500);
    expect(r.changed).toBe(false);
  });
});

describe("CSV", () => {
  it("kutip, escape, dan netralkan rumus", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell(null)).toBe("");
    expect(voucherCsv(["Kode", "Harga"], [["AB", 5000]])).toBe("Kode,Harga\r\nAB,5000\r\n");
  });
});

describe("hak akses hotspot", () => {
  it("owner/super admin/admin/noc mengelola; kasir menjual & mencetak; peran lain ditolak", () => {
    for (const role of ["owner", "super_admin", "admin", "noc"]) {
      expect(hotspotPermissions([role]), role).toEqual({ view: true, manage: true, sell: true, print: true });
    }
    expect(hotspotPermissions(["kasir"])).toEqual({ view: true, manage: false, sell: true, print: true });
    for (const role of ["teknisi", "sales", "viewer"]) {
      expect(hotspotPermissions([role]), role).toEqual({ view: false, manage: false, sell: false, print: false });
    }
    expect(hotspotPermissions([])).toEqual({ view: false, manage: false, sell: false, print: false });
    expect(hotspotPermissions(["teknisi", "kasir"]).sell).toBe(true);
  });
});

describe("pengaturan hotspot", () => {
  it("bawaan aman: tanpa QR, tidak boleh jual voucher belum tersinkron, komisi 0", () => {
    expect(hotspotSettingsSchema.parse({})).toEqual(DEFAULT_HOTSPOT_SETTINGS);
    expect(DEFAULT_HOTSPOT_SETTINGS).toMatchObject({ allowSaleUnsynced: false, resellerCommissionPercent: 0, loginUrl: "" });
  });

  it("menolak URL login selain http/https, nama server berbahaya, dan komisi di luar batas", () => {
    for (const bad of [{ loginUrl: "javascript:alert(1)" }, { loginUrl: "ftp://contoh.test" }, { server: "a;b" }, { resellerCommissionPercent: 51 }, { resellerCommissionPercent: -1 }, { usageIntervalMinutes: -1 }, { routerId: "x" }]) {
      expect(hotspotSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(hotspotSettingsSchema.safeParse({ loginUrl: "http://wifi.contoh.test/login", server: "hotspot-vlan999", resellerCommissionPercent: 10 }).success).toBe(true);
  });
});

describe("tampilan kartu", () => {
  it("kode dikelompokkan dan rupiah diformat", () => {
    expect(groupVoucherCode("ABCD2345")).toBe("ABCD-2345");
    expect(groupVoucherCode("ABCDEFG")).toBe("ABCD-EFG");
    expect(formatRupiahCard(5000)).toMatch(/^Rp\s5\.000$/);
  });
});
