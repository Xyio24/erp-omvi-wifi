/**
 * Hasil satu run (simulasi, simpan, atau perbandingan) di bawah baris langkahnya. Hanya menampilkan: angka, tabel, isu,
 * dan tombol; keputusan (vonis, alasan tombol nonaktif) dihitung di routes/impor-data/model.ts.
 *
 * Alasan (R-31):
 * - Isi sengaja datar (judul, baris meta, tabel, daftar): satu halaman sekali pakai untuk dua owner, jadi ketenangan
 *   lebih penting daripada gaya. Tanpa kartu di dalam kartu: hasil dipisah dari baris langkah oleh garis atas.
 * - Angka uang dan tabel total per akun kas ada di sini DAN di dialog simpan, supaya yang menyetujui melihat rupiahnya,
 *   bukan hanya "n baris".
 * - Error dan peringatan terbuka (harus dibaca), catatan terlipat. Hitungan total isu selalu tampil walau daftar dipotong.
 * - Status selalu glyph + teks (COCOK dan TIDAK COCOK tidak hanya berwarna).
 */
import { Download } from "lucide-react";
import type { ReactNode } from "react";
import type { Figure, FigureTable, RunIssue, RunView } from "@omvi/core";
import { cn } from "../../lib/cn";
import { FAMILY_CLASSES } from "../../lib/status";
import { formatCount, formatDuration, formatFigureValue, hasReport, runTag } from "../../routes/impor-data/model";
import { buttonClass, Button, DeviceNotice, StatusGlyph, StatusTag, Table, TableScroll, Td, Th, THead, Tr } from "../ui";

export type RenderLink = (to: string, label: string) => ReactNode;

/** Tautan bawaan: anchor biasa (halaman memberi tautan router yang sebenarnya). */
const plainLink: RenderLink = (to, label) => (
  <a href={to} className="font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
    {label}
  </a>
);

const TONE_GLYPH = { ok: "dot", warning: "triangle", danger: "square" } as const;
const TONE_FAMILY = { ok: "success", warning: "warning", danger: "danger" } as const;

function ToneMark({ tone }: { tone: "ok" | "warning" | "danger" | undefined }) {
  if (!tone) return null;
  return <StatusGlyph shape={TONE_GLYPH[tone]} className={FAMILY_CLASSES[TONE_FAMILY[tone]].mark} />;
}

