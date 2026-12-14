/**
 * Sesi CLI ZTE C320/C300 di atas transport telnet/SSH:
 * - login (Username:/Password:, opsional "enable" bila prompt ">"),
 * - deteksi prompt: ZXAN#, ZXAN(config)#, ZXAN(config-if)#, ZXAN(gpon-onu-mng)#,
 *   ZXAN(gpon-onu-mng 1/1/1:1)#, ...
 * - paging: kirim "terminal length 0" setelah login, dan tetap menjawab "--More--" dengan spasi,
 * - batas waktu per perintah, sinkronisasi echo (prompt sisa perintah lama tidak dianggap selesai),
 * - deteksi error ZTE (%Error, %Code, Invalid input) yang menghentikan skrip & melaporkan barisnya,
 * - semua log & hasil disamarkan (password login, password PPPoE, rahasia lain).
 */
import { DISABLE_PAGING_COMMAND } from "../commands";
import { ZteCliError, type ZteCliErrorCode } from "../errors";
import {
  cleanTerminalOutput,
  detectCliError,
  endsWithMorePrompt,
  removeTrailingMorePrompt,
  stripAnsi,
  type ErrorDetectOptions,
} from "../output";
import { redactSecrets } from "../redact";
import { MAX_CLI_LINE_LENGTH, describeChar, findUnsafeCliChar } from "../validation";
import type { CliTransport } from "./transport";

export type CliMode = "user" | "exec" | "config" | "config-if" | "gpon-onu-mng" | "other";

export interface CliLogEntry {
  at: Date;
  /** send = perintah ke OLT, recv = output dari OLT, info = kejadian sesi. Sudah disamarkan. */
  direction: "send" | "recv" | "info";
  text: string;
}

export interface ZteSessionOptions {
  username: string;
  password: string;
  /** Password "enable" bila login berakhir di prompt ">" (default: password login). */
  enablePassword?: string;
  /** Akhiran baris yang dikirim setelah perintah. Default "\n". */
  newline?: string;
  /** Default 15000 ms. */
  loginTimeoutMs?: number;
  /** Batas waktu per perintah. Default 20000 ms. */
  commandTimeoutMs?: number;
  /** Kirim "terminal length 0" setelah login (default true). "--More--" tetap ditangani. */
  disablePaging?: boolean;
  /** Batas halaman "--More--" per perintah (default 2000). */
  maxPages?: number;
  /** Tunggu echo perintah sebelum menerima prompt (default true). Matikan untuk perangkat tanpa echo. */
  syncOnEcho?: boolean;
  errorPatterns?: readonly RegExp[];
  benignPatterns?: readonly RegExp[];
  /** Nilai rahasia tambahan yang disamarkan di log & hasil (password login otomatis ikut). */
  secrets?: readonly string[];
  /** Penerima log sesi (sudah disamarkan). Error di listener diabaikan. */
  onLog?: (entry: CliLogEntry) => void;
}

export interface ExecOptions {
  timeoutMs?: number;
  /** Jangan lempar error walau output berisi pesan error OLT. */
  allowError?: boolean;
}

export interface ScriptStep {
  index: number;
  /** Perintah (disamarkan). */
  command: string;
  /** Output (disamarkan). */
  output: string;
  ok: boolean;
}

export interface ScriptFailure {
  /** Indeks perintah yang gagal (mulai 0). */
  index: number;
  /** Nomor baris perintah yang gagal (mulai 1), untuk ditampilkan ke pengguna. */
  lineNo: number;
  /** Perintah yang gagal (disamarkan). */
  command: string;
  code: ZteCliErrorCode;
  message: string;
  /** Baris error dari OLT, bila ada. */
  cliLine: string | null;
}

export interface ScriptResult {
  ok: boolean;
  total: number;
  /** Jumlah perintah yang sudah dikirim (termasuk yang gagal). */
  executed: number;
  steps: ScriptStep[];
  failed: ScriptFailure | null;
}

