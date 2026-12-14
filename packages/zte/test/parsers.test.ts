import { describe, expect, it } from "vitest";
import {
  buildOnuRemovalCommands,
  cleanTerminalOutput,
  detectCliError,
  endsWithMorePrompt,
  isNoInformation,
  nextFreeOnuIndex,
  normalizeOnuPhase,
  parseAttenuation,
  parseOltRunningConfig,
  parseOnuDetailInfo,
  parseOnuStates,
  parseUncfgOnus,
  parseZteDuration,
  removeTrailingMorePrompt,
  showAttenuationCommand,
  showOltRunningConfigCommand,
  showOnuDetailCommand,
  showOnuStateCommand,
  showUncfgCommand,
  usedOnuIndexes,
} from "../src";
import {
  ATTENUATION_OFFLINE_OUTPUT,
  ATTENUATION_OUTPUT,
  DETAIL_INFO_OUTPUT,
  ERROR_INVALID_INPUT_OUTPUT,
  ONU_STATE_OUTPUT,
  ONU_STATE_OUTPUT_O7,
  RUNNING_CONFIG_OUTPUT,
  RUNNING_CONFIG_PAGED_OUTPUT,
  UNCFG_EMPTY_OUTPUT,
  UNCFG_OUTPUT,
  UNCFG_OUTPUT_PON,
  UNCFG_OUTPUT_WITH_TYPE,
} from "../src/testing/fixtures";

describe("perintah scan", () => {
  it("menyusun perintah dari kode PON ERP maupun format CLI", () => {
    expect(showUncfgCommand()).toBe("show gpon onu uncfg");
    expect(showUncfgCommand("1.1.2")).toBe("show gpon onu uncfg gpon-olt_1/1/2");
    expect(showOltRunningConfigCommand("1.1.1")).toBe("show running-config interface gpon-olt_1/1/1");
    expect(showOnuStateCommand("1/2/3")).toBe("show gpon onu state gpon-olt_1/2/3");
    expect(showAttenuationCommand("1.1.1", 5)).toBe("show pon power attenuation gpon-onu_1/1/1:5");
    expect(showOnuDetailCommand("1.1.1", 128)).toBe("show gpon onu detail-info gpon-onu_1/1/1:128");
    expect(buildOnuRemovalCommands("1.1.1", 7)).toEqual(["conf t", "interface gpon-olt_1/1/1", "no onu 7", "end"]);
  });

  it("menolak PON/nomor ONU tidak valid (tidak ada teks bebas di perintah)", () => {
    expect(() => showOnuStateCommand("1/1/1; reboot")).toThrow(/port PON/);
    expect(() => showAttenuationCommand("1.1.1", 0)).toThrow(/1-128/);
    expect(() => showOnuDetailCommand("1.1.1", 129)).toThrow(/1-128/);
    expect(() => buildOnuRemovalCommands("1.1.1", 2.5)).toThrow(/1-128/);
  });
});

describe("parseUncfgOnus", () => {
  it("format umum: OnuIndex Sn State", () => {
    expect(parseUncfgOnus(UNCFG_OUTPUT)).toEqual([
      { pon: "1/1/1", tempIndex: 1, sn: "ZTEG00000101", model: null, state: "unknown" },
      { pon: "1/1/1", tempIndex: 2, sn: "ZTEG000001A2", model: null, state: "unknown" },
      { pon: "1/2/3", tempIndex: 1, sn: "ZTEG0000B0C3", model: null, state: "unknown" },
    ]);
  });

  it("format dengan kolom Type & Pw: password registrasi tidak dikembalikan", () => {
    const list = parseUncfgOnus(UNCFG_OUTPUT_WITH_TYPE);
    expect(list).toEqual([
      { pon: "1/1/2", tempIndex: 1, sn: "ZTEG00000104", model: "ZTE-F609", state: "unknown" },
      { pon: "1/1/2", tempIndex: 2, sn: "ZTEG00000105", model: "ZTE-F670L", state: "unknown" },
    ]);
    expect(JSON.stringify(list)).not.toContain("1234567890");
  });

  it("format show pon onu uncfg (per port OLT)", () => {
    expect(parseUncfgOnus(UNCFG_OUTPUT_PON)).toEqual([
      { pon: "1/1/4", tempIndex: null, sn: "ZTEG00000106", model: "F670LV9.0", state: null },
    ]);
  });

  it("tidak ada ONU baru -> daftar kosong", () => {
    expect(parseUncfgOnus(UNCFG_EMPTY_OUTPUT)).toEqual([]);
    expect(isNoInformation(UNCFG_EMPTY_OUTPUT)).toBe(true);
    expect(parseUncfgOnus("")).toEqual([]);
  });
});

