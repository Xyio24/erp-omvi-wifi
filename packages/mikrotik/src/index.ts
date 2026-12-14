/**
 * @omvi/mikrotik: driver RouterOS API untuk PPPoE (secret, isolir), traffic (NOC), dan hotspot.
 *
 * Pemakaian:
 *
 *   // Bawaan untuk aksi perangkat: dry-run (hanya mencatat perintah, tidak menyentuh router).
 *   const dry = new DryRunExecutor();
 *   const result = await new MikrotikApi(dry).isolate("PLG001", "ISOLIR");
 *   dry.preview(); // ["/ppp/secret/set =.id=*DRY1 =profile=ISOLIR", "/ppp/active/remove =.id=*DRY2"]
 *
 *   // Live (hanya bila mode live sudah diaktifkan pemilik): TLS + pin sidik jari sertifikat router.
 *   await withRouterOs(
 *     { host, username, password, tls: { fingerprint256 } },
 *     (api) => api.restore("PLG001", "PAKET-10M"),
 *   );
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
export { DRY_RUN_ID_PREFIX, DryRunExecutor, type DryRunOptions, type RecordedCommand } from "./dry-run";
export * from "./ppp";
export * from "./interfaces";
export * from "./system";
export * from "./hotspot";
export * from "./isolation";
export { MikrotikApi, withRouterOs } from "./api";
export { parseBool, parseDuration, parseNumber } from "./values";
