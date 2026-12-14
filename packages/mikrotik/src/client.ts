/**
 * Klien RouterOS API di atas node:net / node:tls.
 *
 * - TLS (api-ssl, port 8729) adalah bawaan. Sertifikat diverifikasi normal (CA + nama host), ATAU
 *   untuk sertifikat self-signed: dipin dengan sidik jari SHA-256. Tidak ada opsi mematikan
 *   verifikasi tanpa pin. Login baru dikirim SETELAH sertifikat lolos pemeriksaan.
 * - Login metode RouterOS >= 6.43: /login =name= =password=. Router lama (challenge MD5) ditolak.
 * - Setiap perintah diberi .tag sehingga banyak perintah bisa berjalan bersamaan di satu koneksi;
 *   balasan dicocokkan lewat tag, bukan urutan.
 * - Batas waktu koneksi (sampai login selesai) dan per perintah. Perintah yang kehabisan waktu
 *   dibatalkan di router dengan /cancel, koneksinya tetap bisa dipakai.
 */
import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import {
  assertValue,
  buildCommandWords,
  type ExecuteOptions,
  type RouterOsCommand,
  type RouterOsExecutor,
  type RouterOsRecord,
  type RouterOsResult,
} from "./command";
import {
  describeError,
  RouterOsArgumentError,
  RouterOsAuthError,
  RouterOsConnectionError,
  RouterOsDisconnectedError,
  RouterOsError,
  RouterOsFatalError,
  RouterOsProtocolError,
  RouterOsTimeoutError,
  RouterOsTlsError,
  RouterOsTrapError,
} from "./errors";
import { encodeSentence, parseReply, SentenceDecoder, type RouterOsReply, type WordEncoding } from "./protocol";

export const DEFAULT_API_PORT = 8728;
export const DEFAULT_API_SSL_PORT = 8729;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const CLOSE_GRACE_MS = 1_000;

export interface RouterOsTlsOptions {
  /**
   * Sidik jari SHA-256 sertifikat router (64 digit hex, boleh dipisah ":"), seperti tampil di
   * `/certificate print detail` (fingerprint). Wajib untuk sertifikat self-signed.
   */
  fingerprint256?: string;
  /** Sertifikat CA (PEM) untuk verifikasi normal bila sertifikat router ditandatangani CA sendiri. */
  ca?: string | Buffer | Array<string | Buffer>;
  /** Nama host di sertifikat (SNI + verifikasi) bila berbeda dari `host`. */
  servername?: string;
}

export interface RouterOsConnectOptions {
  host: string;
  /** Default 8729 (TLS) atau 8728 (tanpa TLS). */
  port?: number;
  /** Default true (api-ssl). false = API tanpa enkripsi; hanya untuk jaringan manajemen tertutup. */
  tls?: boolean | RouterOsTlsOptions;
  username: string;
  password: string;
  /** Batas waktu sampai login selesai (ms). Default 10 detik. */
  connectTimeoutMs?: number;
  /** Batas waktu tiap perintah (ms). Default 15 detik. 0 = tanpa batas. */
  commandTimeoutMs?: number;
  /** Encoding teks di dalam word. Default "utf8". */
  encoding?: WordEncoding;
  /** Batas ukuran satu word dari router (byte). */
  maxWordBytes?: number;
}

type State = "connecting" | "open" | "closing" | "closed";

interface Pending {
  command: string;
  timeoutMs: number;
  records: RouterOsRecord[];
  trap: { message: string; category: number | undefined } | undefined;
  timer: NodeJS.Timeout | undefined;
  resolve: (result: RouterOsResult) => void;
  reject: (error: RouterOsError) => void;
}

/** Normalisasi sidik jari: hapus ":"/spasi, huruf besar, wajib 64 digit hex. */
export function normalizeFingerprint(value: string): string {
  const hex = String(value).replace(/[:\s]/g, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) {
    throw new RouterOsArgumentError("Sidik jari SHA-256 sertifikat harus 64 digit heksadesimal");
  }
  return hex;
}

function checkTimeout(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0) throw new RouterOsArgumentError(`${name} harus bilangan bulat >= 0`);
  return value;
}

export class RouterOsClient implements RouterOsExecutor {
  readonly mode = "live" as const;
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  /** Selesai saat koneksi berakhir: undefined bila ditutup lewat close(), selain itu error penyebabnya. */
  readonly closed: Promise<RouterOsError | undefined>;

