/**
 * API tingkat koneksi untuk OLT ZTE:
 * - executeCommands / provisionOnu: kirim perintah konfigurasi. DEFAULT DRY-RUN: tanpa
 *   `dryRun: false` eksplisit, tidak ada koneksi yang dibuka; hasilnya hanya daftar perintah
 *   (password disamarkan) untuk pratinjau.
 * - ZteOlt: scan & monitoring read-only (ONU baru, nomor ONU terpakai, status, redaman, detail).
 */
import { ZteCliError } from "../errors";
import {
  showAttenuationCommand,
  showOltRunningConfigCommand,
  showOnuDetailCommand,
  showOnuStateCommand,
  showUncfgCommand,
} from "../commands";
import { nextFreeOnuIndex } from "../onu-index";
import {
  parseAttenuation,
  parseOltRunningConfig,
  parseOnuDetailInfo,
  parseOnuStates,
  parseUncfgOnus,
  usedOnuIndexes,
  type ConfiguredOnu,
  type OnuAttenuation,
  type OnuDetailInfo,
  type OnuStateRow,
  type UncfgOnu,
} from "../parsers";
import { normalizePon } from "../pon";
import { redactSecrets } from "../redact";
import type { RenderedProvisioning } from "../template";
import { MAX_CLI_LINE_LENGTH, describeChar, findUnsafeCliChar } from "../validation";
import { ZteCliSession, type CliLogEntry, type ScriptFailure, type ScriptStep } from "./session";
import { connectSsh, connectTelnet, type CliTransport } from "./transport";

export interface OltConnectionOptions {
  /** IP/host manajemen OLT (olts.mgmtHost). */
  host: string;
  /** Default "telnet" (olts.cliProtocol). */
  protocol?: "telnet" | "ssh";
  /** Default 23 (telnet) / 22 (ssh). */
  port?: number;
  username: string;
  /** Sudah didekripsi dari olts.cliPasswordEnc; tidak pernah di-log. */
  password: string;
  enablePassword?: string;
  /** Default 10000 ms. */
  connectTimeoutMs?: number;
  /** Default 15000 ms. */
  loginTimeoutMs?: number;
  /** Batas waktu per perintah. Default 20000 ms. */
  commandTimeoutMs?: number;
  /** Akhiran baris. Default "\n". */
  newline?: string;
  /** Kirim "terminal length 0" setelah login (default true). "--More--" tetap ditangani. */
  disablePaging?: boolean;
  ssh?: { legacyAlgorithms?: boolean; hostFingerprint?: string };
}

export interface SessionHooks {
  /** Log sesi (sudah disamarkan). */
  onLog?: (entry: CliLogEntry) => void;
  /** Nilai rahasia tambahan yang disamarkan. */
  secrets?: readonly string[];
  /** Pembuat transport (untuk tes/adaptor khusus). Default: telnet/SSH sungguhan. */
  transportFactory?: (conn: OltConnectionOptions) => Promise<CliTransport>;
}

/** Buka koneksi transport sesuai protokol OLT. */
export function createTransport(conn: OltConnectionOptions): Promise<CliTransport> {
  if (conn.protocol === "ssh") {
    return connectSsh({
      host: conn.host,
      port: conn.port ?? 22,
      username: conn.username,
      password: conn.password,
      connectTimeoutMs: conn.connectTimeoutMs,
      legacyAlgorithms: conn.ssh?.legacyAlgorithms,
      hostFingerprint: conn.ssh?.hostFingerprint,
    });
  }
  return connectTelnet({ host: conn.host, port: conn.port ?? 23, connectTimeoutMs: conn.connectTimeoutMs });
}

/** Buka koneksi + login. Pemanggil wajib menutup sesi (session.close()). */
export async function openOltSession(conn: OltConnectionOptions, hooks: SessionHooks = {}): Promise<ZteCliSession> {
  const transport = await (hooks.transportFactory ?? createTransport)(conn);
  return ZteCliSession.open(transport, {
    username: conn.username,
    password: conn.password,
    enablePassword: conn.enablePassword,
    newline: conn.newline,
    disablePaging: conn.disablePaging,
    loginTimeoutMs: conn.loginTimeoutMs,
    commandTimeoutMs: conn.commandTimeoutMs,
    secrets: hooks.secrets,
    onLog: hooks.onLog,
  });
}

export interface ExecuteOptions extends SessionHooks {
  /** DEFAULT TRUE: tidak terhubung ke OLT, hanya mengembalikan daftar perintah (disamarkan). */
  dryRun?: boolean;
  /** Berhenti di perintah pertama yang gagal (default true). */
  stopOnError?: boolean;
  /** Batas waktu per perintah (menimpa conn.commandTimeoutMs). */
  commandTimeoutMs?: number;
}

export interface ExecuteResult {
  dryRun: boolean;
  ok: boolean;
  /** Perintah yang (akan) dikirim, rahasia disamarkan. */
  commands: string[];
  /** Hasil per perintah (kosong saat dry-run). */
  steps: ScriptStep[];
  /** Perintah pertama yang gagal (baris + pesan OLT), atau null. */
  failed: ScriptFailure | null;
}

