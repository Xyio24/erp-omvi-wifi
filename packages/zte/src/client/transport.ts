/**
 * Transport CLI ke OLT: telnet (implementasi minimal + negosiasi IAC) dan SSH (library ssh2).
 * Transport hanya memindahkan teks; logika prompt/paging/error ada di session.ts.
 *
 * PERINGATAN: modul ini membuka koneksi jaringan sungguhan. Tes hanya boleh memakai simulator
 * di 127.0.0.1 (lihat "@omvi/zte/testing").
 */
import { createHash } from "node:crypto";
import { connect as netConnect, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import ssh2 from "ssh2";
import type { Algorithms, ClientChannel, Client as SshClient } from "ssh2";
import { ZteCliError } from "../errors";
import { TelnetNegotiator, encodeTelnetText } from "./telnet-protocol";

export type TransportKind = "telnet" | "ssh" | "custom";

export interface CliTransport {
  readonly kind: TransportKind;
  /** Kirim teks mentah (tanpa newline otomatis). */
  write(text: string): void;
  /** Penerima teks dari OLT. Data yang datang sebelum listener dipasang disimpan dulu. */
  onData(listener: (text: string) => void): void;
  /** Dipanggil sekali saat koneksi tertutup (error bila tertutup karena gangguan). */
  onClose(listener: (error?: Error) => void): void;
  close(): void;
}

/** Dasar transport: antrean data sebelum ada listener + penutupan idempoten. */
export abstract class BaseTransport implements CliTransport {
  private readonly dataListeners: Array<(text: string) => void> = [];
  private readonly closeListeners: Array<(error?: Error) => void> = [];
  private pending: string[] = [];
  private closed: { error?: Error } | null = null;

  constructor(readonly kind: TransportKind) {}

  abstract write(text: string): void;
  abstract close(): void;

  onData(listener: (text: string) => void): void {
    this.dataListeners.push(listener);
    const queued = this.pending;
    this.pending = [];
    for (const text of queued) listener(text);
  }

  onClose(listener: (error?: Error) => void): void {
    this.closeListeners.push(listener);
    if (this.closed) listener(this.closed.error);
  }

  protected emitData(text: string): void {
    if (text === "") return;
    if (this.dataListeners.length === 0) this.pending.push(text);
    else for (const l of this.dataListeners) l(text);
  }

  protected emitClose(error?: Error): void {
    if (this.closed) return;
    this.closed = error ? { error } : {};
    for (const l of this.closeListeners) l(error);
  }

  get isClosed(): boolean {
    return this.closed !== null;
  }
}

// ---------------------------------------------------------------------------------------------
// Telnet
// ---------------------------------------------------------------------------------------------

export interface TelnetConnectOptions {
  host: string;
  /** Default 23. */
  port?: number;
  /** Default 10000 ms. */
  connectTimeoutMs?: number;
}

class TelnetTransport extends BaseTransport {
  private lastError: Error | undefined;

  constructor(private readonly socket: Socket) {
    super("telnet");
    const negotiator = new TelnetNegotiator();
    const decoder = new StringDecoder("utf8");
    socket.on("data", (chunk: Buffer) => {
      const { data, replies } = negotiator.feed(chunk);
      if (replies.length > 0 && !socket.destroyed) socket.write(replies);
      if (data.length > 0) this.emitData(decoder.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength)));
    });
    socket.on("error", (err) => {
      this.lastError = err;
    });
    socket.on("close", () => this.emitClose(this.lastError));
  }

  write(text: string): void {
    if (!this.socket.destroyed) this.socket.write(encodeTelnetText(text));
  }

  close(): void {
    if (this.socket.destroyed) return;
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
  }
}

export function connectTelnet(opts: TelnetConnectOptions): Promise<CliTransport> {
  const port = opts.port ?? 23;
  const timeoutMs = opts.connectTimeoutMs ?? 10_000;
  const where = `${opts.host}:${port}`;
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: opts.host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new ZteCliError("CONNECT_FAILED", `Tidak bisa terhubung ke OLT ${where} (batas waktu ${timeoutMs} ms)`));
    }, timeoutMs);
    const onError = (err: Error) => {
      clearTimeout(timer);
      reject(new ZteCliError("CONNECT_FAILED", `Tidak bisa terhubung ke OLT ${where}: ${err.message}`, { cause: err }));
    };
    socket.once("error", onError);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.setNoDelay(true);
      resolve(new TelnetTransport(socket));
    });
  });
}

// ---------------------------------------------------------------------------------------------
// SSH
// ---------------------------------------------------------------------------------------------

