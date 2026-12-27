/**
 * Katalog menu "Impor Data": langkah impor export spreadsheet lama, bobot, sumber (dikenali dari NAMA TAB),
 * batas, kode galat, tipe tampilan untuk API dan web, serta konstanta kunci penyimpanan.
 *
 * Murni (tanpa I/O): dipakai API (apps/api), pustaka impor (@omvi/sheet-import) dan halaman web. Pustaka impor
 * membaca daftar tab per langkah dari sini, jadi satu sumber kebenaran untuk "tab apa dipakai langkah apa".
 */
import { READINESS_IMPORTS, type ReadinessImport } from "./go-live";

// ---------------------------------------------------------------------------
// Langkah

export const SHEET_IMPORT_STEPS = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock", "compare"] as const;
export type SheetImportStep = (typeof SHEET_IMPORT_STEPS)[number];

/** Langkah yang menulis ke database (semua selain compare), berurutan. */
export const SHEET_IMPORT_WRITE_STEPS = SHEET_IMPORT_STEPS.filter((s): s is Exclude<SheetImportStep, "compare"> => s !== "compare");

export function isSheetImportStep(value: unknown): value is SheetImportStep {
  return typeof value === "string" && (SHEET_IMPORT_STEPS as readonly string[]).includes(value);
}

/** standar = menambah data operasional; keuangan = mengubah angka uang atau stok (keputusan owner #37); baca-saja = bandingkan. */
export type ImportWeight = "standar" | "keuangan" | "baca-saja";

/** Jenis export lama. Berkas dikenali dari tab yang dimilikinya, bukan dari nama berkas. */
export type ExportKind = "DAS" | "DATABASE_ALL" | "LOG_UANG" | "STOCK";

export const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  DAS: "DAS INPUT PELANGGAN",
  DATABASE_ALL: "DATABASE ALL",
  LOG_UANG: "LOG UANG WIFI",
  STOCK: "STOCK BARANG",
};

export interface StepSource {
  kind: ExportKind;
  /** Satu berkas harus memuat SEMUA tab ini. */
  tabs: readonly string[];
  /** Sumber pelengkap: boleh tidak ada. */
  optional?: boolean;
}

export interface StepDef {
  id: SheetImportStep;
  label: string;
  weight: ImportWeight;
  /** Mode timpa ditawarkan lewat web (pelanggan, pembayaran, kas, stok, work order hanya lewat CLI). */
  canOverwrite: boolean;
  /** Menyimpan hanya boleh owner (langkah keuangan). Timpa juga hanya owner, lihat requiresOwnerApply. */
  ownerOnlyApply: boolean;
  /** Batas baris rencana per run lewat web (biaya CPU sinkron); null = tanpa batas. */
  maxPlannedRows: number | null;
  /** Awalan nama berkas laporan. */
  reportPrefix: string;
  sources: readonly StepSource[];
  /** Catatan prasyarat urutan (peringatan lunak di UI; penegakan ada di isi database oleh pustaka). */
  prerequisitesNote: string | null;
}