/**
 * Konteks mode di dalam kurung boleh berisi spasi dan karakter cetak lain: sebagian firmware
 * C320/C300 menampilkan port, mis. "ZXAN(gpon-onu-mng 1/1/1:1)#". Kurung bersarang, "#", ">"
 * dan baris baru tidak boleh.
 */
const PROMPT_CONTEXT = String.raw`\([^()#>\r\n]*\)`;
const GENERIC_PROMPT = new RegExp(String.raw`^([A-Za-z0-9][\w.-]*)(${PROMPT_CONTEXT})?([#>])$`);
const USER_PROMPT = /(user\s*name|login)\s*:$/i;
const PASSWORD_PROMPT = /pass\s*word\s*:$/i;
const CONFIRM_PROMPT = /[[(](yes\/no|y\/n)[\])]\s*[:?]?$/i;
/** Hanya ujung buffer yang diperiksa untuk prompt (cukup untuk baris prompt terpanjang). */
const TAIL = 2048;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lastLine = (screen: string) => screen.slice(screen.lastIndexOf("\n") + 1).trim();

function modeOf(prompt: string): CliMode {
  const m = GENERIC_PROMPT.exec(prompt);
  if (!m) return "other";
  const ctx = m[2]?.slice(1, -1);
  if (ctx === undefined) return m[3] === ">" ? "user" : "exec";
  // Kata pertama konteks menentukan mode ("gpon-onu-mng 1/1/1:1" -> "gpon-onu-mng").
  const head = ctx.trim().split(/\s+/)[0] ?? "";
  if (head === "config") return "config";
  if (head.startsWith("config-if")) return "config-if";
  if (head.endsWith("onu-mng")) return "gpon-onu-mng";
  return "other";
}

export class ZteCliSession {
  private raw = "";
  private readonly listeners = new Set<() => void>();
  /** undefined = terbuka; null = tertutup normal; Error = tertutup karena gangguan. */
  private closedReason: Error | null | undefined = undefined;
  private promptRe: RegExp | null = null;
  private _prompt: string | null = null;
  private _hostname: string | null = null;
  private readonly secrets = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly opt: {
    username: string;
    password: string;
    enablePassword: string | undefined;
    newline: string;
    loginTimeoutMs: number;
    commandTimeoutMs: number;
    disablePaging: boolean;
    maxPages: number;
    syncOnEcho: boolean;
    detect: ErrorDetectOptions;
    onLog: ((entry: CliLogEntry) => void) | undefined;
  };

  private constructor(
    private readonly transport: CliTransport,
    options: ZteSessionOptions,
  ) {
    const detect: ErrorDetectOptions = {};
    if (options.errorPatterns) detect.errorPatterns = options.errorPatterns;
    if (options.benignPatterns) detect.benignPatterns = options.benignPatterns;
    this.opt = {
      username: options.username,
      password: options.password,
      enablePassword: options.enablePassword,
      newline: options.newline ?? "\n",
      loginTimeoutMs: options.loginTimeoutMs ?? 15_000,
      commandTimeoutMs: options.commandTimeoutMs ?? 20_000,
      disablePaging: options.disablePaging ?? true,
      maxPages: options.maxPages ?? 2000,
      syncOnEcho: options.syncOnEcho ?? true,
      detect,
      onLog: options.onLog,
    };
    this.addSecrets([options.password, options.enablePassword ?? "", ...(options.secrets ?? [])]);

    transport.onData((text) => {
      this.raw += text;
      this.notify();
    });
    transport.onClose((error) => {
      this.closedReason = error ?? null;
      this.notify();
    });
  }

  /** Login ke OLT lewat transport yang sudah terhubung. Transport ditutup bila login gagal. */
  static async open(transport: CliTransport, options: ZteSessionOptions): Promise<ZteCliSession> {
    const session = new ZteCliSession(transport, options);
    try {
      await session.login();
      if (session.opt.disablePaging) await session.exec(DISABLE_PAGING_COMMAND, { allowError: true });
    } catch (err) {
      transport.close();
      throw err;
    }
    return session;
  }

