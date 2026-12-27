/**
 * Model murni halaman Impor Data (diuji di vitest node, tanpa DOM): status tiap langkah, satu kalimat vonis di atas
 * halaman, alasan sebuah tombol nonaktif, dan terjemahan galat. Semua keputusan "apa yang harus dilakukan berikutnya"
 * ada di sini supaya komponen hanya menampilkan.
 *
 * Alasan bentuknya (R-31):
 * - Titik fokus halaman = satu kalimat vonis. Pemilik yang menekan tombol simpan harus tahu apa yang sedang
 *   disetujuinya, jadi vonis menyebut langkah, jumlah error dan peringatan, dan apa yang menghalangi simpan.
 * - Langkah "selesai" memakai daftar langkah wajib yang sama dengan Kesiapan Go-Live (READINESS_REQUIRED_IMPORTS) dan
 *   hitungan impor dari audit server, jadi impor lewat CLI ikut terhitung dan work order yang sah kosong tidak membuat
 *   vonis macet di langkah yang boleh dilewati.
 * - Angka dan batas tidak disalin dari server: semuanya dari katalog @omvi/core.
 */
import {
  BUSINESS_TIMEZONE,
  EXPORT_KIND_LABELS,
  formatDateId,
  formatRupiah,
  isLocalDate,
  READINESS_REQUIRED_IMPORTS,
  SHEET_IMPORT_CATALOG,
  SHEET_IMPORT_ERRORS,
  SHEET_IMPORT_WRITE_STEPS,
  type ExportKind,
  type FileView,
  type Figure,
  type ImportState,
  type RunMode,
  type RunOutcome,
  type RunSummary,
  type RunView,
  type SheetImportErrorCode,
  type SheetImportStep,
  type SimulateRequest,
  type StepView,
} from "@omvi/core";
import { ApiError } from "../../lib/api";
import type { StatusMeta } from "../../lib/status";

export type WriteStep = Exclude<SheetImportStep, "compare">;
export const WRITE_STEPS: readonly WriteStep[] = SHEET_IMPORT_WRITE_STEPS;

export const stepLabel = (step: SheetImportStep): string => SHEET_IMPORT_CATALOG[step].label;

// ---------------------------------------------------------------------------
// Format angka, ukuran, waktu (id-ID, WIB)

const NUMBER = new Intl.NumberFormat("id-ID");
const SECONDS = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });
const CLOCK = new Intl.DateTimeFormat("id-ID", { timeStyle: "short", timeZone: BUSINESS_TIMEZONE });

export const formatCount = (n: number): string => NUMBER.format(n);

/** "1,2 MB", "340 KB", "812 B". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${SECONDS.format(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${NUMBER.format(Math.round(bytes / 1024))} KB`;
  return `${NUMBER.format(bytes)} B`;
}

/** Jam di WIB, mis. "14.30". Kosong atau tidak terbaca menjadi "-". */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : CLOCK.format(d);
}

/** Lama run: "kurang dari 1 detik" atau "3,4 detik". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "-";
  if (ms < 1000) return "kurang dari 1 detik";
  return `${SECONDS.format(ms / 1000)} detik`;
}

/** Nilai angka penting siap tampil: uang dalam rupiah, hitungan dengan pemisah ribuan, tanggal "07 Des 2026". */
export function formatFigureValue(f: Figure): string {
  if (f.kind === "money" && typeof f.value === "number") return formatRupiah(f.value);
  if (f.kind === "count" && typeof f.value === "number") return NUMBER.format(f.value);
  if (f.kind === "date" && typeof f.value === "string" && isLocalDate(f.value)) return formatDateId(f.value);
  return String(f.value);
}

// ---------------------------------------------------------------------------
// Kunci penyimpanan

/** Kunci terbuka hanya bila server menyatakannya dan batas waktunya belum lewat (server sudah memeriksa, ini penjaga tambahan). */
export function lockIsOpen(lock: ImportState["lock"], now: number): boolean {
  if (!lock.applyEnabled || !lock.openUntil) return false;
  const until = Date.parse(lock.openUntil);
  return Number.isFinite(until) && until > now;
}