export const SHEET_IMPORT_CATALOG: Record<SheetImportStep, StepDef> = {
  topology: {
    id: "topology",
    label: "Topologi",
    weight: "standar",
    canOverwrite: true,
    ownerOnlyApply: false,
    maxPlannedRows: 1_000,
    reportPrefix: "migrasi-topologi",
    sources: [
      { kind: "DAS", tabs: ["DAS AREA"] },
      { kind: "DATABASE_ALL", tabs: ["DB RK", "DB ODP"] },
    ],
    prerequisitesNote: null,
  },
  customers: {
    id: "customers",
    label: "Pelanggan",
    weight: "standar",
    canOverwrite: false,
    ownerOnlyApply: false,
    maxPlannedRows: 1_000,
    reportPrefix: "migrasi-pelanggan",
    sources: [
      { kind: "DATABASE_ALL", tabs: ["DB Pelanggan Active", "DB ODP"] },
      { kind: "DAS", tabs: ["WO.Pasng Baru"] },
      { kind: "STOCK", tabs: ["MASTER DB ONT"], optional: true },
    ],
    prerequisitesNote: "Butuh topologi: ODP dan port harus sudah ada di database.",
  },
  leads: {
    id: "leads",
    label: "Lead",
    weight: "standar",
    canOverwrite: true,
    ownerOnlyApply: false,
    maxPlannedRows: 2_000,
    reportPrefix: "migrasi-lead",
    sources: [{ kind: "DAS", tabs: ["F. Pem Baru"] }],
    prerequisitesNote: "Lebih baik setelah pelanggan, supaya lead yang sudah jadi pelanggan bisa ditautkan.",
  },
  "work-orders": {
    id: "work-orders",
    label: "Work order RK/ODP",
    weight: "standar",
    canOverwrite: false,
    ownerOnlyApply: false,
    maxPlannedRows: 500,
    reportPrefix: "migrasi-wo-rk-odp",
    sources: [{ kind: "DAS", tabs: ["Shet Wo RK", "Shet Wo ODP"] }],
    prerequisitesNote: "Butuh topologi: area dan RK induk harus sudah ada di database.",
  },
  payments: {
    id: "payments",
    label: "Pembayaran",
    weight: "keuangan",
    canOverwrite: false,
    ownerOnlyApply: true,
    maxPlannedRows: 5_000,
    reportPrefix: "migrasi-pembayaran",
    sources: [{ kind: "DATABASE_ALL", tabs: ["LOG Payment", "DB Pelanggan Active"] }],
    prerequisitesNote: "Butuh pelanggan: setiap pembayaran harus punya pelanggan di database.",
  },
  cash: {
    id: "cash",
    label: "Buku kas",
    weight: "keuangan",
    canOverwrite: false,
    ownerOnlyApply: true,
    maxPlannedRows: 2_000,
    reportPrefix: "migrasi-buku-kas",
    sources: [{ kind: "LOG_UANG", tabs: ["CASH", "TRANSFER"] }],
    prerequisitesNote: "Setelah pembayaran: baris kas ditautkan ke pembayaran yang sudah tersimpan.",
  },
  stock: {
    id: "stock",
    label: "Stok",
    weight: "keuangan",
    canOverwrite: false,
    ownerOnlyApply: true,
    maxPlannedRows: 3_000,
    reportPrefix: "migrasi-stok",
    sources: [{ kind: "STOCK", tabs: ["MASTER DB ONT", "Bank", "Stock Barang"] }],
    prerequisitesNote: "Setelah pelanggan: ONT yang sudah terpasang digabung dengan data pelanggan.",
  },
  compare: {
    id: "compare",
    label: "Bandingkan",
    weight: "baca-saja",
    canOverwrite: false,
    ownerOnlyApply: false,
    maxPlannedRows: null,
    reportPrefix: "perbandingan-parallel-run",
    // Tiap bagian perbandingan berdiri sendiri: export yang tidak ada hanya melewati bagiannya
    sources: [
      { kind: "DAS", tabs: ["WO.Pasng Baru"], optional: true },
      { kind: "DATABASE_ALL", tabs: ["LOG Payment", "DB Pelanggan Active"], optional: true },
      { kind: "LOG_UANG", tabs: ["CASH", "TRANSFER"], optional: true },
      { kind: "STOCK", tabs: ["MASTER DB ONT", "Bank", "Stock Barang"], optional: true },
    ],
    prerequisitesNote: null,
  },
};

/** Langkah yang dihitung pada kesiapan Go-Live; compare tidak termasuk. Harus sama dengan READINESS_IMPORTS. */
export const SHEET_IMPORT_READINESS_STEPS: readonly ReadinessImport[] = READINESS_IMPORTS;

/** Tingkat konfirmasi simpan: standar, keuangan (frasa + angka uang), atau timpa (mode update). */
export type ConfirmTier = "standar" | "keuangan" | "timpa";

export function confirmTier(step: SheetImportStep, update: boolean): ConfirmTier {
  if (update) return "timpa";
  return SHEET_IMPORT_CATALOG[step].weight === "keuangan" ? "keuangan" : "standar";
}

/** Apakah menyimpan langkah ini (dengan mode ini) hanya boleh owner. */
export function requiresOwnerApply(step: SheetImportStep, update: boolean): boolean {
  return update || SHEET_IMPORT_CATALOG[step].ownerOnlyApply;
}