  /** Hostname dari prompt, mis. "ZXAN". */
  get hostname(): string | null {
    return this._hostname;
  }

  /** Prompt terakhir, mis. "ZXAN(config-if)#". */
  get prompt(): string | null {
    return this._prompt;
  }

  get mode(): CliMode {
    return this._prompt === null ? "other" : modeOf(this._prompt);
  }

  get isClosed(): boolean {
    return this.closedReason !== undefined;
  }

  /** Tambah nilai rahasia yang harus disamarkan (mis. password PPPoE sebelum provisioning). */
  addSecrets(values: Iterable<string>): void {
    for (const v of values) if (typeof v === "string" && v.length > 0) this.secrets.add(v);
  }

  redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  /**
   * Kirim satu perintah dan tunggu prompt berikutnya. Mengembalikan output TANPA echo & prompt
   * (tidak disamarkan, untuk di-parse). Melempar ZteCliError bila OLT membalas error, batas waktu
   * habis, atau koneksi terputus. Panggilan bersamaan dijalankan berurutan.
   */
  exec(command: string, options: ExecOptions = {}): Promise<string> {
    return this.enqueue(() => this.execNow(command, options));
  }

  /**
   * Jalankan daftar perintah berurutan sebagai satu kesatuan (tidak diselingi exec lain).
   * Berhenti di perintah pertama yang gagal (default) dan melaporkan barisnya; bila gagal di mode
   * konfigurasi, kirim "end" (best effort) supaya sesi kembali ke mode exec.
   */
  runScript(commands: readonly string[], options: { timeoutMs?: number; stopOnError?: boolean } = {}): Promise<ScriptResult> {
    return this.enqueue(() => this.runScriptNow(commands, options));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runScriptNow(commands: readonly string[], options: { timeoutMs?: number; stopOnError?: boolean }): Promise<ScriptResult> {
    const stopOnError = options.stopOnError ?? true;
    const steps: ScriptStep[] = [];
    let failed: ScriptFailure | null = null;

    for (let i = 0; i < commands.length; i++) {
      const command = commands[i]!;
      try {
        const output = await this.execNow(command, { timeoutMs: options.timeoutMs });
        steps.push({ index: i, command: this.redact(command), output: this.redact(output), ok: true });
      } catch (err) {
        const e = err instanceof ZteCliError ? err : new ZteCliError("COMMAND_FAILED", (err as Error).message, { cause: err });
        steps.push({ index: i, command: this.redact(command), output: e.output ?? "", ok: false });
        failed ??= {
          index: i,
          lineNo: i + 1,
          command: this.redact(command),
          code: e.code,
          message: this.redact(e.message),
          cliLine: e.cliLine ?? null,
        };
        const recoverable = e.code === "COMMAND_FAILED";
        if (stopOnError || !recoverable) {
          if (recoverable && this.mode !== "exec" && this.mode !== "user") {
            await this.execNow("end", { allowError: true, timeoutMs: 5000 }).catch(() => undefined);
          }
          break;
        }
      }
    }
    return { ok: failed === null, total: commands.length, executed: steps.length, steps, failed };
  }

  /** Keluar dari OLT ("end" + "exit") lalu tutup koneksi. Aman dipanggil berulang. */
  async close(): Promise<void> {
    if (this.closedReason === undefined) {
      try {
        if (this.mode !== "exec" && this.mode !== "user") this.transport.write(`end${this.opt.newline}`);
        this.transport.write(`exit${this.opt.newline}`);
      } catch {
        // koneksi mungkin sudah putus
      }
    }
    this.transport.close();
    this.closedReason ??= null;
    this.notify();
  }

  // -------------------------------------------------------------------------------------------

  private async execNow(command: string, options: ExecOptions): Promise<string> {
    const shown = this.redact(command);
    if (this.closedReason !== undefined) {
      throw new ZteCliError("CONNECTION_CLOSED", "Koneksi ke OLT sudah tertutup", { command: shown });
    }
    const bad = findUnsafeCliChar(command);
    if (command.trim() === "" || bad !== null || command.length > MAX_CLI_LINE_LENGTH) {
      const why = bad !== null ? `mengandung ${describeChar(bad)}` : command.trim() === "" ? "kosong" : "terlalu panjang";
      throw new ZteCliError("INVALID_COMMAND", `Perintah ditolak sebelum dikirim: ${why}`, { command: shown });
    }

    const timeoutMs = options.timeoutMs ?? this.opt.commandTimeoutMs;
    this.raw = "";
    this.log("send", command);
    this.transport.write(command + this.opt.newline);

    const screen = await this.readUntilPrompt(command, timeoutMs);
    const output = this.extractOutput(screen, command);
    this.log("recv", output);

    if (!options.allowError) {
      const err = detectCliError(output, this.opt.detect);
      if (err) {
        const line = this.redact(err.line);
        throw new ZteCliError("COMMAND_FAILED", `OLT menolak perintah "${shown}": ${line}`, {
          command: shown,
          cliLine: line,
          output: this.redact(output),
        });
      }
    }
    return output;
  }

  private async login(): Promise<void> {
    const deadline = Date.now() + this.opt.loginTimeoutMs;
    let sentUser = 0;
    let sentPass = 0;
    let enableSent = false;
    let enablePassSent = false;

    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ZteCliError("TIMEOUT", "Login ke OLT melewati batas waktu");
      let event: { kind: "user" | "password" | "prompt"; last: string };
      try {
        event = await this.waitFor(
          () => {
            const last = lastLine(cleanTerminalOutput(this.raw.slice(-TAIL)));
            if (USER_PROMPT.test(last)) return { kind: "user" as const, last };
            if (PASSWORD_PROMPT.test(last)) return { kind: "password" as const, last };
            if (GENERIC_PROMPT.test(last)) return { kind: "prompt" as const, last };
            return undefined;
          },
          remaining,
          () => new ZteCliError("TIMEOUT", "OLT tidak menampilkan prompt login/CLI dalam batas waktu"),
        );
      } catch (err) {
        if (err instanceof ZteCliError && err.code === "CONNECTION_CLOSED" && sentPass > 0) {
          throw new ZteCliError("LOGIN_FAILED", "OLT memutus koneksi setelah password dikirim (username/password kemungkinan salah)");
        }
        throw err;
      }

      if (event.kind === "user") {
        if (sentPass > 0 || sentUser >= 2) throw new ZteCliError("LOGIN_FAILED", "Login ke OLT ditolak: username/password salah");
        this.raw = "";
        this.log("info", `Login sebagai ${this.opt.username}`);
        this.transport.write(this.opt.username + this.opt.newline);
        sentUser++;
        continue;
      }

      if (event.kind === "password") {
        this.raw = "";
        if (enableSent) {
          if (enablePassSent) throw new ZteCliError("LOGIN_FAILED", "Password enable ditolak OLT");
          enablePassSent = true;
          this.log("info", "Mengirim password enable");
          this.transport.write((this.opt.enablePassword ?? this.opt.password) + this.opt.newline);
          continue;
        }
        if (sentPass >= Math.max(sentUser, 1)) throw new ZteCliError("LOGIN_FAILED", "Login ke OLT ditolak: username/password salah");
        this.log("info", "Mengirim password");
        this.transport.write(this.opt.password + this.opt.newline);
        sentPass++;
        continue;
      }

      const m = GENERIC_PROMPT.exec(event.last)!;
      if (m[3] === ">") {
        if (enableSent) throw new ZteCliError("LOGIN_FAILED", "Gagal masuk mode privileged (enable) di OLT");
        enableSent = true;
        this.raw = "";
        this.log("info", "Masuk mode privileged (enable)");
        this.transport.write(`enable${this.opt.newline}`);
        continue;
      }

      this._hostname = m[1]!;
      this.promptRe = new RegExp(`^${escapeRegExp(m[1]!)}(${PROMPT_CONTEXT})?[#>]$`);
      this._prompt = event.last;
      this.log("info", `Login berhasil (${event.last})`);
      return;
    }
  }

