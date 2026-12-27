/**
 * Dialog "Simpan ke database". Tiga tingkat konfirmasi (aturan di routes/impor-data/apply-dialog-model.ts, diturunkan
 * dari katalog @omvi/core, jadi sama dengan server):
 * - standar: topologi, pelanggan, lead, work order. Pengakuan cadangan dan pengakuan jumlah peringatan.
 * - keuangan: pembayaran, kas, stok. Angka rupiah dan total per akun tampil di dialog, catatan cadangan tiap kali,
 *   dan frasa ketik berisi jumlah baris.
 * - timpa: mode timpa topologi dan lead. Aturan keuangan, dengan ringkasan apa yang diganti.
 *
 * Alasan (R-31): konfirmasi keuangan memaksa mata ke angka dan jumlah (frasa berisi jumlah baris) supaya persetujuan
 * bukan refleks menekan tombol. Tombol simpan nonaktif selalu disertai daftar "yang masih kurang", dirujuk
 * aria-describedby. Hanya satu tombol terisi di dialog (simpan); tingkat keuangan dan timpa berwarna bahaya karena
 * menulis angka uang atau menimpa data.
 */
import { useId, useState } from "react";
import type { RunView } from "@omvi/core";
import {
  applyBlockers,
  applyRequirements,
  approvalFigures,
  approvalTables,
  backupNoteValid,
  EMPTY_APPLY_FORM,
  overwriteSummary,
  phraseMatches,
  type ApplyForm,
} from "../../routes/impor-data/apply-dialog-model";
import { formatCount, stepLabel, totalsOf } from "../../routes/impor-data/model";
import { Button, Checkbox, DeviceNotice, Dialog, Field, Input } from "../ui";
import { FigureList, FigureTableView } from "./result-panel";

export interface ApplyDialogProps {
  run: RunView;
  /** Pengakuan cadangan sudah diberikan di sesi ini (hanya berlaku untuk tingkat standar). */
  rememberedBackup: boolean;
  pending: boolean;
  error: string | null;
  onSubmit: (form: ApplyForm) => void;
  onClose: () => void;
}

/** Teks tombol simpan per tingkat. */
export function applyButtonLabel(run: RunView): string {
  const req = applyRequirements(run);
  if (req.tier === "timpa") return `Timpa ${formatCount(totalsOf(run).updated || run.writes)} data`;
  if (req.tier === "keuangan") return `Simpan ${stepLabel(run.step)} ke database`;
  return "Simpan ke database";
}

