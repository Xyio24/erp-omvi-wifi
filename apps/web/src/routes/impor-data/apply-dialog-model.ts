/**
 * Model murni dialog "Simpan ke database": apa yang wajib diisi untuk tiap tingkat konfirmasi, kapan tombol simpan
 * boleh ditekan, dan badan permintaan yang dikirim. Aturannya mengikuti pemeriksaan server (runner.ts di API):
 * server tetap yang memutuskan, dialog hanya mencegah percobaan yang pasti ditolak.
 *
 * Tingkat (dari katalog @omvi/core):
 * - standar: topologi, pelanggan, lead, work order. Pengakuan cadangan (sekali per sesi) dan pengakuan jumlah peringatan.
 * - keuangan: pembayaran, kas, stok. Ditambah frasa ketik berisi jumlah dan catatan cadangan tiap kali (keputusan owner #37).
 * - timpa: mode update untuk topologi dan lead. Aturan sama dengan keuangan, dengan frasa TIMPA.
 */
import { confirmTier, normalizePhrase, SHEET_IMPORT_LIMITS, type ApplyRequest, type ConfirmTier, type Figure, type FigureTable, type RunView, type SheetImportStep } from "@omvi/core";
import { hasAccountMismatch, type WriteStep } from "./model";

export interface ApplyForm {
  /** Kotak "Saya sudah membaca N peringatan". */
  warningsAck: boolean;
  /** Kotak "Cadangan database sudah dibuat". */
  backupConfirmed: boolean;
  /** Catatan cadangan (dibuat oleh siapa dan jam berapa); wajib hanya untuk tingkat keuangan dan timpa. */
  backupNote: string;
  /** Isi kolom frasa konfirmasi. */
  phrase: string;
}

export const EMPTY_APPLY_FORM: ApplyForm = { warningsAck: false, backupConfirmed: false, backupNote: "", phrase: "" };

export interface ApplyRequirements {
  tier: ConfirmTier;
  /** Frasa yang harus diketik (dari server, sudah berisi jumlah); null untuk tingkat standar. */
  phrase: string | null;
  needsBackupNote: boolean;
  needsWarningAck: boolean;
}

export function applyRequirements(run: RunView): ApplyRequirements {
  return {
    tier: confirmTier(run.step, run.update),
    phrase: run.confirmPhrase,
    needsBackupNote: run.requiresBackupNote,
    needsWarningAck: run.warningCount > 0,
  };
}

/** Panjang catatan cadangan yang sah (setelah spasi ujung dibuang). */
export function backupNoteValid(note: string): boolean {
  const n = note.trim().length;
  return n >= SHEET_IMPORT_LIMITS.backupNoteMin && n <= SHEET_IMPORT_LIMITS.backupNoteMax;
}

/** Perbandingan frasa sama dengan server: spasi ujung dibuang, spasi ganda jadi satu, huruf besar kecil tidak dibedakan. */
export function phraseMatches(typed: string, expected: string | null): boolean {
  return expected !== null && normalizePhrase(typed) === normalizePhrase(expected);
}

/** Hal yang masih kurang sebelum tombol simpan aktif (kosong = boleh). Dipakai sebagai teks bantu di bawah tombol. */
export function applyBlockers(run: RunView, form: ApplyForm): string[] {
  const req = applyRequirements(run);
  const out: string[] = [];
  if (!run.reviewId) out.push("Simulasi ini tidak punya izin simpan. Simulasikan lagi.");
  if (hasAccountMismatch(run)) out.push("Ada total yang tidak cocok. Perbaiki sumbernya, lalu simulasikan lagi.");
  if (!form.backupConfirmed) out.push("Centang bahwa cadangan database sudah dibuat.");
  if (req.needsBackupNote && !backupNoteValid(form.backupNote)) out.push(`Isi catatan cadangan (${SHEET_IMPORT_LIMITS.backupNoteMin} sampai ${SHEET_IMPORT_LIMITS.backupNoteMax} karakter).`);
  if (req.needsWarningAck && !form.warningsAck) out.push("Centang bahwa semua peringatan sudah dibaca.");
  if (req.phrase !== null && !phraseMatches(form.phrase, req.phrase)) out.push("Ketik frasa konfirmasi persis seperti yang tertulis.");
  return out;
}

export const canSubmitApply = (run: RunView, form: ApplyForm): boolean => applyBlockers(run, form).length === 0;

/** Badan POST /apply. Hanya dipanggil setelah canSubmitApply. */
export function buildApplyRequest(run: RunView, form: ApplyForm): ApplyRequest {
  const req = applyRequirements(run);
  return {
    reviewId: run.reviewId ?? "",
    step: run.step as WriteStep,
    update: run.update,
    ...(req.phrase !== null ? { confirmPhrase: form.phrase.trim() } : {}),
    backup: { confirmed: form.backupConfirmed, note: form.backupNote.trim() },
    ...(req.needsWarningAck ? { warningsAcknowledged: run.warningCount } : {}),
  };
}

/** Angka yang harus terlihat saat menyetujui: semua angka uang, ditambah angka bernada peringatan atau bahaya (mis. baris yang dilewati). */
export function approvalFigures(run: RunView): Figure[] {
  return run.figures.filter((f) => f.kind === "money" || f.tone === "warning" || f.tone === "danger");
}

/** Tabel yang ikut tampil di dialog (mis. total per akun kas, COCOK atau TIDAK COCOK). */
export function approvalTables(run: RunView): FigureTable[] {
  return run.tables;
}

/** Kolom yang ditimpa mode timpa, ditulis statis karena tidak dikirim server. Null bila langkah tidak punya mode timpa. */
export function overwriteSummary(step: SheetImportStep): string | null {
  if (step === "topology") return "Isi area, RK, dan ODP yang sudah ada (nama, lokasi, penanggung jawab, catatan kabel, dan redaman port) diganti dengan isi spreadsheet.";
  if (step === "leads") return "Isi lead yang sudah ada (nama, telepon, alamat, lokasi, paket, jadwal pasang, cashback, dan status) diganti dengan isi spreadsheet. Status final (jadi pelanggan, ditolak, dibatalkan) tidak diturunkan.";
  return null;
}