  /** Baca sampai prompt CLI muncul lagi; menjawab "--More--" dan permintaan konfirmasi. */
  private readUntilPrompt(command: string, timeoutMs: number): Promise<string> {
    let pages = 0;
    const probe = command.trim().slice(0, 20);
    let echoSeen = !this.opt.syncOnEcho;
    const shown = this.redact(command);

    return this.waitFor(
      () => {
        if (endsWithMorePrompt(this.raw.slice(-TAIL))) {
          if (++pages > this.opt.maxPages) {
            throw new ZteCliError("PAGING_LIMIT", `Output perintah "${shown}" melebihi ${this.opt.maxPages} halaman`, { command: shown });
          }
          this.raw = removeTrailingMorePrompt(this.raw);
          this.transport.write(" ");
          return undefined;
        }
        if (!echoSeen) {
          // Echo dicek di layar hasil emulasi DAN aliran mentah: perangkat yang menggulung baris
          // panjang (redraw dengan CR/backspace) bisa menimpa awal echo di layar emulasi.
          const head = this.raw.slice(0, 4096);
          echoSeen = cleanTerminalOutput(head).includes(probe) || stripAnsi(head).includes(probe);
          if (!echoSeen) return undefined;
        }
        const last = lastLine(cleanTerminalOutput(this.raw.slice(-TAIL)));
        if (CONFIRM_PROMPT.test(last)) {
          const answer = /yes\/no/i.test(last) ? "no" : "n";
          this.transport.write(answer + this.opt.newline);
          throw new ZteCliError("COMMAND_FAILED", `OLT meminta konfirmasi untuk "${shown}"; dibatalkan otomatis`, {
            command: shown,
            cliLine: last,
          });
        }
        if (this.promptRe?.test(last)) {
          this._prompt = last;
          return cleanTerminalOutput(this.raw);
        }
        return undefined;
      },
      timeoutMs,
      () =>
        new ZteCliError("TIMEOUT", `OLT tidak membalas perintah "${shown}" dalam ${timeoutMs} ms`, {
          command: shown,
          output: this.redact(cleanTerminalOutput(this.raw)),
        }),
    );
  }

