/**
 * Antrean kirim (outbox) PWA teknisi: modul MURNI (tanpa IndexedDB/fetch/DOM), mudah diuji.
 *
 * Semua perubahan teknisi (mulai WO, unggah foto, simpan sebagian, kirim hasil) masuk antrean lebih dulu,
 * lalu diputar ulang berurutan saat ada sinyal. Aturan:
 *  - Urutan dijaga PER work order (foto diunggah sebelum hasil yang memakainya dikirim); WO berbeda saling tidak menunggu.
 *  - Setiap item membawa Idempotency-Key tetap selama hidupnya: percobaan ulang tidak pernah membuat duplikat di server.
 *  - Gangguan sementara (jaringan, 5xx, 429) dicoba lagi dengan backoff eksponensial; 401 menghentikan semua sampai login ulang.
 *  - Konflik (WO sudah dibatalkan / dikembalikan / dikerjakan orang lain: 403, 404, 409) dan data ditolak (400, 413, 415)
 *    tidak dicoba lagi otomatis: item diberi status "conflict"/"failed", draf tetap tersimpan dan teknisi diberi penjelasan.
 *  - Foto di draf berupa rujukan "local:<id>"; saat foto selesai diunggah, rujukan diganti ID lampiran saat hasil dikirim.
 */

export const LOCAL_REF_PREFIX = "local:";
export const localRef = (localId: string) => `${LOCAL_REF_PREFIX}${localId}`;
export const isLocalRef = (v: unknown): v is string => typeof v === "string" && v.startsWith(LOCAL_REF_PREFIX);
export const localIdOf = (ref: string) => ref.slice(LOCAL_REF_PREFIX.length);

export type OutboxOp =
  | { type: "start" }
  | { type: "upload"; kind: string; localId: string; fileName: string }
  | { type: "save"; submission: Record<string, unknown> }
  | { type: "submit"; submission: Record<string, unknown> };

export type OutboxStatus = "pending" | "failed" | "conflict";

export interface OutboxItem {
  id: string;
  /** Urutan global (naik terus); dipakai untuk menjaga urutan per WO. */
  seq: number;
  woId: string;
  woCode: string;
  op: OutboxOp;
  idempotencyKey: string;
  status: OutboxStatus;
  attempts: number;
  /** Waktu (ms epoch) paling awal percobaan berikutnya. */
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: number;
}

export interface OutboxStore {
  /** Semua item, urut seq naik. */
  list(): Promise<OutboxItem[]>;
  put(item: OutboxItem): Promise<void>;
  delete(id: string): Promise<void>;
  /** ID lampiran hasil unggahan untuk foto lokal (rujukan "local:<id>"). */
  getUploaded(localId: string): Promise<string | undefined>;
  setUploaded(localId: string, attachmentId: string): Promise<void>;
}

export type SendResult =
  | { kind: "ok"; attachmentId?: string }
  | { kind: "retry"; error: string }
  | { kind: "auth"; error: string }
  | { kind: "conflict"; error: string }
  | { kind: "invalid"; error: string };

/** Pengirim: untuk "save"/"submit" body.submission sudah berisi ID lampiran asli. */
export type Sender = (item: OutboxItem, op: OutboxOp) => Promise<SendResult>;

// ---------------------------------------------------------------------------
// Klasifikasi respons & backoff
// ---------------------------------------------------------------------------

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;

/** Jeda sebelum percobaan ke-(attempts+1): 5 dtk, 10, 20, 40 ... maksimum 5 menit. attempts = jumlah kegagalan sejauh ini (>=1). */
export function backoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempts - 1, 20));
}

/** Ubah hasil HTTP menjadi keputusan antrean. status 0 = jaringan putus / tidak ada respons. */
export function classifyHttp(status: number, message = ""): Exclude<SendResult["kind"], "ok"> {
  if (status === 401) return "auth";
  if (status === 0 || status === 408 || status === 425 || status === 429 || status >= 500) return "retry";
  // 409 "sedang diproses": permintaan yang sama masih berjalan di server, tunggu lalu ulangi
  if (status === 409 && /sedang diproses/i.test(message)) return "retry";
  if (status === 403 || status === 404 || status === 409) return "conflict";
  return "invalid";
}

// ---------------------------------------------------------------------------
// Rujukan foto lokal
// ---------------------------------------------------------------------------

/**
 * Ganti "local:<id>" di mana pun dalam submission dengan ID lampiran hasil unggah. Rujukan yang belum/tidak
 * punya hasil unggah dibuang dari daftarnya (dilaporkan di `dropped`): server lalu menolak bila foto itu wajib.
 */
