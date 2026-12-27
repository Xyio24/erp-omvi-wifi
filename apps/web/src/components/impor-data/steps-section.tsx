/**
 * Daftar langkah impor (urutan topologi sampai stok) dan bagian Bandingkan. Hanya menampilkan: pilihan langkah, daftar
 * tab yang dibutuhkan, tombol simulasi beserta alasan nonaktifnya. Keputusan ada di routes/impor-data/model.ts.
 *
 * Alasan (R-31):
 * - Urutan langkah adalah urutan kerja, jadi daftar bernomor (<ol>) dengan <details> per langkah: langkah berikutnya
 *   terbuka, sisanya terlipat. Tidak ada kartu per langkah (R-14): baris dipisah garis.
 * - Alasan tombol nonaktif selalu tertulis di bawah tombol dan dirujuk aria-describedby, bukan hanya redup (R-26).
 * - Bandingkan hanya membaca, jadi tidak ada kunci, cadangan, atau frasa di bagian ini.
 */
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { SHEET_IMPORT_CATALOG, type FileView, type RunView, type StepView } from "@omvi/core";
import { cn } from "../../lib/cn";
import { FAMILY_CLASSES } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import {
  formatCount,
  simulateBlockReason,
  sourceRows,
  stepTag,
  unmetPrerequisites,
  type CompareOptions,
  type StepOptions,
} from "../../routes/impor-data/model";
import { overwriteSummary } from "../../routes/impor-data/apply-dialog-model";
import { Button, Checkbox, DeviceNotice, Field, Input, StatusGlyph, StatusTag } from "../ui";