// ---------------------------------------------------------------------------
// Langkah: selesai, berikutnya, sumber

/** Langkah selesai bila sudah pernah diimpor (audit server, termasuk lewat CLI), atau langkah tidak wajib yang hasil terakhirnya "tidak ada perubahan". */
export function isStepDone(step: StepView): boolean {
  if (step.step === "compare") return false;
  if (step.db.importedCount > 0) return true;
  return !step.required && step.lastRun?.committed === true && step.lastRun.outcome === "tidak-ada-perubahan";
}

/** Langkah tidak wajib yang berkasnya belum ada: boleh dilewati. */
export function isStepSkippable(step: StepView): boolean {
  return step.step !== "compare" && !step.required && !step.source.ok && !isStepDone(step);
}

/** Langkah tulis pertama (berurutan) yang belum selesai dan tidak bisa dilewati; `treatDone` menganggap satu langkah baru saja tersimpan. */
export function nextStep(steps: readonly StepView[], treatDone?: SheetImportStep): StepView | null {
  for (const id of WRITE_STEPS) {
    const s = steps.find((x) => x.step === id);
    if (!s || id === treatDone) continue;
    if (isStepDone(s) || isStepSkippable(s)) continue;
    return s;
  }
  return null;
}

/** Semua langkah wajib (daftar yang sama dengan Kesiapan Go-Live) sudah selesai. */
export function allRequiredDone(steps: readonly StepView[], treatDone?: SheetImportStep): boolean {
  return READINESS_REQUIRED_IMPORTS.every((id) => {
    if (id === treatDone) return true;
    const s = steps.find((x) => x.step === id);
    return s !== undefined && isStepDone(s);
  });
}

/** "DB RK, DB ODP". */
export function missingTabsText(step: StepView): string {
  return [...new Set(step.source.missing.map((m) => m.tab))].join(", ");
}

export interface SourceRow {
  tab: string;
  kind: ExportKind;
  kindLabel: string;
  optional: boolean;
  present: boolean;
}

/** Tab yang dipakai langkah ini beserta ada atau belumnya (dari katalog dan daftar tab yang kurang dari server). */
export function sourceRows(view: StepView, files: readonly FileView[]): SourceRow[] {
  const rows: SourceRow[] = [];
  for (const source of SHEET_IMPORT_CATALOG[view.step].sources) {
    for (const tab of source.tabs) {
      const optional = source.optional === true;
      const present = optional
        ? files.some((f) => f.tabs.some((t) => t.name === tab))
        : !view.source.missing.some((m) => m.tab === tab && m.kind === source.kind);
      rows.push({ tab, kind: source.kind, kindLabel: EXPORT_KIND_LABELS[source.kind], optional, present });
    }
  }
  return rows;
}

/** Berkas yang mengisi satu sumber yang sama (lebih dari satu = ganda); dihitung dari katalog, sama dengan aturan server. */
export function ambiguousFiles(step: SheetImportStep, files: readonly FileView[]): FileView[] {
  const out = new Map<string, FileView>();
  for (const source of SHEET_IMPORT_CATALOG[step].sources) {
    const matches = files.filter((f) => source.tabs.every((t) => f.tabs.some((x) => x.name === t)));
    if (matches.length > 1) for (const f of matches) out.set(f.id, f);
  }
  return [...out.values()];
}

/** Prasyarat urutan yang belum terpenuhi (peringatan lunak: server menegakkan lewat isi database). */
const PREREQUISITES: Partial<Record<SheetImportStep, readonly WriteStep[]>> = {
  customers: ["topology"],
  leads: ["customers"],
  "work-orders": ["topology"],
  payments: ["customers"],
  cash: ["payments"],
  stock: ["customers"],
};

