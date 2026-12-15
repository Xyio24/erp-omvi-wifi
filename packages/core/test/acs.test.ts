import { describe, expect, it } from "vitest";
import {
  ACS_HIDDEN_SETTING_KEYS,
  ACS_WRITE_ACTIONS,
  DEFAULT_GENIEACS_SETTINGS,
  acsNbiUrlIssue,
  acsSerialCandidates,
  acsWifiInputSchema,
  genieacsSettingsSchema,
  isAcsWriteAction,
  isFinalAcsRunStatus,
  isStaleInform,
  matchAcsDevice,
  parseGenieacsSettings,
  resolveAcsMode,
  type AcsLinkCandidate,
} from "../src";

describe("acsNbiUrlIssue: NBI hanya di jaringan lokal", () => {
  it.each(["http://127.0.0.1:7557", "http://localhost:7557", "http://genieacs:7557", "http://10.20.30.40:7557", "http://192.168.1.5:7557", "http://172.20.0.4:7557", "http://acs.lan:7557", "http://[::1]:7557", "https://192.0.2.10:7557"])(
    "%s sah",
    (url) => {
      expect(acsNbiUrlIssue(url)).toBeNull();
    },
  );
  it.each(["http://8.8.8.8:7557", "http://example.com:7557", "https://acs.contoh.id", "http://172.32.0.1:7557", "http://[2001:db8::1]:7557"])("%s ditolak (bukan jaringan lokal)", (url) => {
    expect(acsNbiUrlIssue(url)).toMatch(/lokal|internal/);
  });
  it.each(["ftp://127.0.0.1", "not a url", "http://user:pass@127.0.0.1:7557", "http://127.0.0.1:7557/devices", "http://127.0.0.1:7557/?a=1"])("%s ditolak (bentuk tidak sah)", (url) => {
    expect(acsNbiUrlIssue(url)).not.toBeNull();
  });
});

describe("pengaturan genieacs", () => {
  it("bawaan: mati, hanya-baca, WiFi lewat OLT", () => {
    expect(DEFAULT_GENIEACS_SETTINGS).toMatchObject({ enabled: false, liveWrites: false, wifiChangeVia: "olt" });
    expect(genieacsSettingsSchema.parse({ nbiUrl: "" })).toEqual(DEFAULT_GENIEACS_SETTINGS);
  });
  it("menyalakan integrasi butuh alamat NBI", () => {
    expect(genieacsSettingsSchema.safeParse({ enabled: true, nbiUrl: "" }).success).toBe(false);
    expect(genieacsSettingsSchema.safeParse({ enabled: true, nbiUrl: "http://127.0.0.1:7557/" }).data?.nbiUrl).toBe("http://127.0.0.1:7557");
  });
  it("menolak NBI publik, interval di luar batas, dan band/jalur tak dikenal", () => {
    expect(genieacsSettingsSchema.safeParse({ nbiUrl: "http://8.8.8.8:7557" }).success).toBe(false);
    expect(genieacsSettingsSchema.safeParse({ nbiUrl: "", refreshMinutes: 1 }).success).toBe(false);
    expect(genieacsSettingsSchema.safeParse({ nbiUrl: "", wifiChangeVia: "tr069" }).success).toBe(false);
  });
  it("nilai rusak dibaca sebagai bawaan (aman)", () => {
    expect(parseGenieacsSettings({ enabled: "ya" })).toEqual(DEFAULT_GENIEACS_SETTINGS);
    expect(parseGenieacsSettings(undefined)).toEqual(DEFAULT_GENIEACS_SETTINGS);
  });
  it("baris rahasia tidak ikut daftar pengaturan biasa", () => {
    expect(ACS_HIDDEN_SETTING_KEYS).toEqual(["genieacs_credentials", "genieacs_sync_state"]);
  });
});

describe("resolveAcsMode", () => {
  const on = { enabled: true, nbiUrl: "http://127.0.0.1:7557", liveWrites: false };
  it("integrasi mati = tidak boleh apa pun", () => {
    for (const action of ["sync", "reboot", "wifi", "test_connection", "refresh"] as const) {
      expect(resolveAcsMode({ ...on, enabled: false }, action).allowed).toBe(false);
    }
  });
  it("tanpa alamat NBI tidak boleh", () => {
    expect(resolveAcsMode({ ...on, nbiUrl: "" }, "sync").allowed).toBe(false);
  });
  it("aksi baca selalu live saat menyala; aksi tulis dry-run tanpa liveWrites", () => {
    expect(resolveAcsMode(on, "sync")).toMatchObject({ allowed: true, mode: "live" });
    expect(resolveAcsMode(on, "refresh")).toMatchObject({ allowed: true, mode: "live" });
    for (const action of ACS_WRITE_ACTIONS) expect(resolveAcsMode(on, action)).toMatchObject({ allowed: true, mode: "dry_run" });
    for (const action of ACS_WRITE_ACTIONS) expect(resolveAcsMode({ ...on, liveWrites: true }, action)).toMatchObject({ allowed: true, mode: "live" });
  });
  it("hanya reboot dan wifi yang dianggap aksi tulis", () => {
    expect(ACS_WRITE_ACTIONS).toEqual(["reboot", "wifi"]);
    expect(isAcsWriteAction("sync")).toBe(false);
    expect(isFinalAcsRunStatus("queued")).toBe(false);
    expect(isFinalAcsRunStatus("dry_run")).toBe(true);
  });
});

