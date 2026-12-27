/**
 * Sesi impor di memori server (tidak ada yang ditulis ke disk): berkas yang sudah dibaca, simulasi (review) yang
 * boleh disimpan satu kali, dan riwayat run beserta laporannya.
 *
 *  - Satu sesi per PENGGUNA, terikat pada sesi login better-auth yang membukanya. Login yang lebih baru milik pengguna yang
 *    sama (keluar lalu masuk lagi, atau peramban lain) membuang sesi lama beserta berkasnya: tidak ada hook sign-out, jadi
 *    inilah yang mencegah data pelanggan tertinggal di memori dan menghabiskan jatah sesi. Login yang lebih LAMA tidak
 *    pernah membuang sesi login yang lebih baru (tab basi tidak boleh menghapus pekerjaan di tab baru).
 *  - Paling banyak SHEET_IMPORT_LIMITS.maxSessions sesi sekaligus di proses ini (anggaran memori).
 *  - Batas idle 30 menit (diperpanjang oleh aksi pengguna, bukan oleh GET /state) dan batas keras 2 jam.
 *  - Data dalam sesi (isi sel, laporan) bisa memuat data pelanggan: tidak pernah masuk log atau audit.
 *
 * Jam bisa diganti (`setSessionClock`) untuk tes kedaluwarsa tanpa menunggu.
 */
import { randomUUID } from "node:crypto";
import { SHEET_IMPORT_LIMITS, type RunSummary, type RunView, type SheetImportStep } from "@omvi/core";
import type { Workbook, WorkbookDescription } from "@omvi/sheet-import";
import { ImportApiError } from "./errors";

export interface StoredFile {
  id: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: Date;
  workbook: Workbook;
  cells: number;
  description: WorkbookDescription;
}

/** Simulasi yang boleh disimpan satu kali; mengikat langkah, pilihan, berkas sumber, dan sidik jari rencana. */
export interface Review {
  id: string;
  step: Exclude<SheetImportStep, "compare">;
  update: boolean;
  today: string;
  oltName: string | null;
  /** Sidik jari berkas sumber yang dipakai (sha256 terurut). */
  fileFingerprint: string;
  planDigest: string;
  digest: string;
  /** Jumlah catatan yang ditulis (dasar frasa konfirmasi). */
  writes: number;
  warningCount: number;
  expiresAt: number;
  consumed: boolean;
}

export interface RunRecord {
  view: RunView;
  summary: RunSummary;
  /** Laporan markdown (sudah dipotong ke batas); null bila tidak ada. */
  report: { reportPrefix: string; markdown: string } | null;
}

export interface ImportSession {
  id: string;
  userId: string;
  /** Id sesi login better-auth yang membuka sesi impor ini. */
  authSessionId: string;
  /** Kapan sesi login itu dibuat (ms): dasar menentukan login mana yang lebih baru. */
  authCreatedAt: number;
  startedAt: number;
  lastActiveAt: number;
  hardExpiresAt: number;
  files: Map<string, StoredFile>;
  reviews: Map<string, Review>;
  runs: Map<string, RunRecord>;
  activeRun: null | { runId: string; step: SheetImportStep; mode: "simulasi" | "simpan"; startedAt: number };
}

let clock: () => number = Date.now;
/** Ganti jam (tes). */
export function setSessionClock(next: (() => number) | undefined): void {
  clock = next ?? Date.now;
}
export const nowMs = (): number => clock();

const L = SHEET_IMPORT_LIMITS;

/** Sesi login better-auth yang membawa permintaan ini. */
export interface AuthSessionRef {
  id: string;
  createdAt: Date;
}

class SessionStore {
  /** Kunci: id pengguna (satu sesi impor per pengguna). */
  private readonly sessions = new Map<string, ImportSession>();
  private timer: NodeJS.Timeout | undefined;

  /** Sapu sesi yang sudah lewat batas idle atau batas keras. */
  sweep(): void {
    const now = clock();
    for (const [key, s] of this.sessions) {
      if (now >= s.hardExpiresAt || now - s.lastActiveAt >= L.idleTtlMs) this.sessions.delete(key);
    }
    for (const s of this.sessions.values()) {
      for (const [id, r] of s.reviews) if (r.consumed || now >= r.expiresAt) s.reviews.delete(id);
    }
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }

  /**
   * Sesi impor pengguna ini bila dibuka oleh sesi login ini, atau null (tidak ada, kedaluwarsa, atau milik login lain).
   * Tidak memperpanjang idle. Sesi milik login yang LEBIH LAMA dibuang di sini (login ini yang sekarang dipakai), kecuali
   * ada run yang sedang berjalan: hasilnya tidak boleh hilang di tengah jalan.
   */
  find(userId: string, auth: AuthSessionRef): ImportSession | null {
    this.sweep();
    const s = this.sessions.get(userId);
    if (!s) return null;
    if (s.authSessionId === auth.id) return s;
    if (s.authCreatedAt < auth.createdAt.getTime() && !s.activeRun) this.sessions.delete(userId);
    return null;
  }