/** Tolak daftar perintah yang tidak aman SEBELUM terhubung ke OLT. */
function assertSafeCommands(commands: readonly string[], secrets: readonly string[]): void {
  commands.forEach((cmd, i) => {
    const bad = findUnsafeCliChar(cmd);
    if (typeof cmd !== "string" || cmd.trim() === "" || bad !== null || cmd.length > MAX_CLI_LINE_LENGTH) {
      const why = bad !== null ? `mengandung ${describeChar(bad)}` : "kosong atau terlalu panjang";
      throw new ZteCliError("INVALID_COMMAND", `Perintah ke-${i + 1} ditolak: ${why}`, {
        command: redactSecrets(String(cmd), secrets),
      });
    }
  });
}

/**
 * Jalankan perintah konfigurasi di OLT. DEFAULT DRY-RUN (tidak membuka koneksi sama sekali;
 * `conn` boleh null, mis. untuk pratinjau sebelum kredensial OLT diisi).
 * Gagal konek/login dilempar sebagai ZteCliError; error perintah dilaporkan di `failed`.
 */
export async function executeCommands(
  conn: OltConnectionOptions | null,
  commands: readonly string[],
  options: ExecuteOptions = {},
): Promise<ExecuteResult> {
  const secrets = [conn?.password ?? "", conn?.enablePassword ?? "", ...(options.secrets ?? [])].filter((s) => s.length > 0);
  assertSafeCommands(commands, secrets);
  const masked = commands.map((c) => redactSecrets(c, secrets));
  if (options.dryRun ?? true) {
    return { dryRun: true, ok: true, commands: masked, steps: [], failed: null };
  }
  if (conn === null) throw new ZteCliError("CONNECT_FAILED", "Data koneksi OLT belum diisi");

  const session = await openOltSession(conn, { ...options, secrets });
  try {
    const result = await session.runScript(commands, {
      stopOnError: options.stopOnError ?? true,
      timeoutMs: options.commandTimeoutMs ?? conn.commandTimeoutMs,
    });
    return { dryRun: false, ok: result.ok, commands: masked, steps: result.steps, failed: result.failed };
  } finally {
    await session.close();
  }
}

/** Provisioning satu ONU dari hasil renderProvisioningTemplate. DEFAULT DRY-RUN. */
export function provisionOnu(
  conn: OltConnectionOptions | null,
  rendered: RenderedProvisioning,
  options: ExecuteOptions = {},
): Promise<ExecuteResult> {
  return executeCommands(conn, rendered.commands, {
    ...options,
    secrets: [...rendered.secrets, ...(options.secrets ?? [])],
  });
}

/** Scan & monitoring read-only satu OLT lewat satu sesi CLI. */
export class ZteOlt {
  private constructor(readonly session: ZteCliSession) {}

  static async connect(conn: OltConnectionOptions, hooks: SessionHooks = {}): Promise<ZteOlt> {
    return new ZteOlt(await openOltSession(conn, hooks));
  }

  static fromSession(session: ZteCliSession): ZteOlt {
    return new ZteOlt(session);
  }

  /** ONU terdeteksi tapi belum didaftarkan (tanpa `pon` = semua port). */
  async unconfiguredOnus(pon?: string): Promise<UncfgOnu[]> {
    return parseUncfgOnus(await this.session.exec(showUncfgCommand(pon)));
  }

  /** ONU terdaftar di satu port PON (dari running-config). */
  async configuredOnus(pon: string): Promise<ConfiguredOnu[]> {
    const cli = normalizePon(pon);
    const onus = parseOltRunningConfig(await this.session.exec(showOltRunningConfigCommand(cli)));
    return onus.filter((o) => o.pon === null || o.pon === cli).map((o) => ({ ...o, pon: cli }));
  }

  async usedOnuIndexes(pon: string): Promise<number[]> {
    return usedOnuIndexes(await this.configuredOnus(pon));
  }

  /** Nomor ONU kosong terkecil di port PON, atau null bila penuh. */
  async nextFreeOnuIndex(pon: string): Promise<number | null> {
    return nextFreeOnuIndex(await this.usedOnuIndexes(pon));
  }

  async onuStates(pon: string): Promise<OnuStateRow[]> {
    return parseOnuStates(await this.session.exec(showOnuStateCommand(pon)));
  }

  async onuAttenuation(pon: string, onuIndex: number): Promise<OnuAttenuation | null> {
    return parseAttenuation(await this.session.exec(showAttenuationCommand(pon, onuIndex)));
  }

  async onuDetail(pon: string, onuIndex: number): Promise<OnuDetailInfo> {
    return parseOnuDetailInfo(await this.session.exec(showOnuDetailCommand(pon, onuIndex)));
  }

  close(): Promise<void> {
    return this.session.close();
  }
}