function SourceList({ view, files }: { view: StepView; files: readonly FileView[] }) {
  const rows = sourceRows(view, files);
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-ink-muted">Tab yang dibutuhkan</p>
      <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2" aria-label={`Tab yang dibutuhkan untuk ${view.label}`}>
        {rows.map((r) => (
          <li key={`${r.kind}-${r.tab}`} className="flex items-start gap-2 text-ink">
            <StatusGlyph shape={r.present ? "dot" : r.optional ? "ring" : "triangle"} className={cn("mt-[5px]", r.present ? FAMILY_CLASSES.success.mark : r.optional ? FAMILY_CLASSES.neutral.mark : FAMILY_CLASSES.warning.mark)} />
            <span className="[overflow-wrap:anywhere]">
              {r.tab}: {r.present ? "ada" : r.optional ? "tidak ada (pelengkap, boleh kosong)" : "belum ada"}
              <span className="text-ink-muted"> di {r.kindLabel}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function dbSummary(view: StepView): string {
  const present = view.db.present.filter((p) => p.count > 0);
  if (present.length === 0) return "Database belum berisi data langkah ini.";
  return `Sudah di database: ${present.map((p) => `${p.label} ${formatCount(p.count)}`).join(", ")}.`;
}

export interface StepRowProps {
  index: number;
  view: StepView;
  steps: readonly StepView[];
  files: readonly FileView[];
  ambiguous: boolean;
  isOwner: boolean;
  now: number;
  options: StepOptions;
  onOptions: (o: StepOptions) => void;
  /** Langkah ini sedang disimulasikan atau disimpan. */
  running: boolean;
  /** Ada run yang berjalan di langkah mana pun. */
  busy: boolean;
  uncertain: boolean;
  result: RunView | null;
  error: string | null;
  open: boolean;
  onToggle: (open: boolean) => void;
  onSimulate: () => void;
  /** Panel hasil (ResultPanel) yang dibuat halaman. */
  children?: ReactNode;
}

export function StepRow({ index, view, steps, files, ambiguous, isOwner, now, options, onOptions, running, busy, uncertain, result, error, open, onToggle, onSimulate, children }: StepRowProps) {
  const def = SHEET_IMPORT_CATALOG[view.step];
  const tag = stepTag(view, { result, running, ambiguous, now });
  const blockReason = simulateBlockReason(view, { files, busy, uncertain });
  const unmet = unmetPrerequisites(view.step, steps);
  const reasonId = `impor-alasan-${view.step}`;
  const overwriteOn = def.canOverwrite && options.overwrite;
  const summary = overwriteSummary(view.step);
  return (
    <li className="border-b border-outline last:border-b-0" data-testid={`langkah-${view.step}`}>
      <details
        className="group"
        open={open}
        onToggle={(e) => {
          if (e.currentTarget.open !== open) onToggle(e.currentTarget.open);
        }}
      >
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 py-3 [&::-webkit-details-marker]:hidden">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-chip bg-surface-sunken text-sm font-semibold text-ink tabular-nums" aria-hidden>
            {index}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-base font-semibold text-ink">{view.label}</span>
              <StatusTag meta={tag} />
              {!view.required && <span className="text-xs text-ink-muted">Boleh dilewati bila berkasnya tidak ada</span>}
            </span>
            <span className="mt-0.5 block text-sm text-ink-muted">{dbSummary(view)}</span>
          </span>
          <ChevronDown className="size-5 shrink-0 text-ink-muted transition-transform group-open:rotate-180" aria-hidden />
        </summary>

        <div className="space-y-4 pb-5 sm:pl-10">
          {view.db.lastApplyAt && <p className="text-sm text-ink-muted">Terakhir disimpan dari impor: {formatDateTime(view.db.lastApplyAt)}.</p>}
          {view.prerequisitesNote && <p className="max-w-prose text-sm text-ink-muted">{view.prerequisitesNote}</p>}
          {unmet.length > 0 && (
            <DeviceNotice tone="warning">
              {unmet.join(", ")} belum tersimpan. Urutan yang disarankan: topologi, pelanggan, lead, work order, pembayaran, kas, stok. Simulasi tetap boleh, tetapi hasilnya bisa penuh peringatan.
            </DeviceNotice>
          )}
          {view.step === "customers" && (
            <p className="max-w-prose text-sm text-ink-muted">Pembaruan pelanggan yang sudah tersimpan hanya lewat CLI karena menimpa status, jatuh tempo, dan password PPPoE layanan.</p>
          )}
          {view.notes.map((n) => (
            <p key={n} className="max-w-prose text-sm text-ink-muted">
              {n}
            </p>
          ))}

          <SourceList view={view} files={files} />

          {(view.step === "topology" || def.canOverwrite) && (
            <div className="space-y-3">
              {view.step === "topology" && (
                <Field
                  label="Nama OLT"
                  hint="Kosongkan untuk memakai satu-satunya OLT yang sudah ada, atau membuat OLT bernama OLT Utama. Isi bila ada lebih dari satu OLT."
                  className="max-w-md"
                >
                  {(id, describedBy) => (
                    <Input id={id} aria-describedby={describedBy} value={options.oltName} maxLength={80} onChange={(e) => onOptions({ ...options, oltName: e.target.value })} disabled={running} autoComplete="off" />
                  )}
                </Field>
              )}
              {def.canOverwrite && (
                <div className="space-y-1.5">
                  <Checkbox
                    label="Timpa data yang sudah ada"
                    checked={options.overwrite}
                    disabled={!isOwner || running}
                    onChange={(e) => onOptions({ ...options, overwrite: e.target.checked })}
                    aria-describedby={isOwner ? undefined : `impor-timpa-${view.step}`}
                  />
                  {!isOwner && (
                    <p id={`impor-timpa-${view.step}`} className="max-w-prose text-xs text-ink-muted">
                      Hanya owner yang bisa memakai mode timpa.
                    </p>
                  )}
                  {overwriteOn && summary && (
                    <DeviceNotice tone="warning">
                      {summary}
                    </DeviceNotice>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Button variant="outline" onClick={onSimulate} loading={running} disabled={blockReason !== null} aria-describedby={blockReason ? reasonId : undefined}>
              Simulasikan {view.label}
            </Button>
            {blockReason && (
              <p id={reasonId} className="text-sm text-ink-muted">
                {blockReason}
              </p>
            )}
            {!blockReason && <p className="text-xs text-ink-muted">Simulasi tidak menulis apa pun ke database.</p>}
          </div>

          {error && (
            <DeviceNotice tone="danger" role="alert">
              {error}
            </DeviceNotice>
          )}
          {children}
        </div>
      </details>
    </li>
  );
}

export interface CompareSectionProps {
  view: StepView;
  files: readonly FileView[];
  now: number;
  options: CompareOptions;
  onOptions: (o: CompareOptions) => void;
  running: boolean;
  busy: boolean;
  uncertain: boolean;
  result: RunView | null;
  error: string | null;
  onRun: () => void;
  children?: ReactNode;
}

export function CompareSection({ view, files, now, options, onOptions, running, busy, uncertain, result, error, onRun, children }: CompareSectionProps) {
  const tag = stepTag(view, { result, running, ambiguous: false, now });
  const blockReason = simulateBlockReason(view, { files, busy, uncertain, compare: options });
  const reasonId = "impor-alasan-compare";
  return (
    <section aria-labelledby="impor-bandingkan" className="space-y-4" data-testid="bagian-bandingkan">
      <div className="min-w-0">
        <h2 id="impor-bandingkan" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-base font-semibold text-ink">
          Bandingkan dengan database <StatusTag meta={tag} />
        </h2>
        <p className="mt-0.5 max-w-prose text-sm text-ink-muted">
          Mencocokkan isi export dengan database yang berjalan, tanpa menulis apa pun. Dipakai saat parallel run dan sebelum cutover. Tidak butuh kunci penyimpanan.
        </p>
      </div>
      <SourceList view={view} files={files} />
      <div className="grid max-w-3xl gap-4 sm:grid-cols-3">
        <Field label="Dari" hint="Tanggal pertama periode.">
          {(id, d) => <Input id={id} type="date" aria-describedby={d} value={options.from} onChange={(e) => onOptions({ ...options, from: e.target.value })} disabled={running} />}
        </Field>
        <Field label="Sampai" hint="Tanggal terakhir periode.">
          {(id, d) => <Input id={id} type="date" aria-describedby={d} value={options.to} onChange={(e) => onOptions({ ...options, to: e.target.value })} disabled={running} />}
        </Field>
        <Field label="Tanggal acuan" hint="Kosong berarti hari ini.">
          {(id, d) => <Input id={id} type="date" aria-describedby={d} value={options.today} onChange={(e) => onOptions({ ...options, today: e.target.value })} disabled={running} />}
        </Field>
      </div>
      <p className="text-xs text-ink-muted">Kosongkan Dari dan Sampai untuk memakai 7 hari terakhir sampai tanggal acuan.</p>
      <div className="space-y-1.5">
        <Button variant="outline" onClick={onRun} loading={running} disabled={blockReason !== null} aria-describedby={blockReason ? reasonId : undefined}>
          Bandingkan dengan database
        </Button>
        {blockReason && (
          <p id={reasonId} className="text-sm text-ink-muted">
            {blockReason}
          </p>
        )}
      </div>
      {error && (
        <DeviceNotice tone="danger" role="alert">
          {error}
        </DeviceNotice>
      )}
      {children}
    </section>
  );
}
