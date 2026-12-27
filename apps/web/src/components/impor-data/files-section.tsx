/**
 * Berkas sesi impor: pilih berkas, antrean unggah, daftar berkas yang sudah dikenali, dan sesi (batas waktu, perpanjang,
 * hapus semua). Hanya menampilkan; unggah dan hapus dijalankan halaman.
 *
 * Alasan (R-31):
 * - Berkas dikenali dari nama tab, bukan nama berkas, jadi baris berkas menyebut "Dikenali sebagai ..." dan tab yang
 *   ditemukan. Itu jawaban untuk pertanyaan pertama owner: "apakah berkas ini yang benar?".
 * - Hanya satu kumpulan tombol hapus (di sini). Berkas ganda ditandai di baris ini, tidak digandakan di langkah.
 * - Input berkas disembunyikan dan dibuka lewat tombol asli, supaya bisa difokus, dibaca pembaca layar, dan 44px di layar sentuh.
 */
import { Trash2, Upload } from "lucide-react";
import { useRef } from "react";
import { EXPORT_KIND_LABELS, type FileView, type ImportState } from "@omvi/core";
import { formatBytes, formatClock, formatCount } from "../../routes/impor-data/model";
import { Button, DeviceNotice, EmptyState, StatusTag } from "../ui";

/** Satu berkas di antrean unggah (diunggah satu per satu, berurutan). */
export interface UploadItem {
  id: number;
  name: string;
  status: "menunggu" | "mengunggah" | "ditolak";
  message?: string;
}

export interface FilesSectionProps {
  state: ImportState;
  uploads: readonly UploadItem[];
  uploading: boolean;
  /** Ada run yang berjalan: berkas tidak boleh diubah. */
  busy: boolean;
  /** Berkas yang mengisi satu sumber yang sama dengan berkas lain. */
  ambiguousIds: ReadonlySet<string>;
  pending: { extend: boolean; deleteAll: boolean; deleteId: string | null };
  error: string | null;
  onPick: (files: File[]) => void;
  onDismissUpload: (id: number) => void;
  onDeleteFile: (file: FileView) => void;
  onExtend: () => void;
  onDeleteAll: () => void;
}

const UPLOAD_LABEL: Record<UploadItem["status"], string> = {
  menunggu: "Menunggu giliran",
  mengunggah: "Mengunggah dan membaca",
  ditolak: "Ditolak",
};