export function FigureList({ figures }: { figures: readonly Figure[] }) {
  if (figures.length === 0) return null;
  return (
    <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {figures.map((f, i) => (
        <div key={`${f.label}-${i}`} className="min-w-0">
          <dt className="text-xs text-ink-muted">{f.label}</dt>
          <dd className={cn("mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-ink tabular-nums [overflow-wrap:anywhere]", f.tone && FAMILY_CLASSES[TONE_FAMILY[f.tone]].text)}>
            <ToneMark tone={f.tone} />
            <span>{formatFigureValue(f)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

const isNumeric = (cell: string | number): boolean => typeof cell === "number" || /^-?Rp\s?[\d.]+$/.test(cell);

export function FigureTableView({ table }: { table: FigureTable }) {
  return (
    <div>
      <h4 className="mb-2 text-sm font-semibold text-ink">{table.title}</h4>
      <TableScroll label={table.title}>
        <Table>
          <THead>
            <Tr>
              {table.columns.map((c, i) => (
                <Th key={c} numeric={i > 0 && table.rows.some((r) => isNumeric(r.cells[i] ?? ""))}>
                  {c}
                </Th>
              ))}
            </Tr>
          </THead>
          <tbody>
            {table.rows.map((r, ri) => (
              <Tr key={ri}>
                {r.cells.map((cell, ci) => {
                  const last = ci === r.cells.length - 1;
                  const toned = last && r.tone;
                  return (
                    <Td key={ci} numeric={isNumeric(cell)} className={cn(toned && "font-semibold", toned && FAMILY_CLASSES[r.tone === "ok" ? "success" : "danger"].text)}>
                      {toned ? (
                        <span className="inline-flex items-center gap-1.5">
                          <ToneMark tone={r.tone} />
                          {typeof cell === "number" ? formatCount(cell) : cell}
                        </span>
                      ) : typeof cell === "number" ? (
                        formatCount(cell)
                      ) : (
                        cell
                      )}
                    </Td>
                  );
                })}
              </Tr>
            ))}
          </tbody>
        </Table>
      </TableScroll>
    </div>
  );
}

function CountsTable({ run, label }: { run: RunView; label: string }) {
  if (run.counts.length === 0) return null;
  return (
    // Dibatasi lebarnya: di layar lebar angka tidak boleh terpisah jauh dari labelnya
    <TableScroll label={`Hitungan data ${label}`} className="max-w-2xl">
      <Table>
        <THead>
          <Tr>
            <Th>Data</Th>
            <Th numeric>Baru</Th>
            <Th numeric>Diperbarui</Th>
            <Th numeric>Dilewati</Th>
          </Tr>
        </THead>
        <tbody>
          {run.counts.map((c) => (
            <Tr key={c.label}>
              <Td>{c.label}</Td>
              <Td numeric>{formatCount(c.created)}</Td>
              <Td numeric>{formatCount(c.updated)}</Td>
              <Td numeric>{formatCount(c.skipped)}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </TableScroll>
  );
}

function CompareTable({ run }: { run: RunView }) {
  const view = run.compare;
  if (!view) return null;
  return (
    <div>
      <p className="mb-2 text-sm text-ink-muted">
        Periode {view.range.from} sampai {view.range.to}, tanggal acuan {view.today}.
      </p>
      <TableScroll label="Hasil perbandingan per bagian">
        <Table>
          <THead>
            <Tr>
              <Th>Bagian</Th>
              <Th>Status</Th>
              <Th numeric>Selisih</Th>
              <Th>Keterangan</Th>
            </Tr>
          </THead>
          <tbody>
            {view.sections.map((s) => (
              <Tr key={s.key}>
                <Td>{s.label}</Td>
                <Td>
                  <span className="inline-flex items-center gap-1.5">
                    <StatusGlyph shape={s.status === "dibandingkan" ? "dot" : "ring"} className={s.status === "dibandingkan" ? FAMILY_CLASSES.success.mark : FAMILY_CLASSES.neutral.mark} />
                    {s.status === "dibandingkan" ? "Dibandingkan" : "Dilewati"}
                  </span>
                </Td>
                <Td numeric className={cn(s.status === "dibandingkan" && s.diffs > 0 && "font-semibold", s.status === "dibandingkan" && s.diffs > 0 && FAMILY_CLASSES.warning.text)}>
                  {s.status === "dibandingkan" ? formatCount(s.diffs) : "-"}
                </Td>
                <Td className="whitespace-normal [overflow-wrap:anywhere]">{s.skippedReason ?? ""}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </TableScroll>
      <p className="mt-2 text-xs text-ink-muted">Rincian baris selisih ada di laporan yang bisa diunduh.</p>
    </div>
  );
}

const SEVERITY_TITLE = { error: "Error", warning: "Peringatan", info: "Catatan" } as const;
const SEVERITY_FAMILY = { error: "danger", warning: "warning", info: "info" } as const;
const SEVERITY_GLYPH = { error: "square", warning: "triangle", info: "info" } as const;

function IssueItems({ issues }: { issues: readonly RunIssue[] }) {
  return (
    <ul className="divide-y divide-outline rounded-control border border-outline">
      {issues.map((i, idx) => (
        <li key={idx} className="flex items-start gap-2 px-3 py-2 text-sm text-ink">
          <StatusGlyph shape={SEVERITY_GLYPH[i.severity]} className={cn("mt-[5px]", FAMILY_CLASSES[SEVERITY_FAMILY[i.severity]].mark)} />
          <div className="min-w-0 [overflow-wrap:anywhere]">
            {i.where && <span className="mr-2 font-mono text-xs text-ink-soft">{i.where}</span>}
            <span>{i.message}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Error dan peringatan terbuka, catatan terlipat; hitungan total tetap tampil bila daftar dipotong. */
export function IssueGroups({ run, reportAvailable }: { run: RunView; reportAvailable: boolean }) {
  const groups = (["error", "warning", "info"] as const).map((severity) => ({
    severity,
    shown: run.issues.filter((i) => i.severity === severity),
    total: run.issueCounts[severity],
  }));
  const any = groups.some((g) => g.total > 0);
  if (!any) return null;
  return (
    <div className="space-y-4">
      {groups.map(({ severity, shown, total }) => {
        if (total === 0) return null;
        const heading = `${SEVERITY_TITLE[severity]} (${formatCount(total)})`;
        const clipped = shown.length < total;
        const body = (
          <>
            <IssueItems issues={shown} />
            {clipped && (
              <p className="mt-2 text-xs text-ink-muted">
                Menampilkan {formatCount(shown.length)} dari {formatCount(total)}. {reportAvailable ? "Daftar lengkap ada di laporan." : "Sisanya tidak ditampilkan."}
              </p>
            )}
          </>
        );
        if (severity === "info") {
          return (
            <details key={severity} className="group">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-ink">{heading}</summary>
              <div className="mt-2">{body}</div>
            </details>
          );
        }
        return (
          <div key={severity}>
            <h4 className={cn("mb-2 text-sm font-semibold", FAMILY_CLASSES[SEVERITY_FAMILY[severity]].text)}>{heading}</h4>
            {body}
          </div>
        );
      })}
    </div>
  );
}

export interface ResultPanelProps {
  run: RunView;
  label: string;
  now: number;
  /** id judul hasil (target fokus setelah run selesai). */
  headingId: string;
  /** Alamat unduhan laporan; null bila server tidak menyimpan laporan untuk hasil ini. */
  reportHref: string | null;
  /** Hanya untuk simulasi langkah tulis. `reasons` kosong = tombol aktif. */
  save?: { reasons: readonly string[]; onOpen: () => void; reasonsId: string };
  renderLink?: RenderLink;
}

function headingOf(run: RunView, label: string): string {
  if (run.step === "compare") return "Hasil perbandingan";
  return run.mode === "simpan" ? `Hasil penyimpanan ${label}` : `Hasil simulasi ${label}`;
}

export function ResultPanel({ run, label, now, headingId, reportHref, save, renderLink = plainLink }: ResultPanelProps) {
  const reportAvailable = reportHref !== null && hasReport(run);
  const failureDuplicatesIssue = run.failure !== null && run.issues.some((i) => i.message === run.failure);
  return (
    <section aria-labelledby={headingId} className="mt-4 space-y-4 border-t border-outline pt-4" data-testid={`hasil-${run.step}`}>
      <h3 id={headingId} tabIndex={-1} className="text-base font-semibold text-ink">
        {headingOf(run, label)}
      </h3>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-muted">
        <StatusTag meta={runTag(run, now)} />
        <span>
          {formatCount(run.issueCounts.error)} error, {formatCount(run.issueCounts.warning)} peringatan, {formatCount(run.issueCounts.info)} catatan
        </span>
        {run.files.length > 0 && <span className="[overflow-wrap:anywhere]">Berkas: {run.files.map((f) => f.name).join(", ")}</span>}
        <span>{formatDuration(run.durationMs)}</span>
      </div>

      {run.mode === "simpan" && run.committed && run.writes > 0 && (
        <DeviceNotice tone="success" role="status">
          Tersimpan. {formatCount(run.writes)} baris ditulis.
        </DeviceNotice>
      )}
      {run.failure && !failureDuplicatesIssue && (
        <DeviceNotice tone={run.outcome === "diblokir" ? "warning" : "danger"} role={run.mode === "simpan" ? "alert" : undefined}>
          {run.failure}
        </DeviceNotice>
      )}

      {run.step !== "compare" && run.mode === "simulasi" && !run.failure && run.writes > 0 && (
        <p className="text-sm text-ink-muted">Ini baru simulasi: tidak ada data yang tersimpan sampai Anda menyimpannya.</p>
      )}

      <CountsTable run={run} label={label} />
      <FigureList figures={run.figures} />
      {run.tables.map((t) => (
        <FigureTableView key={t.title} table={t} />
      ))}
      <CompareTable run={run} />
      <IssueGroups run={run} reportAvailable={reportAvailable} />

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          {save && run.writes > 0 && (
            <Button onClick={save.onOpen} disabled={save.reasons.length > 0} aria-describedby={save.reasons.length > 0 ? save.reasonsId : undefined}>
              Simpan {formatCount(run.writes)} perubahan ke database
            </Button>
          )}
          {reportAvailable && (
            <a href={reportHref!} download className={buttonClass("outline")}>
              <Download className="size-4" aria-hidden /> Unduh laporan (.md)
            </a>
          )}
        </div>
        {save && save.reasons.length > 0 && (
          <ul id={save.reasonsId} className="space-y-0.5 text-sm text-ink-muted">
            {save.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {run.blockers.some((b) => b.link) && (
          <p className="text-sm">
            {run.blockers
              .filter((b) => b.link)
              .map((b) => (
                <span key={b.code}>{renderLink(b.link!, "Buka Pengaturan")}</span>
              ))}
          </p>
        )}
        {reportAvailable && <p className="text-xs text-ink-muted">Laporan hilang saat sesi berakhir. Unduh sekarang.</p>}
      </div>
    </section>
  );
}