export function ApplyDialog({ run, rememberedBackup, pending, error, onSubmit, onClose }: ApplyDialogProps) {
  const req = applyRequirements(run);
  const [form, setForm] = useState<ApplyForm>({ ...EMPTY_APPLY_FORM, backupConfirmed: req.tier === "standar" && rememberedBackup });
  const formId = useId();
  const blockers = applyBlockers(run, form);
  const blockersId = `${formId}-kurang`;
  const label = stepLabel(run.step);
  const totals = totalsOf(run);
  const created = run.counts.filter((c) => c.created > 0).map((c) => `${c.label} ${formatCount(c.created)}`);
  const updated = run.counts.filter((c) => c.updated > 0).map((c) => `${c.label} ${formatCount(c.updated)}`);
  const figures = approvalFigures(run);
  const tables = approvalTables(run);
  const overwrite = overwriteSummary(run.step);
  const danger = req.tier !== "standar";
  const noteTouched = form.backupNote.length > 0 && !backupNoteValid(form.backupNote);
  const phraseTouched = form.phrase.length > 0 && !phraseMatches(form.phrase, req.phrase);
  // Isian pertama yang bisa diisi mendapat fokus awal (showModal memfokus tombol Tutup bila tidak ditandai)
  const firstIsWarnings = req.needsWarningAck;

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={req.tier === "timpa" ? `Timpa ${label}` : `Simpan ${label}`}
      description="Periksa angka berikut. Tidak ada yang tertulis ke database sebelum tombol simpan ditekan."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" form={formId} variant={danger ? "danger" : "primary"} loading={pending} disabled={blockers.length > 0} aria-describedby={blockers.length > 0 ? blockersId : undefined}>
            {applyButtonLabel(run)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (blockers.length === 0 && !pending) onSubmit(form);
        }}
      >
        {error && (
          <DeviceNotice tone="danger" role="alert">
            {error}
          </DeviceNotice>
        )}

        <p className="text-sm text-ink" data-testid="ringkasan-simpan">
          {formatCount(run.writes)} baris akan ditulis ke {label}.{created.length > 0 && ` Dibuat: ${created.join(", ")}.`}
          {updated.length > 0 && ` Diperbarui: ${updated.join(", ")}.`}
        </p>

        {req.tier === "keuangan" && <DeviceNotice tone="danger">Langkah ini mengubah angka keuangan atau stok. Baca angka dan tabel di bawah sebelum menyimpan.</DeviceNotice>}
        {req.tier === "timpa" && (
          <DeviceNotice tone="warning">
            Mode timpa aktif: nilai dari spreadsheet menimpa data yang sudah ada ({formatCount(totals.updated)} data akan berubah). {overwrite}
          </DeviceNotice>
        )}

        {figures.length > 0 && <FigureList figures={figures} />}
        {tables.map((t) => (
          <FigureTableView key={t.title} table={t} />
        ))}

        <fieldset className="flex flex-col items-start gap-3 border-t border-outline pt-4">
          <legend className="sr-only">Konfirmasi sebelum menyimpan</legend>
          {req.needsWarningAck && (
            <Checkbox
              label={`Saya sudah membaca ${formatCount(run.warningCount)} peringatan`}
              checked={form.warningsAck}
              onChange={(e) => setForm((f) => ({ ...f, warningsAck: e.target.checked }))}
              data-autofocus
            />
          )}
          <Checkbox
            label="Cadangan database sudah dibuat"
            checked={form.backupConfirmed}
            onChange={(e) => setForm((f) => ({ ...f, backupConfirmed: e.target.checked }))}
            {...(firstIsWarnings ? {} : { "data-autofocus": true })}
          />
          {req.needsBackupNote && (
            <Field className="w-full" label="Catatan cadangan" hint="Tulis siapa yang membuat cadangan dan jam berapa (3 sampai 80 karakter)." error={noteTouched ? "Catatan harus 3 sampai 80 karakter." : undefined}>
              {(id, d) => (
                <Input id={id} aria-describedby={d} aria-invalid={noteTouched || undefined} value={form.backupNote} maxLength={80} autoComplete="off" onChange={(e) => setForm((f) => ({ ...f, backupNote: e.target.value }))} />
              )}
            </Field>
          )}
          {req.phrase !== null && (
            <Field
              className="w-full"
              label={
                <>
                  Ketik <span className="rounded-chip bg-surface-sunken px-1.5 py-0.5 font-mono text-[0.8125rem] font-semibold">{req.phrase}</span> untuk melanjutkan
                </>
              }
              hint="Huruf besar dan kecil tidak dibedakan."
              error={phraseTouched ? "Frasa belum sama." : undefined}
            >
              {(id, d) => (
                <Input
                  id={id}
                  aria-describedby={d}
                  aria-invalid={phraseTouched || undefined}
                  value={form.phrase}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  onChange={(e) => setForm((f) => ({ ...f, phrase: e.target.value }))}
                />
              )}
            </Field>
          )}
        </fieldset>

        {run.requiresFreshSession && <p className="text-xs text-ink-muted">Penyimpanan ini meminta login yang masih baru (kurang dari 8 jam). Bila ditolak, keluar lalu masuk lagi, dan unggah ulang berkasnya: berkas yang sudah diunggah dibuang saat Anda masuk lagi.</p>}

        {blockers.length > 0 && (
          <div id={blockersId} className="text-sm text-ink-muted">
            <p className="font-medium text-ink">Yang masih kurang:</p>
            <ul className="mt-0.5 list-disc pl-5">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Dialog>
  );
}