describe("parseOltRunningConfig & nomor ONU", () => {
  it("membaca nomor ONU, tipe, mode autentikasi, dan SN", () => {
    const onus = parseOltRunningConfig(RUNNING_CONFIG_OUTPUT);
    expect(onus).toEqual([
      { pon: "1/1/1", onuIndex: 1, type: "ALL", authMode: "sn", sn: "ZTEG00000001" },
      { pon: "1/1/1", onuIndex: 2, type: "ZTE-F609", authMode: "sn", sn: "ZTEG00000002" },
      { pon: "1/1/1", onuIndex: 3, type: "ALL", authMode: "sn", sn: "ZTEG0000000A" },
      { pon: "1/1/1", onuIndex: 5, type: "ALL", authMode: "pw", sn: null },
      { pon: "1/1/1", onuIndex: 7, type: "ZTE-F660", authMode: "loid", sn: null },
      { pon: "1/1/1", onuIndex: 12, type: "ALL", authMode: "sn", sn: "ZTEG0000000C" },
    ]);
    expect(JSON.stringify(onus)).not.toContain("1234567890");
    expect(usedOnuIndexes(onus)).toEqual([1, 2, 3, 5, 7, 12]);
    expect(usedOnuIndexes(onus, "1/1/2")).toEqual([]);
    expect(nextFreeOnuIndex(usedOnuIndexes(onus))).toBe(4);
  });

  it("output yang terpotong --More-- tetap terbaca utuh", () => {
    const onus = parseOltRunningConfig(RUNNING_CONFIG_PAGED_OUTPUT);
    expect(onus.map((o) => [o.pon, o.onuIndex, o.sn])).toEqual([
      ["1/1/2", 1, "ZTEG00000011"],
      ["1/1/2", 2, "ZTEG00000012"],
      ["1/1/2", 4, "ZTEG00000014"],
    ]);
  });
});

describe("nextFreeOnuIndex", () => {
  it("nomor kosong terkecil", () => {
    expect(nextFreeOnuIndex([])).toBe(1);
    expect(nextFreeOnuIndex([1, 2, 3])).toBe(4);
    expect(nextFreeOnuIndex([2, 3])).toBe(1);
    expect(nextFreeOnuIndex(new Set([1, 3, 3, 4]))).toBe(2);
  });

  it("mengabaikan nilai di luar rentang & bukan bilangan bulat", () => {
    expect(nextFreeOnuIndex([0, -1, 1.5, 200, 1])).toBe(2);
  });

  it("null bila port penuh (128 ONU) atau batas khusus", () => {
    const all = Array.from({ length: 128 }, (_, i) => i + 1);
    expect(nextFreeOnuIndex(all)).toBeNull();
    expect(nextFreeOnuIndex(all.slice(0, 127))).toBe(128);
    expect(nextFreeOnuIndex([1, 2], 2)).toBeNull();
  });
});

describe("parseOnuStates", () => {
  it("firmware V2.x: phase & channel", () => {
    const rows = parseOnuStates(ONU_STATE_OUTPUT);
    expect(rows.map((r) => [r.onuIndex, r.phase, r.phaseRaw])).toEqual([
      [1, "working", "working"],
      [2, "los", "LOS"],
      [3, "dying_gasp", "DyingGasp"],
      [5, "offline", "OffLine"],
      [7, "sync_mib", "syncMib"],
      [12, "logging", "logging"],
    ]);
    expect(rows[0]).toEqual({
      pon: "1/1/1",
      onuIndex: 1,
      adminState: "enable",
      omccState: "enable",
      phase: "working",
      phaseRaw: "working",
      channel: "1(GPON)",
    });
    expect(rows[5]!.adminState).toBe("disable");
  });

  it("firmware V1.x dengan kolom O7 State", () => {
    expect(parseOnuStates(ONU_STATE_OUTPUT_O7)).toEqual([
      { pon: "1/2/1", onuIndex: 1, adminState: "enable", omccState: "enable", phase: "working", phaseRaw: "working", channel: null },
      { pon: "1/2/1", onuIndex: 2, adminState: "enable", omccState: "disable", phase: "offline", phaseRaw: "OffLine", channel: null },
    ]);
  });

  it("tanpa header: kolom phase ditebak dari nilai yang dikenal", () => {
    const rows = parseOnuStates("1/1/1:4  enable  disable  unknown  DyingGasp\r\n1/1/1:6  enable  enable  working  1(GPON)");
    expect(rows.map((r) => r.phase)).toEqual(["dying_gasp", "working"]);
  });

  it("normalizeOnuPhase", () => {
    expect(normalizeOnuPhase("DyingGasp")).toBe("dying_gasp");
    expect(normalizeOnuPhase("OffLine")).toBe("offline");
    expect(normalizeOnuPhase("syncMib")).toBe("sync_mib");
    expect(normalizeOnuPhase("AuthFailed")).toBe("auth_failed");
    expect(normalizeOnuPhase("aneh")).toBe("unknown");
  });
});

