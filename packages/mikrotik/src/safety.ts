/**
 * LAPISAN PENGAMAN TULIS (keputusan pemilik #22). Semua perintah tulis ke router lewat sini; tidak
 * ada jalur lain di MikrotikApi.
 *
 * 1. Daftar putih tulis (kode, bukan konvensi): hanya /ppp/secret (add, set, enable, disable),
 *    /ppp/active (remove), dan /ip/hotspot/user (hanya add, disable, remove; add WAJIB berkomentar penanda
 *    voucher "omvi-v:<kode batch>"). Path lain (/ip/address, /ip/route, /ip/firewall,
 *    /interface, /ip/pool, /system, skrip, scheduler, ...) hanya boleh dibaca. /ppp/secret/remove
 *    TIDAK ada: secret tidak pernah dihapus (berhenti = nonaktifkan + putus sesi).
 * 2. Atribut juga dibatasi per perintah: secret tidak boleh diganti namanya dan local-address /
 *    remote-address / caller-id tidak pernah ditulis; `.id` harus berbentuk id RouterOS ("*1A").
 * 3. Hanya item "milik ERP" yang diubah: secret bertanda komentar `omvi:<kode pelanggan>`.
 * 4. Batas laju tulis per router (WriteRateLimiter) agar job beruntun/macet tidak membanjiri router.
 */
import { isReadOnlyCommand, type ExecuteOptions, type RouterOsCommand, type RouterOsExecutor, type RouterOsResult } from "./command";
import { RouterOsSafetyError } from "./errors";

/** Awalan komentar user hotspot milik ERP (sama dengan VOUCHER_COMMENT_PREFIX di @omvi/core). */
export const HOTSPOT_VOUCHER_PREFIX = "omvi-v:";

// ---------------------------------------------------------------------------
// Daftar putih tulis
// ---------------------------------------------------------------------------

interface WriteRule {
  /** Atribut yang boleh dikirim. */
  attrs: readonly string[];
  /** Atribut wajib. */
  required: readonly string[];
}

const ID_ONLY: WriteRule = { attrs: [".id"], required: [".id"] };

const HOTSPOT_ATTRS = ["name", "password", "profile", "server", "limit-uptime", "limit-bytes-total", "comment", "disabled"] as const;

/** Path perintah tulis yang boleh dikirim ERP -> atribut yang diizinkan. */
const WRITE_RULES: Readonly<Record<string, WriteRule>> = {
  "/ppp/secret/add": { attrs: ["name", "password", "profile", "service", "comment", "disabled"], required: ["name", "password", "profile"] },
  "/ppp/secret/set": { attrs: [".id", "password", "profile", "service", "comment", "disabled"], required: [".id"] },
  "/ppp/secret/enable": ID_ONLY,
  "/ppp/secret/disable": ID_ONLY,
  "/ppp/active/remove": ID_ONLY,
  // Hotspot (voucher): tambah user baru (wajib bertanda komentar omvi-v:), nonaktifkan, dan hapus. TIDAK ada
  // set/enable. Kepemilikan item pada disable/remove diperiksa pemanggil (voucher-actions.ts) dengan membaca
  // komentar user lebih dulu; user tanpa penanda tidak pernah disentuh.
  "/ip/hotspot/user/add": { attrs: HOTSPOT_ATTRS, required: ["name", "comment"] },
  "/ip/hotspot/user/disable": ID_ONLY,
  "/ip/hotspot/user/remove": ID_ONLY,
};

/** Path perintah tulis yang diizinkan (untuk dokumentasi & tes). */
export const ALLOWED_WRITE_PATHS: readonly string[] = Object.freeze(Object.keys(WRITE_RULES));

const REAL_ID_RE = /^\*[0-9A-Fa-f]{1,16}$/;
const DRY_ID_RE = /^\*DRY\d{1,9}$/;

/**
 * Alasan perintah tulis ditolak, atau null bila boleh. `mode` "dry_run" menerima .id sintetis
 * (*DRY1) yang hanya ada di pratinjau.
 */