  /** Buang echo perintah (dan apa pun sebelumnya) serta baris prompt di akhir. */
  private extractOutput(screen: string, command: string): string {
    const lines = screen.split("\n");
    lines.pop();
    const probe = command.trim().slice(0, 20);
    let echoAt = lines.findIndex((l) => l.includes(probe));
    // Echo sudah terlihat di aliran mentah tapi tergulung di layar: baris pertama tetap baris echo.
    if (echoAt === -1 && this.opt.syncOnEcho) echoAt = 0;
    return lines.slice(echoAt + 1).join("\n");
  }

  private waitFor<T>(check: () => T | undefined, timeoutMs: number, onTimeout: () => Error): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const finish = (settle: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.listeners.delete(tick);
        settle();
      };
      const tick = () => {
        if (done) return;
        let result: T | undefined;
        try {
          result = check();
        } catch (err) {
          finish(() => reject(err));
          return;
        }
        if (result !== undefined) {
          const value = result;
          finish(() => resolve(value));
        } else if (this.closedReason !== undefined) {
          const cause = this.closedReason ?? undefined;
          finish(() => reject(new ZteCliError("CONNECTION_CLOSED", "Koneksi ke OLT terputus", { cause })));
        }
      };
      const timer = setTimeout(() => finish(() => reject(onTimeout())), timeoutMs);
      this.listeners.add(tick);
      tick();
    });
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private log(direction: CliLogEntry["direction"], text: string): void {
    if (!this.opt.onLog) return;
    try {
      this.opt.onLog({ at: new Date(), direction, text: this.redact(text) });
    } catch {
      // logger tidak boleh mengganggu sesi
    }
  }
}
