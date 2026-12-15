/**
 * @omvi/mikrotik: driver RouterOS API untuk PPPoE (secret, isolir), traffic (NOC), dan hotspot.
 *
 * Pemakaian:
 *
 *   // Bawaan untuk aksi perangkat: dry-run (hanya mencatat perintah, tidak menyentuh router).
 *   const { result, writes } = await runMikrotik(conn, {}, (api) => api.isolate("PLG001", "ISOLIR"));
 *   writes; // ["/ppp/secret/set =.id=*DRY1 =profile=ISOLIR", "/ppp/active/remove =.id=*DRY2"]
 *
 *   // Live (hanya bila mode live sudah diaktifkan pemilik): TLS + pin sidik jari sertifikat router.
 *   const conn = { host, username, password, tls: { fingerprint256 } };
 *   await runMikrotik(conn, { mode: "live" }, (api) => api.restore("PLG001", "PAKET-10M"));
 *
 *   // Aksi antrean jaringan ERP (isolir, buka isolir, sinkron/nonaktifkan secret, putus sesi):
 *   await runMikrotik(conn, { mode }, (api) => runPppAction(api, "sync_secret", { username, password, profile }));
 *
 *   // Tingkat rendah: new MikrotikApi(new DryRunExecutor()) atau withRouterOs(conn, fn).
 *
 * Simulator RouterOS untuk tes ada di "@omvi/mikrotik/testing".
 */
export * from "./errors";
export {
  DEFAULT_MAX_WORD_BYTES,
  MAX_WORD_LENGTH,
  decodeLength,
  encodeLength,
  encodeSentence,
  encodeWord,
  parseReply,
  SentenceDecoder,
  type DecodedLength,
  type RouterOsReply,
  type SentenceDecoderOptions,
  type WordEncoding,
} from "./protocol";
export {
  buildCommandWords,
  formatCommand,
  isReadOnlyCommand,
  isSensitiveKey,
  redactCommand,
  type ExecuteOptions,
  type RouterOsCommand,
  type RouterOsExecutor,
  type RouterOsRecord,
  type RouterOsResult,
} from "./command";
export {
  DEFAULT_API_PORT,
  DEFAULT_API_SSL_PORT,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  normalizeFingerprint,
  RouterOsClient,
  type RouterOsConnectOptions,
  type RouterOsTlsOptions,
} from "./client";
export { DRY_RUN_ID_PREFIX, DryRunExecutor, isSyntheticDryRunId, type DryRunOptions, type RecordedCommand } from "./dry-run";
export * from "./ppp";
export * from "./interfaces";
export * from "./system";
export * from "./hotspot";
export * from "./isolation";
export * from "./ppp-actions";
export * from "./voucher-actions";
export * from "./safety";
export {
  MikrotikApi,
  runMikrotik,
  withRouterOs,
  WriteRecorder,
  type MikrotikMode,
  type MikrotikRunOptions,
  type MikrotikRunResult,
} from "./api";
export { parseBool, parseDuration, parseNumber } from "./values";