export function writeRefusalReason(cmd: RouterOsCommand, mode: RouterOsExecutor["mode"]): string | null {
  if (isReadOnlyCommand(cmd)) return null;
  const rule = WRITE_RULES[cmd.command];
  if (!rule) return `Perintah tulis ${cmd.command} ditolak: ERP hanya boleh mengubah /ppp/secret, /ppp/active dan /ip/hotspot/user`;
  if ((cmd.where && Object.keys(cmd.where).length > 0) || (cmd.proplist && cmd.proplist.length > 0)) {
    return `Perintah tulis ${cmd.command} ditolak: filter/proplist tidak boleh dipakai pada perintah tulis`;
  }
  const attrs = cmd.attrs ?? {};
  for (const key of Object.keys(attrs)) {
    if (!rule.attrs.includes(key)) return `Perintah tulis ${cmd.command} ditolak: atribut '${key}' tidak diizinkan`;
  }
  for (const key of rule.required) {
    if (!Object.hasOwn(attrs, key) || attrs[key] === "") return `Perintah tulis ${cmd.command} ditolak: atribut wajib '${key}' kosong`;
  }
  if (cmd.command === "/ip/hotspot/user/add" && !attrs.comment?.startsWith(HOTSPOT_VOUCHER_PREFIX)) {
    return `Perintah tulis ${cmd.command} ditolak: user hotspot baru wajib bertanda komentar "${HOTSPOT_VOUCHER_PREFIX}<kode batch>"`;
  }
  const id = attrs[".id"];
  if (id !== undefined && !REAL_ID_RE.test(id) && !(mode === "dry_run" && DRY_ID_RE.test(id))) {
    return `Perintah tulis ${cmd.command} ditolak: .id tidak valid (harus satu id RouterOS, bukan daftar atau nama)`;
  }
  return null;
}

/** Lempar RouterOsSafetyError bila perintah tulis tidak diizinkan. */
export function assertWriteAllowed(cmd: RouterOsCommand, mode: RouterOsExecutor["mode"]): void {
  const reason = writeRefusalReason(cmd, mode);
  if (reason) throw new RouterOsSafetyError("write_refused", reason);
}

// ---------------------------------------------------------------------------
// Batas laju tulis per router
// ---------------------------------------------------------------------------

export interface WriteRateLimiterOptions {
  /** Jumlah perintah tulis maksimum per jendela (default 60). */
  maxWrites?: number;
  /** Panjang jendela (ms, default 60 000). */
  windowMs?: number;
  /** Menunggu paling lama ini bila jendela penuh; lebih lama -> error rate_limited (job dicoba ulang). Default 15 000. */
  maxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Jendela geser: satu instance per router (dipakai bersama semua job worker). */
export class WriteRateLimiter {
  #maxWrites: number;
  readonly #windowMs: number;
  readonly #maxWaitMs: number;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #stamps: number[] = [];