describe("parseAttenuation", () => {
  it("ONU online: Rx/Tx sisi OLT & ONU, arah up & down", () => {
    expect(parseAttenuation(ATTENUATION_OUTPUT)).toEqual({
      up: { oltRxDbm: -21.549, onuTxDbm: 2.256, attenuationDb: 23.805 },
      down: { oltTxDbm: 5.105, onuRxDbm: -19.208, attenuationDb: 24.313 },
    });
  });

  it("ONU offline: N/A -> null", () => {
    expect(parseAttenuation(ATTENUATION_OFFLINE_OUTPUT)).toEqual({
      up: { oltRxDbm: null, onuTxDbm: null, attenuationDb: null },
      down: { oltTxDbm: 5.105, onuRxDbm: null, attenuationDb: null },
    });
  });

  it("output lain -> null", () => {
    expect(parseAttenuation(ERROR_INVALID_INPUT_OUTPUT)).toBeNull();
  });
});

describe("parseOnuDetailInfo", () => {
  it("membaca bagian penting detail-info", () => {
    const d = parseOnuDetailInfo(DETAIL_INFO_OUTPUT);
    expect(d).toMatchObject({
      interface: "gpon-onu_1/1/1:1",
      pon: "1/1/1",
      onuIndex: 1,
      name: "Pelanggan_Contoh",
      type: "ALL",
      state: "ready",
      adminState: "enable",
      phase: "working",
      phaseRaw: "working",
      configState: "success",
      authMode: "sn",
      sn: "ZTEG00000001",
      description: "TSTM-0001",
      vportMode: "gemport",
      distanceM: 1234,
      onlineDurationSec: 27 * 3600 + 5 * 60 + 9,
    });
    expect(d.history).toEqual([
      { authpassAt: "2026-12-01 08:00:00", offlineAt: "2026-12-05 21:10:11", cause: "DyingGasp" },
      { authpassAt: "2026-12-05 21:15:00", offlineAt: "2026-12-12 02:03:04", cause: "LOS" },
      { authpassAt: "2026-12-12 07:30:00", offlineAt: null, cause: null },
    ]);
    expect(d.fields["Multicast promiscuous"]).toBe("disable");
  });

  it("kolom password registrasi tidak pernah ikut dikembalikan", () => {
    const d = parseOnuDetailInfo(DETAIL_INFO_OUTPUT);
    expect(d.fields).not.toHaveProperty("Password");
    expect(JSON.stringify(d)).not.toContain("sandi-registrasi-contoh");
  });

  it("output kosong/error -> semua null", () => {
    const d = parseOnuDetailInfo("%Code 32303-GPONSRV : The ONU does not exist.");
    expect(d.interface).toBeNull();
    expect(d.phase).toBeNull();
    expect(d.history).toEqual([]);
  });

  it("parseZteDuration", () => {
    expect(parseZteDuration("3h 25m 10s")).toBe(3 * 3600 + 25 * 60 + 10);
    expect(parseZteDuration("2d 1h 0m 5s")).toBe(2 * 86400 + 3600 + 5);
    expect(parseZteDuration("0h 0m 0s")).toBe(0);
    expect(parseZteDuration("N/A")).toBeNull();
    expect(parseZteDuration("")).toBeNull();
  });
});

describe("pembersihan output & deteksi error", () => {
  it("emulasi terminal: CRLF, CR menimpa baris, backspace, escape ANSI", () => {
    expect(cleanTerminalOutput("baris 1\r\nbaris 2\r\n")).toBe("baris 1\nbaris 2\n");
    expect(cleanTerminalOutput("abcdef\rXY")).toBe("XYcdef");
    expect(cleanTerminalOutput("abc\b\bZ")).toBe("aZc");
    expect(cleanTerminalOutput("\x1b[1mtebal\x1b[0m biasa")).toBe("tebal biasa");
    expect(cleanTerminalOutput("hapus semua\r\x1b[Kbaru")).toBe("baru");
    expect(cleanTerminalOutput("a\x07b\x00c")).toBe("abc");
  });

  it("penanda --More--", () => {
    expect(endsWithMorePrompt("baris\r\n --More-- ")).toBe(true);
    expect(endsWithMorePrompt("baris\r\n\x1b[7m--More--\x1b[m")).toBe(true);
    expect(endsWithMorePrompt("ZXAN#")).toBe(false);
    expect(removeTrailingMorePrompt("baris\r\n --More-- ")).toBe("baris\r\n ");
  });

  it("detectCliError: %Error, %Code, Invalid input; 'No related information' bukan error", () => {
    expect(detectCliError(ERROR_INVALID_INPUT_OUTPUT)).toEqual({
      line: "%Error 20200: Invalid input detected at '^' marker.",
      lineNo: 2,
    });
    expect(detectCliError("ok\n%Code 32301-GPONSRV : The ONU index is already in use.")?.lineNo).toBe(2);
    expect(detectCliError("% Invalid input detected")?.line).toBe("% Invalid input detected");
    expect(detectCliError("% Unknown command.")).not.toBeNull();
    expect(detectCliError(UNCFG_EMPTY_OUTPUT)).toBeNull();
    expect(detectCliError(RUNNING_CONFIG_OUTPUT)).toBeNull();
    expect(detectCliError("[Successful]")).toBeNull();
  });
});