  readonly #username: string;
  #password: string;
  readonly #tls: RouterOsTlsOptions | undefined;
  readonly #pin: string | undefined;
  readonly #encoding: WordEncoding;
  readonly #connectTimeoutMs: number;
  readonly #commandTimeoutMs: number;
  readonly #decoder: SentenceDecoder;
  readonly #pending = new Map<string, Pending>();
  /** Tag perintah yang sudah ditinggalkan (timeout/cancel): balasan susulannya dibuang. */
  readonly #abandoned = new Set<string>();
  #socket: Socket | undefined;
  #state: State = "connecting";
  #closeError: RouterOsError | undefined;
  #closing: Promise<void> | undefined;
  #nextTag = 1;
  #resolveClosed: (reason: RouterOsError | undefined) => void = () => {};

  /** Buka koneksi dan login. Gagal -> RouterOsError bertipe (koneksi, TLS, auth, timeout). */
  static async connect(options: RouterOsConnectOptions): Promise<RouterOsClient> {
    const client = new RouterOsClient(options);
    await client.#open();
    return client;
  }

  private constructor(options: RouterOsConnectOptions) {
    if (typeof options.host !== "string" || options.host.trim() === "" || /[\s\u0000-\u001f]/.test(options.host)) {
      throw new RouterOsArgumentError("Host router wajib diisi");
    }
    if (typeof options.username !== "string" || options.username === "") {
      throw new RouterOsArgumentError("Username API router wajib diisi");
    }
    assertValue("name", options.username);
    assertValue("password", options.password);

    this.#tls = options.tls === false ? undefined : options.tls === true || options.tls === undefined ? {} : options.tls;
    this.secure = this.#tls !== undefined;
    this.#pin = this.#tls?.fingerprint256 !== undefined ? normalizeFingerprint(this.#tls.fingerprint256) : undefined;

    const port = options.port ?? (this.secure ? DEFAULT_API_SSL_PORT : DEFAULT_API_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RouterOsArgumentError("Port router tidak valid");

    this.host = options.host.trim();
    this.port = port;
    this.#username = options.username;
    this.#password = options.password;
    this.#encoding = options.encoding ?? "utf8";
    this.#connectTimeoutMs = checkTimeout("connectTimeoutMs", options.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
    this.#commandTimeoutMs = checkTimeout("commandTimeoutMs", options.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
    this.#decoder = new SentenceDecoder({ encoding: this.#encoding, maxWordBytes: options.maxWordBytes });
    this.closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
  }

  /** true selama koneksi terbuka dan sudah login. */
  get connected(): boolean {
    return this.#state === "open";
  }

  /** Jalankan satu perintah dan kumpulkan semua balasannya sampai !done. */
  async execute(command: RouterOsCommand, options: ExecuteOptions = {}): Promise<RouterOsResult> {
    const words = buildCommandWords(command);
    const timeoutMs = checkTimeout("timeoutMs", options.timeoutMs, this.#commandTimeoutMs);
    return this.#request(words, command.command, timeoutMs, false);
  }

  /**
   * Tutup koneksi dengan rapi: kirim /quit, tunggu router menutup soket (maks. 1 detik).
   * Perintah yang masih menunggu ditolak dengan RouterOsDisconnectedError. Aman dipanggil berulang.
   */
  close(): Promise<void> {
    this.#closing ??= this.#shutdown();
    return this.#closing;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  // ---------------------------------------------------------------------------
  // Koneksi & login
  // ---------------------------------------------------------------------------

  async #open(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      if (this.#connectTimeoutMs === 0) return;
      timer = setTimeout(() => {
        const ms = this.#connectTimeoutMs;
        reject(new RouterOsTimeoutError("connect", `Waktu habis menghubungkan ke router ${this.#where} (${ms} ms)`, ms));
      }, this.#connectTimeoutMs);
    });
    try {
      await Promise.race([this.#connectAndLogin(), timeout]);
      if (this.#state !== "connecting") throw this.#closeError ?? new RouterOsDisconnectedError("Koneksi ke router terputus");
      this.#state = "open";
    } catch (error) {
      const err =
        error instanceof RouterOsError
          ? error
          : new RouterOsConnectionError(`Gagal terhubung ke router ${this.#where}: ${describeError(error)}`, { cause: error });
      this.#terminate(err);
      throw err;
    } finally {
      clearTimeout(timer);
      // Password hanya dibutuhkan untuk login; jangan disimpan lebih lama dari perlu.
      this.#password = "";
    }
  }

  get #where(): string {
    return `${this.host}:${this.port}`;
  }

  async #connectAndLogin(): Promise<void> {
    await this.#openSocket();
    await this.#login();
  }

  #openSocket(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tls = this.#tls;
      const pin = this.#pin;
      let tcpConnected = false;
      const socket: Socket = tls
        ? tlsConnect({
            host: this.host,
            port: this.port,
            // SNI tidak boleh berupa alamat IP (RFC 6066); verifikasi tetap memakai host.
            servername: tls.servername ?? (isIP(this.host) ? undefined : this.host),
            ca: tls.ca,
            // Dengan pin, rantai CA tidak dicek (sertifikat self-signed) TETAPI sidik jari wajib cocok
            // sebelum apa pun dikirim. Tanpa pin, verifikasi standar wajib lolos.
            rejectUnauthorized: pin === undefined,
            minVersion: "TLSv1.2",
          })
        : netConnect({ host: this.host, port: this.port });
      this.#socket = socket;

      const readyEvent = tls ? "secureConnect" : "connect";
      const cleanup = () => {
        socket.off("connect", onTcp);
        socket.off(readyEvent, onReady);
        socket.off("error", onError);
        socket.off("close", onClose);
      };
      /** Soket dibuang: error susulan tidak boleh menjadi "unhandled error" yang mematikan proses. */
      const discard = () => {
        socket.on("error", () => {});
        socket.destroy();
      };
      const onTcp = () => {
        tcpConnected = true;
      };
      const onError = (error: Error) => {
        cleanup();
        discard();
        if (tls && tcpConnected) {
          reject(
            new RouterOsTlsError(
              `Handshake TLS dengan router ${this.#where} gagal: ${error.message}. ` +
                "Untuk sertifikat self-signed, isi sidik jari SHA-256 sertifikat router.",
              { cause: error },
            ),
          );
        } else {
          reject(new RouterOsConnectionError(`Tidak bisa terhubung ke router ${this.#where}: ${error.message}`, { cause: error }));
        }
      };
      const onClose = () => {
        cleanup();
        reject(this.#closeError ?? new RouterOsDisconnectedError(`Koneksi ke router ${this.#where} ditutup sebelum siap`));
      };
      const onReady = () => {
        cleanup();
        if (this.#state !== "connecting") {
          discard();
          reject(this.#closeError ?? new RouterOsDisconnectedError("Koneksi ke router sudah ditutup"));
          return;
        }
        if (tls && pin !== undefined) {
          const actual = (socket as TLSSocket).getPeerCertificate().fingerprint256;
          const normalized = typeof actual === "string" ? actual.replace(/:/g, "").toUpperCase() : "";
          if (normalized !== pin) {
            discard();
            reject(
              new RouterOsTlsError(
                `Sidik jari sertifikat TLS router ${this.#where} tidak cocok (diterima: ${actual || "tanpa sertifikat"})`,
              ),
            );
            return;
          }
        }
        this.#attach(socket);
        resolve();
      };
      socket.once("connect", onTcp);
      socket.once(readyEvent, onReady);
      socket.on("error", onError);
      socket.on("close", onClose);
    });
  }

  #attach(socket: Socket): void {
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    socket.on("data", (chunk: Buffer) => this.#onData(chunk));
    socket.on("error", (error: Error) => {
      this.#terminate(new RouterOsDisconnectedError(`Koneksi ke router terputus: ${error.message}`, { cause: error }));
    });
    socket.on("close", () => {
      this.#terminate(this.#state === "closing" ? undefined : new RouterOsDisconnectedError("Koneksi ke router terputus"));
    });
  }

  async #login(): Promise<void> {
    const words = ["/login", `=name=${this.#username}`, `=password=${this.#password}`];
    let result: RouterOsResult;
    try {
      // Tanpa batas waktu sendiri: login dibatasi connectTimeoutMs.
      result = await this.#request(words, "/login", 0, true);
    } catch (error) {
      if (error instanceof RouterOsTrapError) {
        throw new RouterOsAuthError(`Login ke router ditolak: ${error.trapMessage}`, "invalid_credentials", { cause: error });
      }
      throw error;
    }
    if (result.done.ret !== undefined) {
      // RouterOS < 6.43 membalas dengan challenge MD5 (=ret=). Metode itu sengaja tidak didukung.
      throw new RouterOsAuthError(
        "Router hanya mendukung metode login lama (RouterOS sebelum 6.43). Perbarui RouterOS router ini.",
        "legacy_login",
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Pengiriman perintah & pencocokan balasan lewat .tag
  // ---------------------------------------------------------------------------

  #allocateTag(): string {
    return String(this.#nextTag++);
  }

  #request(words: string[], label: string, timeoutMs: number, duringLogin: boolean): Promise<RouterOsResult> {
    const ready = this.#state === "open" || (duringLogin && this.#state === "connecting");
    const socket = this.#socket;
    if (!ready || !socket) {
      const reason =
        this.#closeError ??
        new RouterOsDisconnectedError(
          this.#state === "closing" ? "Koneksi ke router sedang ditutup" : "Koneksi ke router belum siap",
        );
      return Promise.reject(reason);
    }
    const tag = this.#allocateTag();
    let bytes: Buffer;
    try {
      bytes = encodeSentence([...words, `.tag=${tag}`], this.#encoding);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<RouterOsResult>((resolve, reject) => {
      const pending: Pending = { command: label, timeoutMs, records: [], trap: undefined, timer: undefined, resolve, reject };
      if (timeoutMs > 0) pending.timer = setTimeout(() => this.#onTimeout(tag), timeoutMs);
      this.#pending.set(tag, pending);
      socket.write(bytes);
    });
  }

  #onTimeout(tag: string): void {
    const pending = this.#pending.get(tag);
    if (!pending) return;
    this.#pending.delete(tag);
    this.#abandoned.add(tag);
    pending.reject(
      new RouterOsTimeoutError(
        "command",
        `Router tidak membalas perintah ${pending.command} dalam ${pending.timeoutMs} ms`,
        pending.timeoutMs,
      ),
    );
    // Minta router menghentikan perintah itu. Balasan perintah lama & /cancel dibuang.
    const socket = this.#socket;
    if (this.#state === "open" && socket) {
      const cancelTag = this.#allocateTag();
      this.#abandoned.add(cancelTag);
      socket.write(encodeSentence(["/cancel", `=tag=${tag}`, `.tag=${cancelTag}`], this.#encoding));
    }
  }

  #onData(chunk: Buffer): void {
    let sentences: string[][];
    try {
      sentences = this.#decoder.push(chunk);
    } catch (error) {
      this.#terminate(
        error instanceof RouterOsError
          ? error
          : new RouterOsProtocolError("Data dari router tidak bisa dibaca", { cause: error }),
      );
      return;
    }
    for (const words of sentences) {
      if (this.#state === "closed") return;
      this.#dispatch(parseReply(words));
    }
  }

  #dispatch(reply: RouterOsReply): void {
    if (reply.type === "!fatal") {
      // Saat close(), !fatal adalah balasan normal untuk /quit.
      if (this.#state === "closing") return;
      this.#terminate(new RouterOsFatalError(reply.attributes.message ?? reply.extra.join(" ")));
      return;
    }
    const tag = reply.tag;
    // Semua perintah kita ber-tag; balasan tanpa tag tidak punya pemilik.
    if (tag === undefined) return;
    const pending = this.#pending.get(tag);
    if (!pending) {
      if (reply.type === "!done") this.#abandoned.delete(tag);
      return;
    }
    switch (reply.type) {
      case "!re":
        pending.records.push(reply.attributes);
        break;
      case "!trap":
        pending.trap ??= {
          message: reply.attributes.message ?? "",
          category: reply.attributes.category !== undefined ? Number(reply.attributes.category) : undefined,
        };
        break;
      case "!done":
        this.#pending.delete(tag);
        clearTimeout(pending.timer);
        if (pending.trap) pending.reject(new RouterOsTrapError(pending.command, pending.trap.message, pending.trap.category));
        else pending.resolve({ records: pending.records, done: reply.attributes });
        break;
      default:
        // !empty (RouterOS >= 7.18) dan tipe balasan baru: tidak membawa data.
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Penutupan
  // ---------------------------------------------------------------------------

  async #shutdown(): Promise<void> {
    const socket = this.#socket;
    if (this.#state !== "open" || !socket || socket.destroyed) {
      this.#terminate(undefined);
      return;
    }
    this.#state = "closing";
    const reason = new RouterOsDisconnectedError("Koneksi ke router sudah ditutup");
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.#pending.clear();
    const socketClosed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    const fallback = setTimeout(() => socket.destroy(), CLOSE_GRACE_MS);
    // Router membalas /quit dengan !fatal lalu menutup koneksi.
    socket.end(encodeSentence(["/quit", `.tag=${this.#allocateTag()}`], this.#encoding));
    await socketClosed;
    clearTimeout(fallback);
    this.#terminate(undefined);
  }

  /** Akhiri koneksi: tolak semua perintah yang menunggu. `error` undefined = ditutup lewat close(). */
  #terminate(error: RouterOsError | undefined): void {
    if (this.#state === "closed") return;
    this.#state = "closed";
    this.#closeError = error ?? new RouterOsDisconnectedError("Koneksi ke router sudah ditutup");
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    this.#abandoned.clear();
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(this.#closeError);
    }
    this.#socket?.destroy();
    this.#resolveClosed(error);
  }
}
