/**
 * Contoh output CLI ZTE C320/C300 untuk tes parser. Bentuk kolom & pesan meniru OLT asli,
 * semua NILAI fiktif (SN ZTEG000000xx, nama "Pelanggan_Contoh", ID pelanggan contoh).
 * Baris diakhiri CRLF seperti di sesi telnet.
 */
const crlf = (lines: string[]) => lines.join("\r\n");

/** "show gpon onu uncfg" (format umum C320/C300). */
export const UNCFG_OUTPUT = crlf([
  "OnuIndex                 Sn                  State",
  "---------------------------------------------------------------------",
  "gpon-onu_1/1/1:1         ZTEG00000101        unknown",
  "gpon-onu_1/1/1:2         ZTEG000001A2        unknown",
  "gpon-onu_1/2/3:1         zteg0000b0c3        unknown",
]);

/** Format firmware lama dengan kolom Type & Pw. */
export const UNCFG_OUTPUT_WITH_TYPE = crlf([
  "OnuIndex            Type        Sn              Pw          State",
  "-----------------------------------------------------------------------",
  "gpon-onu_1/1/2:1    ZTE-F609    ZTEG00000104    N/A         unknown",
  "gpon-onu_1/1/2:2    ZTE-F670L   ZTEG00000105    1234567890  unknown",
]);

/** "show pon onu uncfg" (firmware baru, per port OLT, tanpa nomor sementara). */
export const UNCFG_OUTPUT_PON = crlf([
  "OltIndex            Model                SN                  PW",
  "--------------------------------------------------------------------------",
  "gpon-olt_1/1/4      F670LV9.0            ZTEG00000106        N/A",
]);

/** Tidak ada ONU baru: ZTE memakai format %Code, tapi ini BUKAN error. */
export const UNCFG_EMPTY_OUTPUT = "%Code 32310-GPONSRV : No related information to show.";

/** "show running-config interface gpon-olt_1/1/1" (registrasi SN, password, dan LOID). */
export const RUNNING_CONFIG_OUTPUT = crlf([
  "Building configuration...",
  "!",
  "interface gpon-olt_1/1/1",
  "  no shutdown",
  "  linktrap disable",
  "  onu 1 type ALL sn ZTEG00000001",
  "  onu 2 type ZTE-F609 sn ZTEG00000002",
  "  onu 3 type ALL sn zteg0000000a vport-mode manual",
  "  onu 5 type ALL pw 1234567890",
  "  onu 7 type ZTE-F660 loid LOIDCONTOH01",
  "  onu 12 type ALL sn ZTEG0000000C",
  "!",
  "end",
]);

/**
 * Running-config yang terpotong paging "--More--" lalu dihapus OLT dengan backspace
 * (bila "terminal length 0" tidak berlaku).
 */
export const RUNNING_CONFIG_PAGED_OUTPUT = [
  "interface gpon-olt_1/1/2\r\n",
  "  onu 1 type ALL sn ZTEG00000011\r\n",
  " --More-- ",
  `${"\b".repeat(10)}${" ".repeat(10)}${"\b".repeat(10)}`,
  "  onu 2 type ALL sn ZTEG00000012\r\n",
  "\x1b[7m--More--\x1b[m\r\x1b[K",
  "  onu 4 type ALL sn ZTEG00000014\r\n",
  "!\r\n",
].join("");

/** "show gpon onu state gpon-olt_1/1/1" (firmware V2.x, kolom Channel). */
export const ONU_STATE_OUTPUT = crlf([
  "OnuIndex   Admin State  OMCC State  Phase State  Channel",
  "--------------------------------------------------------------",
  "1/1/1:1    enable       enable      working      1(GPON)",
  "1/1/1:2    enable       disable     LOS          1(GPON)",
  "1/1/1:3    enable       disable     DyingGasp    1(GPON)",
  "1/1/1:5    enable       disable     OffLine      1(GPON)",
  "1/1/1:7    enable       enable      syncMib      1(GPON)",
  "1/1/1:12   disable      disable     logging      1(GPON)",
  "ONU Number: 6/128",
]);

/** Firmware V1.x: ada kolom "O7 State" sebelum Phase State, tanpa Channel. */
export const ONU_STATE_OUTPUT_O7 = crlf([
  "OnuIndex                 Admin State OMCC State O7 State    Phase State",
  "------------------------------------------------------------------------",
  "gpon-onu_1/2/1:1         enable      enable     operation   working",
  "gpon-onu_1/2/1:2         enable      disable    unknown     OffLine",
]);

/** "show pon power attenuation gpon-onu_1/1/1:1" (ONU online). */
export const ATTENUATION_OUTPUT = crlf([
  "           OLT                  ONU              Attenuation",
  "--------------------------------------------------------------------------",
  " up      Rx :-21.549(dbm)      Tx:2.256(dbm)        23.805(dB)",
  "",
  " down    Tx :5.105(dbm)        Rx:-19.208(dbm)      24.313(dB)",
]);

/** ONU offline: nilai sisi ONU N/A. */
export const ATTENUATION_OFFLINE_OUTPUT = crlf([
  "           OLT                  ONU              Attenuation",
  "--------------------------------------------------------------------------",
  " up      Rx :N/A(dbm)          Tx:N/A(dbm)          N/A(dB)",
  "",
  " down    Tx :5.105(dbm)        Rx:N/A(dbm)          N/A(dB)",
]);

/** Bagian penting "show gpon onu detail-info gpon-onu_1/1/1:1". */
export const DETAIL_INFO_OUTPUT = crlf([
  "ONU interface:         gpon-onu_1/1/1:1",
  "  Name:                Pelanggan_Contoh",
  "  Type:                ALL",
  "  State:               ready",
  "  Configured channel:  1(GPON)",
  "  Current channel:     1(GPON)",
  "  Admin state:         enable",
  "  Phase state:         working",
  "  Config state:        success",
  "  Authentication mode: sn",
  "  SN Bind:             enable with SN check",
  "  Serial number:       ZTEG00000001",
  "  Password:            sandi-registrasi-contoh",
  "  Description:         TSTM-0001",
  "  Vport mode:          gemport",
  "  DBA Mode:            Hybrid",
  "  ONU Status:          enable",
  "  ONU Distance:        1234m",
  "  Online Duration:     27h 5m 9s",
  "  FEC:                 none",
  "  1PPS+ToD:            disable",
  "  Multicast promiscuous:disable",
  "------------------------------------------",
  "       Authpass Time          OfflineTime             Cause",
  "   1   2026-12-01 08:00:00    2026-12-05 21:10:11     DyingGasp",
  "   2   2026-12-05 21:15:00    2026-12-12 02:03:04     LOS",
  "   3   2026-12-12 07:30:00    0000-00-00 00:00:00",
  "   4   0000-00-00 00:00:00    0000-00-00 00:00:00",
]);

/** Contoh pesan error OLT saat perintah ditolak. */
export const ERROR_INVALID_INPUT_OUTPUT = crlf([
  "                      ^",
  "%Error 20200: Invalid input detected at '^' marker.",
]);
