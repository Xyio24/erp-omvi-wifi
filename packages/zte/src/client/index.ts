/**
 * @omvi/zte/client: koneksi ke OLT ZTE (telnet/SSH), sesi CLI, eksekusi perintah (default
 * dry-run), dan scan read-only. Hanya untuk server (memakai node:net & ssh2).
 */
export {
  ZteCliSession,
  type CliLogEntry,
  type CliMode,
  type ExecOptions,
  type ScriptFailure,
  type ScriptResult,
  type ScriptStep,
  type ZteSessionOptions,
} from "./session";
export {
  BaseTransport,
  connectSsh,
  connectTelnet,
  sshFingerprint,
  type CliTransport,
  type SshConnectOptions,
  type SshTransport,
  type TelnetConnectOptions,
  type TransportKind,
} from "./transport";
export { TelnetNegotiator, encodeTelnetText, type TelnetFeedResult, type TelnetPolicy } from "./telnet-protocol";
export {
  ZteOlt,
  createTransport,
  executeCommands,
  openOltSession,
  provisionOnu,
  type ExecuteOptions,
  type ExecuteResult,
  type OltConnectionOptions,
  type SessionHooks,
} from "./olt";