describe("acsSerialCandidates (format SN ZTE)", () => {
  it("SN baku", () => {
    expect(acsSerialCandidates("ZTEG00000001")).toEqual(["ZTEG00000001"]);
    expect(acsSerialCandidates("  zteg00000001 ")).toEqual(["ZTEG00000001"]);
  });
  it("heksadesimal 16 digit (ASCII vendor + 8 digit)", () => {
    // 5A544547 = "ZTEG"
    expect(acsSerialCandidates("5A54454700000001")).toEqual(["ZTEG00000001"]);
  });
  it("dengan awalan SN: dan pemisah", () => {
    expect(acsSerialCandidates("SN:ZTEG-0000-0001")).toEqual(["ZTEG00000001"]);
  });
  it("awalan OUI di depan SN diabaikan", () => {
    expect(acsSerialCandidates("00259E-ZTEG00000001")).toContain("ZTEG00000001");
  });
  it("kosong/tidak dikenal", () => {
    expect(acsSerialCandidates(null)).toEqual([]);
    expect(acsSerialCandidates("???")).toEqual([]);
    expect(acsSerialCandidates("123")).toEqual([]);
  });
});

describe("matchAcsDevice (aturan penautan)", () => {
  const cands: AcsLinkCandidate[] = [
    { subscriptionId: "s1", gponSn: "ZTEG00000001", pppoeUsername: "contoh0001@omvi.test" },
    { subscriptionId: "s2", gponSn: "ZTEG00000002", pppoeUsername: "contoh0002@omvi.test" },
    { subscriptionId: "s3", gponSn: null, pppoeUsername: "contoh0003@omvi.test" },
  ];
  it("cocok lewat SN", () => {
    expect(matchAcsDevice({ serialNumber: "ZTEG00000002", pppoeUsernames: [] }, cands)).toEqual({ kind: "linked", subscriptionId: "s2", by: "serial" });
  });
  it("cocok lewat SN format heksadesimal", () => {
    expect(matchAcsDevice({ serialNumber: "5A54454700000001", pppoeUsernames: [] }, cands)).toMatchObject({ kind: "linked", subscriptionId: "s1" });
  });
  it("cocok lewat username PPPoE (tanpa pengaruh huruf besar) bila SN tidak dikenal", () => {
    expect(matchAcsDevice({ serialNumber: "ZTEG0000FFFF", pppoeUsernames: ["Contoh0003@omvi.test"] }, cands)).toEqual({ kind: "linked", subscriptionId: "s3", by: "pppoe" });
  });
  it("SN dan PPPoE menunjuk layanan yang sama = tertaut lewat SN", () => {
    expect(matchAcsDevice({ serialNumber: "ZTEG00000001", pppoeUsernames: ["contoh0001@omvi.test"] }, cands)).toMatchObject({ kind: "linked", subscriptionId: "s1", by: "serial" });
  });
  it("SN dan PPPoE menunjuk layanan berbeda = konflik, tidak ditautkan otomatis", () => {
    const r = matchAcsDevice({ serialNumber: "ZTEG00000001", pppoeUsernames: ["contoh0002@omvi.test"] }, cands);
    expect(r.kind).toBe("conflict");
  });
  it("satu kunci cocok ke banyak layanan = konflik", () => {
    const dup = [...cands, { subscriptionId: "s9", gponSn: "ZTEG00000001", pppoeUsername: "contoh0009@omvi.test" }];
    expect(matchAcsDevice({ serialNumber: "ZTEG00000001", pppoeUsernames: [] }, dup).kind).toBe("conflict");
  });
  it("tidak ada yang cocok", () => {
    expect(matchAcsDevice({ serialNumber: "ZTEG0000AAAA", pppoeUsernames: ["tidak-ada"] }, cands)).toEqual({ kind: "none" });
    expect(matchAcsDevice({ serialNumber: null, pppoeUsernames: [] }, cands)).toEqual({ kind: "none" });
  });
});

describe("isStaleInform", () => {
  const now = new Date("2026-03-10T12:00:00Z");
  it("tidak pernah inform = basi", () => {
    expect(isStaleInform(null, now, 24)).toBe(true);
  });
  it("batas jam", () => {
    expect(isStaleInform(new Date("2026-03-10T00:00:00Z"), now, 24)).toBe(false);
    expect(isStaleInform(new Date("2026-03-09T11:00:00Z"), now, 24)).toBe(true);
    expect(isStaleInform("tidak-valid", now, 24)).toBe(true);
  });
});

describe("acsWifiInputSchema", () => {
  it("butuh SSID atau password", () => {
    expect(acsWifiInputSchema.safeParse({}).success).toBe(false);
    expect(acsWifiInputSchema.safeParse({ ssid: "Contoh-WiFi" }).data).toMatchObject({ band: "all" });
    expect(acsWifiInputSchema.safeParse({ password: "sandi-contoh-1" }).success).toBe(true);
  });
  it("membatasi panjang dan karakter", () => {
    expect(acsWifiInputSchema.safeParse({ ssid: "x".repeat(33) }).success).toBe(false);
    expect(acsWifiInputSchema.safeParse({ password: "pendek" }).success).toBe(false);
    expect(acsWifiInputSchema.safeParse({ password: "sandi\ncontoh" }).success).toBe(false);
    expect(acsWifiInputSchema.safeParse({ ssid: "WiFi Rumah", band: "6" }).success).toBe(false);
  });
});