export function resolveLocalRefs<T>(value: T, uploaded: ReadonlyMap<string, string>): { value: T; dropped: string[] } {
  const dropped: string[] = [];
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (const item of v) {
        if (isLocalRef(item)) {
          const id = uploaded.get(localIdOf(item));
          if (id) out.push(id);
          else dropped.push(localIdOf(item));
        } else out.push(walk(item));
      }
      return out;
    }
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value) as T, dropped };
}

/** Semua rujukan foto lokal di dalam submission. */
export function collectLocalRefs(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach((x) => (isLocalRef(x) ? out.add(localIdOf(x)) : walk(x)));
    else if (typeof v === "object" && v !== null) Object.values(v).forEach(walk);
  };
  walk(value);
  return [...out];
}

// ---------------------------------------------------------------------------
// Ringkasan untuk tampilan
// ---------------------------------------------------------------------------

export interface OutboxSummary {
  total: number;
  /** Menunggu dikirim (termasuk yang sedang menunggu giliran percobaan ulang). */
  pending: number;
  failed: number;
  conflict: number;
}

export function summarizeOutbox(items: readonly OutboxItem[]): OutboxSummary {
  const s: OutboxSummary = { total: items.length, pending: 0, failed: 0, conflict: 0 };
  for (const it of items) s[it.status] += 1;
  return s;
}

export function pendingLabel(s: OutboxSummary): string | null {
  if (s.total === 0) return null;
  const parts: string[] = [];
  if (s.pending) parts.push(`${s.pending} menunggu sinyal`);
  if (s.conflict) parts.push(`${s.conflict} bentrok`);
  if (s.failed) parts.push(`${s.failed} ditolak`);
  return parts.join(" · ");
}

export const OP_LABELS: Record<OutboxOp["type"], string> = {
  start: "Mulai kerja",
  upload: "Unggah foto",
  save: "Simpan hasil sementara",
  submit: "Kirim hasil kerja",
};

/**
 * Status WO yang ditampilkan: status server ditimpa oleh aksi yang masih mengantre di perangkat ini
 * (mulai kerja offline -> "in_progress"; hasil terkirim offline -> "submitted").
 */
export function effectiveStatus<S extends string>(serverStatus: S, items: readonly OutboxItem[]): S | "in_progress" | "submitted" {
  const mine = items.filter((i) => i.status !== "conflict");
  if (mine.some((i) => i.op.type === "submit")) return "submitted";
  if (serverStatus === "assigned" && mine.some((i) => i.op.type === "start")) return "in_progress";
  return serverStatus;
}

// ---------------------------------------------------------------------------
// Mesin antrean
// ---------------------------------------------------------------------------

export interface OutboxOptions {
  now?: () => number;
  newId?: () => string;
  /** Dipanggil setelah item berhasil terkirim & dihapus dari antrean. */
  onDone?: (item: OutboxItem) => void | Promise<void>;
  /** Dipanggil setiap isi antrean berubah (untuk menyegarkan tampilan). */
  onChange?: () => void;
}

export interface FlushResult {
  sent: number;
  /** Item yang masih tersisa di antrean setelah putaran ini. */
  remaining: number;
  /** "auth" = sesi habis, semua pengiriman berhenti sampai login ulang. */
  stopped: "auth" | null;
}

export interface EnqueueInput {
  woId: string;
  woCode: string;
  op: OutboxOp;
}

export class Outbox {
  private flushing: Promise<FlushResult> | null = null;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(
    private readonly store: OutboxStore,
    private readonly send: Sender,
    private readonly opts: OutboxOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.newId = opts.newId ?? (() => globalThis.crypto.randomUUID());
  }

  list(): Promise<OutboxItem[]> {
    return this.store.list();
  }