export interface SshConnectOptions {
  host: string;
  /** Default 22. */
  port?: number;
  username: string;
  password: string;
  /** Default 10000 ms (handshake + autentikasi + buka shell). */
  connectTimeoutMs?: number;
  /**
   * Tambahkan algoritma lama (kex SHA-1, AES-CBC, ssh-dss, hmac-md5) untuk firmware ZTE lama
   * yang tidak mendukung algoritma modern. Default false.
   */
  legacyAlgorithms?: boolean;
  /**
   * Sidik jari host key yang diharapkan ("SHA256:<base64>"). Bila diisi, host key lain ditolak
   * (cegah MITM). Bila kosong, host key apa pun diterima dan sidik jarinya dilaporkan.
   */
  hostFingerprint?: string;
  /** Lebar terminal PTY (default 200, supaya perintah panjang tidak terpotong). */
  cols?: number;
}

export interface SshTransport extends CliTransport {
  /** Sidik jari host key server ("SHA256:<base64>") untuk disimpan (trust on first use). */
  readonly hostFingerprint: string | null;
}

const LEGACY_ALGORITHMS: Algorithms = {
  kex: { append: ["diffie-hellman-group14-sha1", "diffie-hellman-group-exchange-sha1", "diffie-hellman-group1-sha1"], prepend: [], remove: [] },
  cipher: { append: ["aes128-cbc", "aes192-cbc", "aes256-cbc"], prepend: [], remove: [] },
  serverHostKey: { append: ["ssh-dss"], prepend: [], remove: [] },
  hmac: { append: ["hmac-md5"], prepend: [], remove: [] },
};

/** Sidik jari gaya OpenSSH: "SHA256:" + base64 tanpa padding dari hash host key. */
export function sshFingerprint(hostKey: Uint8Array): string {
  return `SHA256:${createHash("sha256").update(hostKey).digest("base64").replace(/=+$/, "")}`;
}

class Ssh2Transport extends BaseTransport implements SshTransport {
  private lastError: Error | undefined;

  constructor(
    private readonly client: SshClient,
    private readonly stream: ClientChannel,
    readonly hostFingerprint: string | null,
  ) {
    super("ssh");
    const decoder = new StringDecoder("utf8");
    const onChunk = (chunk: Buffer) => this.emitData(decoder.write(chunk));
    stream.on("data", onChunk);
    stream.stderr.on("data", onChunk);
    stream.on("close", () => {
      client.end();
      this.emitClose(this.lastError);
    });
    client.on("error", (err) => {
      this.lastError = err;
    });
    client.on("close", () => this.emitClose(this.lastError));
  }

  write(text: string): void {
    if (!this.isClosed) this.stream.write(text);
  }

  close(): void {
    if (this.isClosed) return;
    this.stream.end();
    this.client.end();
  }
}

export function connectSsh(opts: SshConnectOptions): Promise<SshTransport> {
  const port = opts.port ?? 22;
  const timeoutMs = opts.connectTimeoutMs ?? 10_000;
  const where = `${opts.host}:${port}`;
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    let fingerprint: string | null = null;
    let settled = false;
    const fail = (err: ZteCliError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.end();
      reject(err);
    };
    const timer = setTimeout(
      () => fail(new ZteCliError("CONNECT_FAILED", `Tidak bisa membuka sesi SSH ke OLT ${where} (batas waktu ${timeoutMs} ms)`)),
      timeoutMs,
    );

    client.on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => opts.password));
    });
    client.on("error", (err) => {
      const level = (err as Error & { level?: string }).level;
      if (level === "client-authentication") {
        fail(new ZteCliError("LOGIN_FAILED", `Login SSH ke OLT ${where} ditolak (username/password salah)`, { cause: err }));
      } else if (fingerprint !== null && opts.hostFingerprint && fingerprint !== opts.hostFingerprint) {
        fail(new ZteCliError("CONNECT_FAILED", `Host key OLT ${where} tidak cocok dengan sidik jari tersimpan`, { cause: err }));
      } else {
        fail(new ZteCliError("CONNECT_FAILED", `Tidak bisa terhubung SSH ke OLT ${where}: ${err.message}`, { cause: err }));
      }
    });
    client.on("ready", () => {
      client.shell({ term: "vt100", cols: opts.cols ?? 200, rows: 24 }, (err, stream) => {
        if (err) {
          fail(new ZteCliError("CONNECT_FAILED", `OLT ${where} menolak membuka shell SSH: ${err.message}`, { cause: err }));
          return;
        }
        if (settled) {
          stream.end();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(new Ssh2Transport(client, stream, fingerprint));
      });
    });

    try {
      client.connect({
        host: opts.host,
        port,
        username: opts.username,
        password: opts.password,
        tryKeyboard: true,
        readyTimeout: timeoutMs,
        hostVerifier: (key: Buffer) => {
          fingerprint = sshFingerprint(key);
          return !opts.hostFingerprint || opts.hostFingerprint === fingerprint;
        },
        ...(opts.legacyAlgorithms ? { algorithms: LEGACY_ALGORITHMS } : {}),
      });
    } catch (err) {
      fail(new ZteCliError("CONNECT_FAILED", `Konfigurasi SSH tidak valid: ${(err as Error).message}`, { cause: err }));
    }
  });
}