  constructor(options: WriteRateLimiterOptions = {}) {
    this.#maxWrites = Math.max(1, Math.floor(options.maxWrites ?? 60));
    this.#windowMs = Math.max(1, options.windowMs ?? 60_000);
    this.#maxWaitMs = Math.max(0, options.maxWaitMs ?? 15_000);
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  /** Batas tulis per jendela saat ini. */
  get maxWrites(): number {
    return this.#maxWrites;
  }

  /**
   * Ubah batas tulis per jendela tanpa membuat ulang pembatas (cap waktu tulis yang sudah tercatat tetap
   * dihitung), supaya perubahan pengaturan berlaku di job berikutnya tanpa restart.
   */
  setMaxWrites(maxWrites: number): void {
    this.#maxWrites = Math.max(1, Math.floor(maxWrites));
  }

  /** Ambil satu jatah tulis; menunggu bila jendela penuh. */
  async acquire(): Promise<void> {
    for (;;) {
      const now = this.#now();
      while (this.#stamps.length > 0 && now - this.#stamps[0]! >= this.#windowMs) this.#stamps.shift();
      if (this.#stamps.length < this.#maxWrites) {
        this.#stamps.push(now);
        return;
      }
      const wait = this.#stamps[0]! + this.#windowMs - now;
      if (wait > this.#maxWaitMs) {
        throw new RouterOsSafetyError(
          "rate_limited",
          `Batas ${this.#maxWrites} perintah tulis per ${Math.round(this.#windowMs / 1000)} detik untuk router ini tercapai; dicoba lagi nanti`,
        );
      }
      await this.#sleep(Math.max(1, wait));
    }
  }
}

// ---------------------------------------------------------------------------
// Executor pengaman
// ---------------------------------------------------------------------------

export interface GuardedExecutorOptions {
  /** Hanya dipakai pada mode live (dry-run tidak mengirim apa pun). */
  rateLimiter?: WriteRateLimiter;
}

/**
 * Membungkus executor apa pun: perintah baca diteruskan, perintah tulis diperiksa daftar putih
 * (dan batas laju pada mode live) sebelum diteruskan. MikrotikApi selalu memakainya.
 */
export class GuardedExecutor implements RouterOsExecutor {
  readonly #inner: RouterOsExecutor;
  readonly #limiter: WriteRateLimiter | undefined;
  readonly #refused: string[] = [];

  constructor(inner: RouterOsExecutor, options: GuardedExecutorOptions = {}) {
    this.#inner = inner;
    this.#limiter = options.rateLimiter;
  }

  get mode(): RouterOsExecutor["mode"] {
    return this.#inner.mode;
  }

  /** Alasan perintah tulis yang ditolak (untuk log). */
  get refused(): readonly string[] {
    return this.#refused;
  }

  async execute(command: RouterOsCommand, options?: ExecuteOptions): Promise<RouterOsResult> {
    const reason = writeRefusalReason(command, this.#inner.mode);
    if (reason) {
      this.#refused.push(reason);
      throw new RouterOsSafetyError("write_refused", reason);
    }
    if (this.#limiter && this.#inner.mode === "live" && !isReadOnlyCommand(command)) await this.#limiter.acquire();
    return this.#inner.execute(command, options);
  }
}

// ---------------------------------------------------------------------------
// Penanda item milik ERP
// ---------------------------------------------------------------------------

/** Awalan komentar secret yang dikelola ERP: `omvi:<kode pelanggan>`. */
export const MANAGED_TAG_PREFIX = "omvi:";

const CUSTOMER_CODE_RE = /^[^\s\u0000-\u001f\u007f]{1,60}$/;

/** Komentar penanda secret milik ERP untuk satu pelanggan. */
export function managedComment(customerCode: string): string {
  if (typeof customerCode !== "string" || !CUSTOMER_CODE_RE.test(customerCode)) {
    throw new RouterOsSafetyError("write_refused", "ID pelanggan untuk penanda secret tidak valid (kosong, berspasi atau terlalu panjang)");
  }
  return `${MANAGED_TAG_PREFIX}${customerCode}`;
}

export interface ManagedTag {
  /** Kode pelanggan pada penanda. */
  code: string;
  /** Catatan lama yang ikut dipertahankan setelah penanda (mis. komentar sebelum diadopsi). */
  note: string | null;
}

/** Baca penanda ERP dari komentar secret; null = secret tidak dikelola ERP. */
export function parseManagedComment(comment: string | null | undefined): ManagedTag | null {
  if (typeof comment !== "string") return null;
  const match = /^omvi:(\S+)(?:\s+([\s\S]*))?$/.exec(comment.trim());
  if (!match) return null;
  const note = match[2]?.trim();
  return { code: match[1]!, note: note ? note : null };
}

/** Komentar baru saat adopsi: penanda + komentar lama (tidak ada informasi yang hilang). */
export function adoptedComment(customerCode: string, existingComment: string | null): string {
  const tag = managedComment(customerCode);
  const old = existingComment?.trim();
  return old ? `${tag} ${old}` : tag;
}