  /**
   * Tambah ke antrean. "start" ganda digabung; "save"/"submit" membawa snapshot isian yang lengkap sehingga
   * yang lebih baru menggantikan "save"/"submit" lama milik WO yang sama (termasuk yang gagal/bentrok).
   */
  async enqueue(input: EnqueueInput): Promise<OutboxItem> {
    const all = await this.store.list();
    const mine = all.filter((i) => i.woId === input.woId);
    if (input.op.type === "start") {
      const existing = mine.find((i) => i.op.type === "start" && i.status === "pending");
      if (existing) return existing;
    }
    if (input.op.type === "save" || input.op.type === "submit") {
      // Snapshot baru menggantikan semua simpanan/kiriman sebelumnya untuk WO ini, termasuk yang gagal/bentrok
      for (const old of mine.filter((i) => i.op.type === "save" || i.op.type === "submit")) await this.store.delete(old.id);
    }
    const seq = (all.at(-1)?.seq ?? 0) + 1;
    const now = this.now();
    const item: OutboxItem = {
      id: this.newId(),
      seq,
      woId: input.woId,
      woCode: input.woCode,
      op: input.op,
      idempotencyKey: this.newId(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      lastError: null,
      createdAt: now,
    };
    await this.store.put(item);
    this.opts.onChange?.();
    return item;
  }

  /** Kirim semua yang sudah waktunya. Aman dipanggil berulang/bersamaan: satu putaran saja yang berjalan. */
  flush(): Promise<FlushResult> {
    this.flushing ??= this.run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async run(): Promise<FlushResult> {
    let sent = 0;
    let changed = false;
    let stopped: FlushResult["stopped"] = null;
    const blocked = new Set<string>();
    const items = await this.store.list();
    for (const item of items) {
      if (blocked.has(item.woId)) continue;
      // Item gagal/bentrok menahan item berikutnya di WO yang sama (urutan harus terjaga)
      if (item.status !== "pending" || item.nextAttemptAt > this.now()) {
        blocked.add(item.woId);
        continue;
      }
      const result = await this.attempt(item);
      changed = true;
      if (result.kind === "ok") {
        sent += 1;
        continue;
      }
      if (result.kind === "auth") {
        stopped = "auth";
        await this.store.put({ ...item, lastError: result.error });
        break;
      }
      blocked.add(item.woId);
    }
    // Hanya beri tahu bila ada yang berubah (hindari pantulan tak berujung antar tab / service worker)
    if (changed) this.opts.onChange?.();
    return { sent, remaining: (await this.store.list()).length, stopped };
  }

  private async attempt(item: OutboxItem): Promise<SendResult> {
    let op = item.op;
    if (op.type === "save" || op.type === "submit") {
      const uploaded = new Map<string, string>();
      for (const id of collectLocalRefs(op.submission)) {
        const att = await this.store.getUploaded(id);
        if (att) uploaded.set(id, att);
      }
      op = { ...op, submission: resolveLocalRefs(op.submission, uploaded).value };
    }
    let result: SendResult;
    try {
      result = await this.send(item, op);
    } catch (e) {
      result = { kind: "retry", error: e instanceof Error ? e.message : "Gagal mengirim" };
    }
    if (result.kind === "ok") {
      if (item.op.type === "upload" && result.attachmentId) await this.store.setUploaded(item.op.localId, result.attachmentId);
      await this.store.delete(item.id);
      await this.opts.onDone?.(item);
      return result;
    }
    if (result.kind === "auth") return result;
    const attempts = item.attempts + 1;
    if (result.kind === "retry") {
      await this.store.put({ ...item, attempts, status: "pending", lastError: result.error, nextAttemptAt: this.now() + backoffMs(attempts) });
    } else {
      await this.store.put({ ...item, attempts, status: result.kind === "conflict" ? "conflict" : "failed", lastError: result.error });
    }
    return result;
  }

  /** Coba lagi item yang gagal/bentrok (mis. setelah teknisi memperbaiki isiannya). */
  async retry(id: string): Promise<void> {
    const item = (await this.store.list()).find((i) => i.id === id);
    if (!item) return;
    await this.store.put({ ...item, status: "pending", attempts: 0, nextAttemptAt: this.now(), lastError: null });
    this.opts.onChange?.();
  }

  /** Percobaan ulang SEKARANG untuk semua yang menunggu backoff (mis. tombol "Kirim sekarang"). */
  async retryAllNow(): Promise<void> {
    for (const item of await this.store.list()) {
      if (item.status === "pending" && item.nextAttemptAt > this.now()) await this.store.put({ ...item, nextAttemptAt: this.now() });
    }
    this.opts.onChange?.();
  }

  async discard(id: string): Promise<OutboxItem | undefined> {
    const item = (await this.store.list()).find((i) => i.id === id);
    if (!item) return undefined;
    await this.store.delete(id);
    this.opts.onChange?.();
    return item;
  }

  /** Waktu paling awal item "pending" berikutnya siap dikirim; null bila tidak ada. */
  async nextDueAt(): Promise<number | null> {
    const due = (await this.store.list()).filter((i) => i.status === "pending").map((i) => i.nextAttemptAt);
    return due.length ? Math.min(...due) : null;
  }
}