/** Tingkat berat (butuh sesi login segar): keuangan dan timpa. */
export function requiresFreshSession(step: SheetImportStep, update: boolean): boolean {
  return confirmTier(step, update) !== "standar";
}

// ---------------------------------------------------------------------------
// Frasa konfirmasi

/** Frasa yang harus diketik untuk langkah keuangan atau mode timpa; null untuk tingkat standar. `n` dihitung server. */
export function buildConfirmPhrase(step: SheetImportStep, n: number, update: boolean): string | null {
  if (update) {
    if (step === "topology") return `TIMPA ${n} DATA TOPOLOGI`;
    if (step === "leads") return `TIMPA ${n} LEAD`;
    return null;
  }
  switch (step) {
    case "payments":
      return `SIMPAN ${n} PEMBAYARAN`;
    case "cash":
      return `SIMPAN ${n} TRANSAKSI KAS`;
    case "stock":
      return `SIMPAN ${n} DATA STOK`;
    default:
      return null;
  }
}

/** Spasi ujung dibuang, spasi ganda jadi satu, huruf besar: dipakai klien dan server supaya perbandingan sama. */
export function normalizePhrase(value: string): string {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

// ---------------------------------------------------------------------------
// Kunci penyimpanan dan kunci advisory

/** Kunci pengaturan tersembunyi: { applyEnabled, openUntil, changedAt, changedBy }. Tanpa baris = terkunci. */
export const SHEET_IMPORT_LOCK_SETTING_KEY = "sheet_import_lock";
/** Kunci pengaturan yang tidak pernah dikirim lewat GET /api/settings dan tidak bisa ditulis lewat PUT /api/settings/:key. */
export const SHEET_IMPORT_HIDDEN_SETTING_KEYS: readonly string[] = [SHEET_IMPORT_LOCK_SETTING_KEY];
/** Advisory lock transaksi: satu run impor dari web sekaligus (bersebelahan dengan ALARM_ENGINE_LOCK_KEY = 7_204_001). */
export const SHEET_IMPORT_ADVISORY_LOCK = 7_204_002;

// ---------------------------------------------------------------------------
// Batas

export const SHEET_IMPORT_LIMITS = {
  maxFileBytes: 5 * 1024 * 1024,
  maxFiles: 8,
  maxSessions: 2,
  maxCellsPerSession: 300_000,
  idleTtlMs: 30 * 60_000,
  hardTtlMs: 2 * 60 * 60_000,
  reviewTtlMs: 30 * 60_000,
  maxRunsPerSession: 10,
  maxReportBytes: 1024 * 1024,
  maxIssuesInResponse: { error: 100, warning: 100, info: 50 },
  lockOpenMs: 4 * 60 * 60_000,
  freshSessionMs: 8 * 60 * 60_000,
  dbLockTimeoutMs: 3_000,
  dbStatementTimeoutMs: 30_000,
  jsonBodyBytes: 16 * 1024,
  multipartOverheadBytes: 64 * 1024,
  parseHeapMb: 160,
  parseTimeoutMs: 20_000,
  idleMinutes: 30,
  /** Catatan cadangan: panjang minimal dan maksimal (karakter). */
  backupNoteMin: 3,
  backupNoteMax: 80,
  oltNameMax: 80,
  /** Pembatas laju per pengguna per 10 menit. */
  rateLimits: { upload: 10, simulate: 20, apply: 10, lock: 10, session: 30 },
  rateWindowSec: 600,
} as const;

/** Batas pembacaan berkas (pra-pindai dan sesudah parse). */
export const SHEET_PARSE_LIMITS = {
  maxEntries: 300,
  maxEntryBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 200,
  ratioFloorBytes: 1024 * 1024,
  maxSheets: 40,
  maxRows: 5_000,
  maxRowTags: 5_100,
  maxCols: 100,
  maxCellsPerSheet: 100_000,
  maxCellsPerFile: 200_000,
  maxSharedStrings: 200_000,
  maxCellText: 32_767,
  maxTagBytes: 2_048,
  maxNameChars: 120,
  maxTabsListed: 20,
  maxTabNameChars: 80,
} as const;

// ---------------------------------------------------------------------------
// Kode galat

export type SheetImportErrorCode =
  | "file_too_large"
  | "body_too_large"
  | "not_xlsx"
  | "bad_zip"
  | "zip_suspicious"
  | "sheet_limits"
  | "macro_not_allowed"
  | "parse_aborted"
  | "too_many_files"
  | "session_budget"
  | "too_many_sessions"
  | "session_superseded"
  | "no_session"
  | "source_incomplete"
  | "ambiguous_source"
  | "too_many_rows"
  | "busy"
  | "review_missing"
  | "review_mismatch"
  | "review_cannot_apply"
  | "plan_changed"
  | "digest_changed"
  | "pppoe_password_required"
  | "lock_closed"
  | "phrase_mismatch"
  | "backup_required"
  | "warnings_not_acknowledged"
  | "update_not_allowed"
  | "owner_only"
  | "reauth_required"
  | "rate_limited"
  | "run_not_found"
  | "file_not_found"
  | "internal";

/** Status HTTP dan pesan (kalimat biasa). Tanda {n}, {max}, {tabs}, {detail}, {requestId} diisi saat dipakai. */
export const SHEET_IMPORT_ERRORS: Record<SheetImportErrorCode, { status: 400 | 403 | 404 | 409 | 413 | 415 | 422 | 423 | 429 | 500; message: string }> = {
  file_too_large: { status: 413, message: "Berkas terlalu besar. Batas 5 MB per berkas." },
  body_too_large: { status: 413, message: "Isi permintaan terlalu besar." },
  not_xlsx: { status: 415, message: "Hanya berkas .xlsx yang diterima. Simpan ulang export lama sebagai .xlsx." },
  bad_zip: { status: 422, message: "Berkas tidak bisa dibaca sebagai .xlsx yang utuh." },
  zip_suspicious: { status: 422, message: "Berkas ditolak: isi terkompresi terlalu besar atau tidak wajar." },
  sheet_limits: {
    status: 422,
    message: "Berkas ditolak: jumlah baris atau kolom melebihi batas (5000 baris dan 100 kolom per tab). Untuk data lebih besar, minta pelaksana teknis menjalankan CLI.",
  },
  macro_not_allowed: { status: 422, message: "Berkas memuat makro atau objek tertanam. Simpan ulang sebagai .xlsx biasa." },
  parse_aborted: { status: 422, message: "Berkas terlalu rumit untuk dibaca dan dihentikan. Simpan ulang export dari spreadsheet asli." },
  too_many_files: { status: 422, message: "Maksimal 8 berkas per sesi. Hapus salah satu dulu." },
  session_budget: { status: 422, message: "Total isi berkas melebihi batas sesi. Hapus berkas yang tidak dipakai." },
  too_many_sessions: { status: 409, message: "Dua sesi impor sedang aktif. Tunggu salah satunya selesai." },
  session_superseded: { status: 409, message: "Sesi impor sudah dibuka di login yang lebih baru (peramban atau perangkat lain). Lanjutkan di sana, atau keluar lalu masuk lagi di sini." },
  no_session: { status: 409, message: "Belum ada berkas. Unggah berkas export dulu." },
  source_incomplete: { status: 422, message: "Tab yang dibutuhkan belum lengkap: {tabs}." },
  ambiguous_source: { status: 422, message: "{detail} Hapus salah satu berkas." },
  too_many_rows: { status: 422, message: "Data terlalu besar untuk dijalankan lewat web ({n} baris, batas {max}). Minta pelaksana teknis menjalankan CLI." },
  busy: { status: 409, message: "Impor lain sedang berjalan. Tunggu sampai selesai." },
  review_missing: { status: 409, message: "Simulasi belum ada atau sudah kedaluwarsa. Jalankan simulasi lagi." },
  review_mismatch: { status: 409, message: "Pilihan atau berkas berubah sejak simulasi. Jalankan simulasi lagi." },
  review_cannot_apply: { status: 409, message: "Simulasi ini tidak bisa disimpan (ada error, diblokir, atau tidak ada perubahan)." },
  plan_changed: { status: 409, message: "Pengaturan atau data sumber berubah sejak simulasi. Tidak ada yang disimpan. Jalankan simulasi lagi." },
  digest_changed: { status: 409, message: "Isi database berubah sejak simulasi. Tidak ada yang disimpan. Jalankan simulasi lagi." },
  pppoe_password_required: { status: 409, message: "Password PPPoE bersama belum diisi. Isi di Pengaturan > Password PPPoE, lalu simulasikan lagi." },
  lock_closed: { status: 423, message: "Penyimpanan impor sedang dikunci. Minta owner membuka kunci." },
  phrase_mismatch: { status: 400, message: "Frasa konfirmasi tidak cocok." },
  backup_required: { status: 400, message: "Konfirmasi cadangan dan isi catatan cadangan dulu." },
  warnings_not_acknowledged: { status: 400, message: "Konfirmasi bahwa semua peringatan sudah dibaca." },
  update_not_allowed: { status: 400, message: "Mode timpa tidak tersedia untuk langkah ini lewat web." },
  // Dipakai untuk menyimpan langkah keuangan atau timpa dan untuk mengubah kunci penyimpanan
  owner_only: { status: 403, message: "Hanya owner yang bisa melakukan ini." },
  reauth_required: { status: 403, message: "Sesi login Anda sudah lebih dari 8 jam. Keluar lalu masuk lagi sebelum melanjutkan. Berkas yang sudah diunggah dibuang saat Anda masuk lagi, jadi unggah ulang setelahnya." },
  rate_limited: { status: 429, message: "Terlalu banyak percobaan. Coba lagi beberapa menit lagi." },
  run_not_found: { status: 404, message: "Laporan tidak ditemukan atau sudah dihapus." },
  file_not_found: { status: 404, message: "Berkas tidak ditemukan di sesi ini." },
  internal: { status: 500, message: "Impor gagal diproses. Tidak ada yang disimpan. Cek log server (nomor permintaan {requestId})." },
};

/** Isi tanda {nama} pada pesan galat. */
export function sheetImportMessage(code: SheetImportErrorCode, vars: Record<string, string | number> = {}): string {
  return SHEET_IMPORT_ERRORS[code].message.replace(/\{(\w+)\}/g, (m, key: string) => (key in vars ? String(vars[key]) : m));
}

// ---------------------------------------------------------------------------
// Tipe tampilan (dipakai API dan web)

export type RunOutcome =
  | "bersih"
  | "ada-peringatan"
  | "ada-error"
  | "diblokir"
  | "gagal"
  | "tersimpan"
  | "tidak-ada-perubahan"
  | "dibandingkan";

export type RunMode = "simulasi" | "simpan";
export type IssueSeverity = "error" | "warning" | "info";

export interface Figure {
  label: string;
  kind: "count" | "money" | "date" | "text";
  value: number | string;
  tone?: "ok" | "warning" | "danger";
}

export interface FigureTable {
  title: string;
  columns: string[];
  rows: { cells: (string | number)[]; tone?: "ok" | "danger" }[];
}

export interface CompareView {
  today: string;
  range: { from: string; to: string };
  sections: {
    key: "customers" | "payments" | "cash" | "stock_items" | "onts";
    label: string;
    status: "dibandingkan" | "dilewati";
    skippedReason: string | null;
    diffs: number;
  }[];
  totalDiffs: number;
}

export interface Blocker {
  code: string;
  message: string;
  /** Path halaman web tempat memperbaikinya (mis. "/settings"). */
  link?: string;
}

export interface RunCount {
  label: string;
  created: number;
  updated: number;
  skipped: number;
}

export interface RunIssue {
  severity: IssueSeverity;
  where: string;
  message: string;
}

/** Ringkasan run untuk daftar riwayat (tanpa isu). */
export interface RunSummary {
  runId: string;
  step: SheetImportStep;
  mode: RunMode;
  update: boolean;
  outcome: RunOutcome;
  committed: boolean;
  writes: number;
  at: string;
  durationMs: number;
  issueCounts: { error: number; warning: number; info: number };
}

export interface RunView {
  runId: string;
  step: SheetImportStep;
  mode: RunMode;
  update: boolean;
  today: string;
  files: { name: string; sha256: string }[];
  outcome: RunOutcome;
  failure: string | null;
  committed: boolean;
  durationMs: number;
  counts: RunCount[];
  figures: Figure[];
  tables: FigureTable[];
  issueCounts: { error: number; warning: number; info: number };
  issues: RunIssue[];
  issuesTruncated: boolean;
  summary: string;
  writes: number;
  digest: string;
  canApply: boolean;
  blockers: Blocker[];
  reviewId: string | null;
  reviewExpiresAt: string | null;
  confirmPhrase: string | null;
  requiresOwner: boolean;
  requiresBackupNote: boolean;
  requiresFreshSession: boolean;
  warningCount: number;
  compare?: CompareView;
}

export interface FileView {
  id: string;
  name: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
  kinds: ExportKind[];
  tabs: { name: string; rows: number }[];
}

export interface StepView {
  step: SheetImportStep;
  label: string;
  weight: ImportWeight;
  required: boolean;
  source: {
    ok: boolean;
    missing: { kind: ExportKind; tab: string }[];
    ambiguous: string | null;
  };
  db: {
    present: { label: string; count: number }[];
    importedCount: number;
    lastApplyAt: string | null;
  };
  canOverwrite: boolean;
  prerequisitesNote: string | null;
  lastRun: RunSummary | null;
  blockers: Blocker[];
  notes: string[];
}

export interface ImportState {
  lock: { applyEnabled: boolean; openUntil: string | null; changedAt: string | null };
  session: null | {
    id: string;
    startedAt: string;
    idleExpiresAt: string;
    hardExpiresAt: string;
    files: FileView[];
    activeRun: null | { runId: string; step: SheetImportStep; mode: RunMode; startedAt: string };
    lastRuns: RunSummary[];
  };
  steps: StepView[];
  limits: { maxFileBytes: number; maxFiles: number; idleMinutes: number };
}

/** Badan POST /api/sheet-import/simulate. */
export interface SimulateRequest {
  step: SheetImportStep;
  update?: boolean;
  oltName?: string;
  from?: string;
  to?: string;
  today?: string;
}

/** Badan POST /api/sheet-import/apply. */
export interface ApplyRequest {
  reviewId: string;
  step: Exclude<SheetImportStep, "compare">;
  update: boolean;
  confirmPhrase?: string;
  /** Wajib untuk langkah keuangan dan mode timpa: `confirmed` harus true dan `note` 3 sampai 80 karakter (server memeriksa). */
  backup?: { confirmed: boolean; note: string };
  warningsAcknowledged?: number;
}

/** Badan PUT /api/sheet-import/lock dan jawabannya. */
export interface LockRequest {
  applyEnabled: boolean;
}
export type LockState = ImportState["lock"];

/** Jawaban POST /api/sheet-import/files (201): berkas yang baru dibaca dan keadaan terbaru menu. */
export interface UploadResponse {
  file: FileView;
  state: ImportState;
}

/**
 * Kontrak API menu Impor Data (semua di bawah /api/sheet-import; hanya owner dan super admin, lihat apps/api):
 *
 *   GET    /state                  -> ImportState
 *   POST   /files                  multipart, satu kolom `file` (.xlsx, maks 5 MB) -> 201 UploadResponse
 *   DELETE /files/:id              -> ImportState
 *   DELETE /session                -> ImportState (sesi dan semua laporannya dihapus dari memori server)
 *   POST   /session/extend         -> ImportState (menunda batas idle; batas keras 2 jam tidak berubah)
 *   POST   /simulate               SimulateRequest -> RunView (tidak menulis apa pun; reviewId bila bisa disimpan)
 *   POST   /apply                  ApplyRequest -> RunView (committed true bila tersimpan)
 *   GET    /runs/:id/report        berkas teks markdown (unduhan)
 *   PUT    /lock                   LockRequest -> LockState
 *
 * Galat selalu `{ error: string, code: SheetImportErrorCode }` (kecuali 400 validasi bentuk badan:
 * `{ error: "Data tidak valid", issues }`), status mengikuti SHEET_IMPORT_ERRORS.
 */
export const SHEET_IMPORT_API_BASE = "/api/sheet-import";