  /**
   * Sesi pengguna ini untuk sesi login ini; dibuat bila belum ada (too_many_sessions bila jatah habis). Sesi yang dibuka
   * login LEBIH LAMA milik pengguna yang sama digantikan (jatahnya dibebaskan dulu); busy bila sesi itu sedang menjalankan
   * run. Sesi yang dibuka login yang lebih BARU tidak digantikan: login lama ditolak (session_superseded), sama seperti
   * `find` yang tidak membuangnya.
   */
  getOrCreate(userId: string, auth: AuthSessionRef): ImportSession {
    this.sweep();
    const existing = this.sessions.get(userId);
    if (existing?.authSessionId === auth.id) return existing;
    if (existing) {
      if (existing.authCreatedAt > auth.createdAt.getTime()) throw new ImportApiError("session_superseded");
      if (existing.activeRun) throw new ImportApiError("busy");
      this.sessions.delete(userId);
    }
    if (this.sessions.size >= L.maxSessions) throw new ImportApiError("too_many_sessions");
    const now = clock();
    const created: ImportSession = {
      id: randomUUID(),
      userId,
      authSessionId: auth.id,
      authCreatedAt: auth.createdAt.getTime(),
      startedAt: now,
      lastActiveAt: now,
      hardExpiresAt: now + L.hardTtlMs,
      files: new Map(),
      reviews: new Map(),
      runs: new Map(),
      activeRun: null,
    };
    this.sessions.set(userId, created);
    this.ensureTimer();
    return created;
  }

  /** Aksi pengguna: tunda batas idle (batas keras tidak berubah). */
  touch(s: ImportSession): void {
    s.lastActiveAt = clock();
  }

  /** Buang sesi impor pengguna ini. */
  destroy(userId: string): boolean {
    return this.sessions.delete(userId);
  }

  /** Semua sesi aktif (tes dan diagnosa; tidak menyapu). */
  list(): ImportSession[] {
    return [...this.sessions.values()];
  }

  /** Hanya untuk tes. */
  reset(): void {
    this.sessions.clear();
  }

  get size(): number {
    return this.sessions.size;
  }
}

const store = new SessionStore();
export const sessionStore = store;

// ---------------------------------------------------------------------------
// Operasi atas satu sesi

export function totalCells(s: ImportSession): number {
  let n = 0;
  for (const f of s.files.values()) n += f.cells;
  return n;
}

export function idleExpiresAt(s: ImportSession): number {
  return Math.min(s.lastActiveAt + L.idleTtlMs, s.hardExpiresAt);
}

/** Tambah berkas; nama yang sama menggantikan berkas lama (unggah ulang export yang sudah diperbaiki). */
export function addFile(s: ImportSession, file: StoredFile): StoredFile | null {
  let replaced: StoredFile | null = null;
  for (const f of s.files.values()) if (f.name === file.name) replaced = f;
  if (!replaced && s.files.size >= L.maxFiles) throw new ImportApiError("too_many_files");
  const others = totalCells(s) - (replaced?.cells ?? 0);
  if (others + file.cells > L.maxCellsPerSession) throw new ImportApiError("session_budget");
  if (replaced) s.files.delete(replaced.id);
  s.files.set(file.id, file);
  return replaced;
}

export function removeFile(s: ImportSession, id: string): StoredFile {
  const f = s.files.get(id);
  if (!f) throw new ImportApiError("file_not_found");
  s.files.delete(id);
  return f;
}

/** Berkas dalam urutan unggah. */
export function filesOf(s: ImportSession): StoredFile[] {
  return [...s.files.values()].sort((a, b) => a.uploadedAt.getTime() - b.uploadedAt.getTime());
}

export function addReview(s: ImportSession, review: Omit<Review, "id" | "expiresAt" | "consumed">): Review {
  const now = clock();
  // Simulasi lama yang sama persis (langkah, pilihan) digantikan: hanya yang terbaru yang boleh disimpan
  for (const [id, r] of s.reviews) if (r.step === review.step && r.update === review.update) s.reviews.delete(id);
  const made: Review = { ...review, id: randomUUID(), expiresAt: now + L.reviewTtlMs, consumed: false };
  s.reviews.set(made.id, made);
  while (s.reviews.size > 10) s.reviews.delete(s.reviews.keys().next().value as string);
  return made;
}

/** Simpan hasil run; paling banyak maxRunsPerSession terakhir yang dipertahankan. */
export function addRun(s: ImportSession, record: RunRecord): void {
  s.runs.set(record.view.runId, record);
  while (s.runs.size > L.maxRunsPerSession) s.runs.delete(s.runs.keys().next().value as string);
}