export function unmetPrerequisites(step: SheetImportStep, steps: readonly StepView[]): string[] {
  const out: string[] = [];
  for (const id of PREREQUISITES[step] ?? []) {
    const s = steps.find((x) => x.step === id);
    if (!s || isStepDone(s)) continue;
    // Data yang sudah ada di database (impor lama atau input manual) juga memenuhi prasyarat
    if (s.db.present.some((p) => p.count > 0)) continue;
    out.push(stepLabel(id));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Status tampilan

const meta = (label: string, family: StatusMeta["family"], glyph?: StatusMeta["glyph"]): StatusMeta => (glyph ? { label, family, glyph } : { label, family });

/** Simulasi yang bisa disimpan tetapi batas berlakunya sudah lewat. */
export function isReviewExpired(run: RunView, now: number): boolean {
  if (!run.reviewId || !run.reviewExpiresAt) return false;
  const until = Date.parse(run.reviewExpiresAt);
  return Number.isFinite(until) && until <= now;
}

/** Simulasi yang tidak menemukan apa pun untuk ditulis (tanpa error, tanpa penghalang). */
export function isNoChange(run: RunView): boolean {
  if (run.mode === "simpan") return run.committed && run.writes === 0;
  return run.step !== "compare" && !run.failure && run.writes === 0 && run.issueCounts.error === 0 && run.outcome !== "diblokir";
}

/** Tag status satu hasil run. */
export function runTag(run: RunView, now: number): StatusMeta {
  if (run.step === "compare") {
    if (run.outcome === "gagal" || run.failure) return meta("Gagal", "danger");
    return run.compare && run.compare.totalDiffs > 0 ? meta("Ada selisih", "warning") : meta("Tidak ada selisih", "success");
  }
  if (run.mode === "simpan") {
    if (run.committed) return run.writes > 0 ? meta("Tersimpan", "success") : meta("Tidak ada perubahan", "neutral");
    return run.outcome === "diblokir" ? meta("Diblokir", "danger") : meta("Gagal", "danger");
  }
  if (isReviewExpired(run, now)) return meta("Simulasi kedaluwarsa", "warning");
  switch (run.outcome as RunOutcome) {
    case "gagal":
      return meta("Gagal", "danger");
    case "diblokir":
      return meta("Diblokir", "danger");
    case "ada-error":
      return meta("Simulasi ada error", "danger");
    default:
      break;
  }
  if (run.writes === 0) return meta("Tidak ada perubahan", "neutral");
  if (run.blockers.length > 0) return meta("Belum bisa disimpan", "warning");
  return run.outcome === "ada-peringatan" ? meta("Simulasi ada peringatan", "warning") : meta("Simulasi bersih", "success");
}

export interface StepTagContext {
  result: RunView | null;
  running: boolean;
  ambiguous: boolean;
  now: number;
}

/** Tag status satu baris langkah. */
export function stepTag(step: StepView, ctx: StepTagContext): StatusMeta {
  if (ctx.running) return meta("Sedang berjalan", "info", "clock");
  if (ctx.result) return runTag(ctx.result, ctx.now);
  if (step.step !== "compare") {
    if (step.db.importedCount > 0) return meta("Sudah tersimpan", "success");
    if (isStepDone(step)) return meta("Tidak ada perubahan", "neutral");
  }
  if (ctx.ambiguous) return meta("Berkas ganda", "warning");
  if (!step.source.ok) return meta("Berkas belum lengkap", "neutral");
  return step.step === "compare" ? meta("Siap dibandingkan", "info") : meta("Siap disimulasikan", "info");
}

// ---------------------------------------------------------------------------
// Vonis

export interface Verdict {
  meta: StatusMeta;
  sentence: string;
}

export interface VerdictInput {
  state: ImportState;
  /** Hasil run terbaru yang masih tampil di layar (simulasi, simpan, atau perbandingan); null bila belum ada. */
  latest: RunView | null;
  now: number;
  /** Peran owner (bukan hanya super admin). */
  isOwner: boolean;
  /** Status server belum diketahui setelah galat jaringan saat simulasi atau simpan. */
  uncertain: boolean;
}

/** Penutup kalimat simulasi: apa yang masih menghalangi simpan (peran, kunci), atau "Siap disimpan.". */
function saveTail(run: RunView, lockOpen: boolean, isOwner: boolean): string {
  if (run.requiresOwner && !isOwner) return "Hanya owner yang bisa menyimpan langkah ini.";
  if (!lockOpen) return isOwner ? "Buka kunci penyimpanan untuk menyimpan." : "Minta owner membuka kunci penyimpanan.";
  return "";
}

function compareSentence(run: RunView): Verdict {
  if (run.outcome === "gagal" || run.failure || !run.compare) return { meta: meta("Gagal", "danger"), sentence: run.failure ?? "Bandingkan gagal. Tidak ada yang ditulis ke database." };
  const done = run.compare.sections.filter((s) => s.status === "dibandingkan");
  const skipped = run.compare.sections.filter((s) => s.status === "dilewati");
  const tail = skipped.length > 0 ? ` Bagian yang dilewati: ${skipped.map((s) => s.label).join(", ")}.` : "";
  if (run.compare.totalDiffs === 0) {
    return { meta: meta("Tidak ada selisih", "success"), sentence: `Bandingkan: tidak ada selisih pada ${done.length} bagian.${tail}` };
  }
  return { meta: meta("Ada selisih", "warning"), sentence: `Bandingkan: ada ${formatCount(run.compare.totalDiffs)} selisih. Jangan lanjut cutover sebelum dijelaskan.${tail}` };
}

function savedSentence(run: RunView, steps: readonly StepView[]): Verdict {
  const label = stepLabel(run.step);
  if (run.writes === 0) return { meta: meta("Tidak ada perubahan", "neutral"), sentence: `${label}: tidak ada perubahan yang perlu disimpan.` };
  const head = `${label} tersimpan, ${formatCount(run.writes)} baris ditulis.`;
  if (allRequiredDone(steps, run.step as WriteStep)) {
    return { meta: meta("Tersimpan", "success"), sentence: `${head} Semua langkah wajib sudah tersimpan. Jalankan Bandingkan sebelum cutover.` };
  }
  const next = nextStep(steps, run.step);
  return { meta: meta("Tersimpan", "success"), sentence: next ? `${head} Berikutnya: ${next.label}.` : `${head} Jalankan Bandingkan sebelum cutover.` };
}

function simulationSentence(run: RunView, lockOpen: boolean, isOwner: boolean, now: number): Verdict {
  const label = stepLabel(run.step);
  if (run.failure && (run.outcome === "gagal" || run.outcome === "diblokir")) {
    return { meta: runTag(run, now), sentence: run.outcome === "diblokir" ? `Simulasi ${label} diblokir oleh isi database. Tidak ada yang disimpan.` : run.failure };
  }
  if (isReviewExpired(run, now)) return { meta: meta("Kedaluwarsa", "warning"), sentence: `Simulasi ${label} sudah kedaluwarsa. Simulasikan lagi sebelum menyimpan.` };
  if (run.outcome === "diblokir") return { meta: meta("Diblokir", "danger"), sentence: `Simulasi ${label} diblokir oleh isi database. Tidak ada yang disimpan.` };
  if (run.issueCounts.error > 0) {
    return { meta: meta("Ada error", "danger"), sentence: `Simulasi ${label} menemukan ${formatCount(run.issueCounts.error)} error. Tidak ada yang disimpan.` };
  }
  if (run.writes === 0) {
    return { meta: meta("Tidak ada perubahan", "neutral"), sentence: `Simulasi ${label} tidak menemukan perubahan. Tidak ada yang perlu disimpan.` };
  }
  if (run.blockers.length > 0) {
    return { meta: meta("Belum bisa disimpan", "warning"), sentence: `Simulasi ${label} tidak menemukan error, tetapi belum bisa disimpan. ${run.blockers[0]!.message}` };
  }
  const tail = saveTail(run, lockOpen, isOwner);
  if (run.issueCounts.warning > 0) {
    return {
      meta: meta("Perlu dibaca", "warning"),
      sentence: `Simulasi ${label} tidak menemukan error. ${formatCount(run.issueCounts.warning)} peringatan perlu dibaca sebelum disimpan.${tail ? ` ${tail}` : ""}`,
    };
  }
  return {
    meta: meta(tail ? "Bersih" : "Siap disimpan", "success"),
    sentence: `Simulasi ${label} tidak menemukan error dan tidak ada peringatan.${tail ? ` ${tail}` : " Siap disimpan."}`,
  };
}

/** Satu kalimat vonis halaman (titik fokus). */
export function importVerdict(input: VerdictInput): Verdict {
  const { state, latest, now, isOwner } = input;
  const lockOpen = lockIsOpen(state.lock, now);
  if (!state.session) {
    return latest
      ? { meta: meta("Sesi berakhir", "warning"), sentence: "Sesi berkas berakhir. Unggah berkas lagi." }
      : { meta: meta("Berikutnya", "info"), sentence: "Langkah berikutnya: unggah berkas export." };
  }
  if (input.uncertain) return { meta: meta("Mengecek", "info", "clock"), sentence: "Hasil belum diketahui. Mengecek status impor di server." };
  const active = state.session.activeRun;
  if (active) {
    return { meta: meta("Sedang berjalan", "info", "clock"), sentence: `Menjalankan ${active.mode === "simpan" ? "penyimpanan" : "simulasi"} ${stepLabel(active.step)}. Tunggu sampai selesai.` };
  }
  if (latest) {
    if (latest.step === "compare") return compareSentence(latest);
    if (latest.mode === "simpan") {
      if (latest.committed) return savedSentence(latest, state.steps);
      return {
        meta: runTag(latest, now),
        sentence: latest.outcome === "diblokir" ? `Penyimpanan ${stepLabel(latest.step)} diblokir oleh isi database. Tidak ada yang disimpan.` : (latest.failure ?? `Penyimpanan ${stepLabel(latest.step)} gagal. Tidak ada yang disimpan.`),
      };
    }
    return simulationSentence(latest, lockOpen, isOwner, now);
  }
  if (state.session.files.length === 0) return { meta: meta("Berikutnya", "info"), sentence: "Langkah berikutnya: unggah berkas export." };
  const next = nextStep(state.steps);
  if (!next) return { meta: meta("Selesai", "success"), sentence: "Semua langkah wajib sudah tersimpan. Jalankan Bandingkan sebelum cutover." };
  if (!next.source.ok) {
    const tabs = missingTabsText(next);
    return { meta: meta("Berikutnya", "info"), sentence: `Langkah berikutnya: lengkapi berkas untuk ${next.label}.${tabs ? ` Tab yang belum ada: ${tabs}.` : ""}` };
  }
  return { meta: meta("Berikutnya", "info"), sentence: `Langkah berikutnya: simulasikan ${next.label}.` };
}

// ---------------------------------------------------------------------------
// Tombol simulasi dan simpan: apakah boleh, dan bila tidak, mengapa

export interface StepOptions {
  oltName: string;
  overwrite: boolean;
}

export interface CompareOptions {
  from: string;
  to: string;
  today: string;
}

export const DEFAULT_STEP_OPTIONS: StepOptions = { oltName: "", overwrite: false };
export const DEFAULT_COMPARE_OPTIONS: CompareOptions = { from: "", to: "", today: "" };

/** Badan POST /simulate: hanya pilihan yang diizinkan katalog untuk langkah itu (server menolak kolom lain). */
export function simulateBody(step: SheetImportStep, o: StepOptions, c: CompareOptions): SimulateRequest {
  if (step === "compare") {
    return { step, ...(c.from ? { from: c.from } : {}), ...(c.to ? { to: c.to } : {}), ...(c.today ? { today: c.today } : {}) };
  }
  const name = o.oltName.trim();
  return {
    step,
    ...(step === "topology" && name ? { oltName: name } : {}),
    ...(SHEET_IMPORT_CATALOG[step].canOverwrite && o.overwrite ? { update: true } : {}),
  };
}

/** Alasan tombol "Simulasikan" nonaktif; null bila boleh. */
export function simulateBlockReason(view: StepView, ctx: { files: readonly FileView[]; busy: boolean; uncertain: boolean; compare?: CompareOptions }): string | null {
  if (ctx.files.length === 0) return "Belum ada berkas. Unggah berkas export dulu.";
  if (ctx.uncertain) return "Menunggu status dari server.";
  if (ctx.busy) return "Impor lain sedang berjalan. Tunggu sampai selesai.";
  if (view.source.ambiguous) return "Ada dua berkas untuk satu jenis export. Hapus salah satunya.";
  if (!view.source.ok) {
    if (view.step === "compare") return "Belum ada export yang bisa dibandingkan. Unggah export pelanggan, pembayaran, kas, atau stok.";
    const tabs = missingTabsText(view);
    return `Berkas belum lengkap.${tabs ? ` Tab yang belum ada: ${tabs}.` : ""}`;
  }
  if (view.step === "compare" && ctx.compare && ctx.compare.from && ctx.compare.to && ctx.compare.from > ctx.compare.to) {
    return "Tanggal Dari harus sebelum atau sama dengan Sampai.";
  }
  return null;
}

export interface SaveContext {
  lockOpen: boolean;
  isOwner: boolean;
  busy: boolean;
  uncertain: boolean;
  now: number;
  /** Simulasi ini sudah dipakai atau ditolak server sehingga tidak berlaku lagi. */
  spent: boolean;
}

/** Alasan (terlihat) tombol "Simpan" nonaktif untuk satu simulasi; daftar kosong berarti boleh disimpan. */
export function saveBlockReasons(run: RunView, ctx: SaveContext): string[] {
  const out: string[] = [];
  if (run.mode !== "simulasi" || run.step === "compare") return out;
  if (run.issueCounts.error > 0) out.push(`Ada ${formatCount(run.issueCounts.error)} error.`);
  if (run.outcome === "diblokir") out.push("Simulasi diblokir oleh isi database.");
  for (const b of run.blockers) out.push(b.message);
  if (run.issueCounts.error === 0 && run.outcome !== "diblokir" && run.blockers.length === 0 && run.writes === 0 && !run.failure) out.push("Tidak ada perubahan untuk disimpan.");
  if (run.failure && run.outcome === "gagal") out.push("Simulasi gagal.");
  if (run.requiresOwner && !ctx.isOwner) out.push("Hanya owner yang bisa menyimpan langkah ini.");
  if (!ctx.lockOpen) out.push("Penyimpanan dikunci.");
  if (ctx.spent) out.push("Simulasi ini sudah tidak berlaku. Simulasikan lagi.");
  else if (isReviewExpired(run, ctx.now)) out.push("Simulasi sudah kedaluwarsa. Simulasikan lagi.");
  if (ctx.uncertain) out.push("Menunggu status dari server.");
  else if (ctx.busy) out.push("Impor lain sedang berjalan.");
  if (out.length === 0 && !run.canApply) out.push("Simulasi ini tidak bisa disimpan.");
  if (out.length === 0 && !run.reviewId) out.push("Simulasikan lagi untuk mendapatkan izin simpan.");
  return out;
}

// ---------------------------------------------------------------------------
// Galat

/** Kode galat yang membuat simulasi tidak berlaku lagi (server membuang atau menghabiskannya); sisanya boleh dicoba lagi. */
const KEEPS_REVIEW: ReadonlySet<string> = new Set<SheetImportErrorCode>([
  "busy",
  "lock_closed",
  "pppoe_password_required",
  "phrase_mismatch",
  "backup_required",
  "warnings_not_acknowledged",
  "owner_only",
  "reauth_required",
  "rate_limited",
  "update_not_allowed",
]);

export function errorSpendsReview(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  if (!e.code) return e.status >= 500;
  return !KEEPS_REVIEW.has(e.code);
}

/** Server tidak menjawab (jaringan putus, proxy kehabisan waktu): hasil run belum diketahui, jangan tawarkan simpan lagi. */
export function isOutcomeUnknown(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  if (!(e instanceof ApiError)) return false;
  if (e.code) return false;
  return e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
}

/** Pemeriksaan sebelum berkas dikirim (hemat unggahan); server tetap memeriksa isinya. Null bila boleh dikirim. */
export function precheckUpload(file: { name: string; size: number }, maxFileBytes: number): string | null {
  if (!/\.xlsx$/i.test(file.name)) return SHEET_IMPORT_ERRORS.not_xlsx.message;
  if (file.size === 0) return "Berkas kosong.";
  if (file.size > maxFileBytes) return `Berkas terlalu besar (${formatBytes(file.size)}). Batas ${formatBytes(maxFileBytes)} per berkas.`;
  return null;
}

/** Run yang hasilnya belum diketahui: langkah, mode, id run yang sudah ada sebelum permintaan dikirim, dan saat jawaban hilang. */
export interface UncertainRun {
  step: SheetImportStep;
  mode: RunMode;
  knownRunIds: readonly string[];
  /** Jam peramban (ms) saat jawaban dinyatakan hilang. Hanya status yang diambil sesudahnya boleh menentukan nasib run. */
  since: number;
}

export type UncertainResolution = { kind: "pending" } | { kind: "found"; run: RunSummary } | { kind: "none" };

/**
 * Setelah jawaban hilang (jaringan putus, proxy kehabisan waktu), status server menentukan nasibnya: masih berjalan
 * (tunggu), sudah tercatat (run baru di daftar run sesi, dikenali dari id yang belum ada tadi), atau tidak ada jejak.
 * Id dipakai, bukan jam, supaya selisih jam antara peramban dan server tidak menipu.
 *
 * `stateFetchedAt` (jam peramban saat status diambil) wajib sesudah `u.since`: status yang sudah ada sebelum jawaban
 * hilang belum memuat run itu, dan membacanya sebagai "tidak ada jejak" akan menyatakan "tidak tersimpan" untuk
 * penyimpanan yang sebenarnya selesai.
 */
export function resolveUncertain(state: ImportState, u: UncertainRun, stateFetchedAt: number): UncertainResolution {
  if (stateFetchedAt < u.since) return { kind: "pending" };
  const session = state.session;
  if (!session) return { kind: "none" };
  if (session.activeRun) return { kind: "pending" };
  const hit = session.lastRuns.find((r) => r.step === u.step && r.mode === u.mode && !u.knownRunIds.includes(r.runId));
  return hit ? { kind: "found", run: hit } : { kind: "none" };
}

/** Pesan galat berbahasa Indonesia; jawaban proxy tanpa isi JSON (413, 502, 504) dipetakan ke kalimat yang bisa ditindaklanjuti. */
export function importErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code && e.code in SHEET_IMPORT_ERRORS) return e.message;
    if (!e.code) {
      if (e.status === 413) return "Berkas atau permintaan terlalu besar untuk server. Batas aplikasi 5 MB per berkas; bila berkas lebih kecil, minta pelaksana teknis memeriksa batas ukuran di proxy.";
      if (e.status === 502 || e.status === 503 || e.status === 504) return "Server tidak menjawab tepat waktu. Hasilnya belum diketahui.";
    }
    return e.detail;
  }
  if (e instanceof TypeError) return "Tidak dapat menghubungi server. Periksa koneksi internet lalu coba lagi.";
  return e instanceof Error ? e.message : "Terjadi kesalahan";
}

/** Kode galat dari ApiError, bila ada. */
export const errorCodeOf = (e: unknown): string | undefined => (e instanceof ApiError ? e.code : undefined);

// ---------------------------------------------------------------------------
// Kutipan dari hasil

/** Hasil punya laporan markdown yang bisa diunduh (galat bentuk berkas tidak punya laporan). */
export function hasReport(run: RunView): boolean {
  return run.counts.length > 0 || run.tables.length > 0 || run.figures.length > 0 || run.compare !== undefined;
}

/** Ada akun kas yang totalnya tidak cocok (pustaka memblokir penyimpanan dalam keadaan ini). */
export function hasAccountMismatch(run: RunView): boolean {
  return run.tables.some((t) => t.rows.some((r) => r.tone === "danger")) || run.figures.some((f) => f.tone === "danger");
}

/** Jumlah data baru dan diperbarui dari semua entitas. */
export function totalsOf(run: RunView): { created: number; updated: number } {
  return run.counts.reduce((acc, c) => ({ created: acc.created + c.created, updated: acc.updated + c.updated }), { created: 0, updated: 0 });
}
