/**
 * Executor dry-run: antarmukanya sama dengan RouterOsClient, tetapi perintah hanya DICATAT.
 * Ini mode bawaan untuk aksi perangkat (isolir, buat secret) sampai pemilik mengaktifkan mode live,
 * dan dipakai untuk pratinjau ("perintah yang akan dikirim ke router").
 *
 * - Perintah tulis (add/set/remove/enable/disable/...) TIDAK PERNAH dikirim ke mana pun.
 * - Perintah baca dijawab dengan data sintetis: filter `?name=X` menghasilkan satu item bernama X
 *   (asumsi "jalur sukses"), sehingga alur seperti isolir tetap lengkap terlihat di pratinjau.
 *   Item sintetis itu tidak membuktikan item benar-benar ada: kode yang bercabang pada keberadaan
 *   item (mis. PppSecretApi.upsert) harus memeriksa isSyntheticDryRunId.
 * - Opsional `reads`: perintah baca (daftar putih isReadOnlyCommand) diteruskan ke executor lain,
 *   mis. koneksi live, agar pratinjau memakai keadaan router yang sebenarnya. Perintah tulis tetap
 *   hanya dicatat.
 * - Nilai sensitif (password) disamarkan di rekaman.
 */
import {
  buildCommandWords,
  formatCommand,
  isReadOnlyCommand,
  redactCommand,
  type ExecuteOptions,
  type RouterOsCommand,
  type RouterOsExecutor,
  type RouterOsRecord,
  type RouterOsResult,
} from "./command";
import { emptyRecord } from "./protocol";

export interface RecordedCommand {
  /** Perintah dengan nilai sensitif sudah disamarkan ("***"). */
  command: RouterOsCommand;
  /** Satu baris untuk pratinjau, mis. `/ppp/secret/set =.id=*1 =profile=ISOLIR`. */
  text: string;
  /** "read" = baca sekali jalan yang aman; "write" = semua perintah lain. */
  kind: "read" | "write";
  /** true bila perintah baca diteruskan ke executor `reads`. Perintah tulis selalu false. */
  forwarded: boolean;
}

export interface DryRunOptions {
  /** Sumber jawaban untuk perintah baca. Tanpa ini dipakai data sintetis. */
  reads?: RouterOsExecutor;
}

/** Awalan .id sintetis, mis. "*DRY1". Tidak pernah dikirim ke router. */
export const DRY_RUN_ID_PREFIX = "*DRY";

/**
 * true bila `id` berasal dari data sintetis dry-run, bukan dari router. .id asli RouterOS selalu
 * "*" + heksadesimal, jadi tidak pernah berawalan "*DRY".
 */
export function isSyntheticDryRunId(id: string): boolean {
  return id.startsWith(DRY_RUN_ID_PREFIX);
}

const SINGLE_RECORD_MENUS = new Set(["/system/resource/print", "/system/identity/print"]);

export class DryRunExecutor implements RouterOsExecutor {
  readonly mode = "dry_run" as const;
  readonly #reads: RouterOsExecutor | undefined;
  readonly #log: RecordedCommand[] = [];
  #nextId = 1;

  constructor(options: DryRunOptions = {}) {
    this.#reads = options.reads;
  }

  /** Semua perintah yang tercatat, berurutan. */
  get recorded(): readonly RecordedCommand[] {
    return this.#log;
  }

  /** Baris pratinjau perintah tulis: yang AKAN mengubah router bila dijalankan live. */
  preview(): string[] {
    return this.#log.filter((c) => c.kind === "write").map((c) => c.text);
  }

  clear(): void {
    this.#log.length = 0;
  }

  async execute(command: RouterOsCommand, options?: ExecuteOptions): Promise<RouterOsResult> {
    // Validasi sama persis dengan mode live: perintah yang lolos dry-run juga lolos saat live.
    buildCommandWords(command);
    const kind = isReadOnlyCommand(command) ? "read" : "write";
    const forwarded = kind === "read" && this.#reads !== undefined;
    const redacted = redactCommand(command);
    this.#log.push({ command: redacted, text: formatCommand(redacted), kind, forwarded });

    if (forwarded) return this.#reads!.execute(command, options);
    if (kind === "read") return { records: this.#syntheticRecords(command), done: emptyRecord() };

    const done = emptyRecord();
    if (command.command.endsWith("/add")) done.ret = this.#allocateId();
    return { records: [], done };
  }

  #allocateId(): string {
    return `${DRY_RUN_ID_PREFIX}${this.#nextId++}`;
  }

  #syntheticRecords(command: RouterOsCommand): RouterOsRecord[] {
    if (command.command === "/interface/monitor-traffic") {
      const record = emptyRecord();
      record.name = command.attrs?.interface ?? "";
      for (const key of ["rx-packets-per-second", "rx-bits-per-second", "tx-packets-per-second", "tx-bits-per-second"]) {
        record[key] = "0";
      }
      return [record];
    }
    // Menu berisi tepat satu record (resource, identity): satu record kosong, nilainya tidak diketahui.
    if (SINGLE_RECORD_MENUS.has(command.command)) return [emptyRecord()];
    const where = command.where ?? {};
    if (where.name === undefined) return [];
    const record = emptyRecord();
    record[".id"] = this.#allocateId();
    Object.assign(record, where);
    return [record];
  }
}