function FileRow({ file, ambiguous, busy, deleting, onDelete }: { file: FileView; ambiguous: boolean; busy: boolean; deleting: boolean; onDelete: () => void }) {
  return (
    <li className="py-3" data-testid="berkas">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-ink">
            <span className="[overflow-wrap:anywhere]">{file.name}</span>
            {ambiguous && <StatusTag meta={{ label: "Berkas ganda", family: "warning" }} />}
          </p>
          <p className="mt-0.5 text-sm text-ink-muted">
            {formatBytes(file.sizeBytes)}. {file.kinds.length > 0 ? `Dikenali sebagai ${file.kinds.map((k) => EXPORT_KIND_LABELS[k]).join(", ")}.` : "Tidak ada tab yang dipakai impor."}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onDelete} loading={deleting} disabled={busy} aria-label={`Hapus ${file.name}`}>
          <Trash2 className="size-4" aria-hidden /> Hapus
        </Button>
      </div>
      <details className="mt-1">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm text-ink-soft hover:text-ink">Tab di berkas ini ({formatCount(file.tabs.length)})</summary>
        <ul className="mb-1 grid gap-x-6 gap-y-1 text-sm text-ink sm:grid-cols-2 lg:grid-cols-3">
          {file.tabs.map((t) => (
            <li key={t.name} className="flex justify-between gap-3 border-b border-outline py-1 [overflow-wrap:anywhere]">
              <span>{t.name}</span>
              <span className="shrink-0 text-ink-muted tabular-nums">{formatCount(t.rows)} baris</span>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

export function FilesSection({ state, uploads, uploading, busy, ambiguousIds, pending, error, onPick, onDismissUpload, onDeleteFile, onExtend, onDeleteAll }: FilesSectionProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const session = state.session;
  const files = session?.files ?? [];
  const full = files.length >= state.limits.maxFiles;
  const maxMb = Math.round(state.limits.maxFileBytes / (1024 * 1024));
  const pickBlocked = uploading ? "Sedang mengunggah." : full ? `Sudah ${state.limits.maxFiles} berkas, batas sesi. Hapus salah satu dulu.` : busy ? "Impor sedang berjalan. Tunggu sampai selesai." : null;
  return (
    <section aria-labelledby="impor-berkas" className="space-y-4" data-testid="bagian-berkas">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 id="impor-berkas" className="text-base font-semibold text-ink">
            1. Berkas export
          </h2>
          <p className="mt-0.5 max-w-prose text-sm text-ink-muted">
            Pilih berkas .xlsx hasil export spreadsheet lama (maksimal {state.limits.maxFiles} berkas, {maxMb} MB per berkas). Berkas dikenali dari nama tab di dalamnya, bukan dari nama berkas.
          </p>
        </div>
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <input
            ref={inputRef}
            type="file"
            hidden
            multiple
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            data-testid="input-berkas"
            onChange={(e) => {
              const picked = Array.from(e.currentTarget.files ?? []);
              // Kosongkan agar memilih berkas yang sama sekali lagi tetap memicu perubahan
              e.currentTarget.value = "";
              if (picked.length > 0) onPick(picked);
            }}
          />
          <Button variant="outline" loading={uploading} disabled={pickBlocked !== null && !uploading} onClick={() => inputRef.current?.click()} aria-describedby={pickBlocked ? "impor-pilih-alasan" : undefined}>
            <Upload className="size-4" aria-hidden /> Pilih berkas .xlsx
          </Button>
          {pickBlocked && !uploading && (
            <p id="impor-pilih-alasan" className="text-sm text-ink-muted">
              {pickBlocked}
            </p>
          )}
        </div>
      </div>

      {uploads.length > 0 && (
        <ul className="divide-y divide-outline rounded-control border border-outline" aria-label="Antrean unggah">
          {uploads.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <div className="min-w-0">
                <span className="font-medium text-ink [overflow-wrap:anywhere]">{u.name}</span>
                <span className="ml-2 text-ink-muted">{UPLOAD_LABEL[u.status]}</span>
                {u.message && <p className="mt-0.5 text-danger [overflow-wrap:anywhere]">{u.message}</p>}
              </div>
              {u.status === "ditolak" && (
                <Button variant="ghost" size="sm" onClick={() => onDismissUpload(u.id)} aria-label={`Tutup pesan untuk ${u.name}`}>
                  Tutup
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <DeviceNotice tone="danger" role="alert">
          {error}
        </DeviceNotice>
      )}

      {files.length === 0 ? (
        uploads.length === 0 && (
          <EmptyState title="Belum ada berkas">
            Pilih export DAS INPUT PELANGGAN, DATABASE ALL, LOG UANG WIFI, atau STOCK BARANG. Bagian lain halaman ini aktif setelah berkasnya ada.
          </EmptyState>
        )
      ) : (
        <ul className="divide-y divide-outline border-y border-outline" aria-label="Berkas di sesi ini">
          {files.map((f) => (
            <FileRow key={f.id} file={f} ambiguous={ambiguousIds.has(f.id)} busy={busy} deleting={pending.deleteId === f.id} onDelete={() => onDeleteFile(f)} />
          ))}
        </ul>
      )}

      {session && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <p className="max-w-prose text-sm text-ink-muted" data-testid="catatan-sesi">
            Berkas hanya ada di memori server dan dibuang setelah {state.limits.idleMinutes} menit tanpa aktivitas. Sesi berakhir pukul {formatClock(session.idleExpiresAt)}, paling lambat pukul {formatClock(session.hardExpiresAt)}.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" loading={pending.extend} onClick={onExtend}>
              Perpanjang sesi
            </Button>
            <Button variant="outline" size="sm" loading={pending.deleteAll} disabled={busy} onClick={onDeleteAll}>
              Hapus semua berkas
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
