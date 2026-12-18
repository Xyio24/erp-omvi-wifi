/**
 * Tampilan hasil aksi OLT (olt_action_runs): status, mode (Simulasi/LIVE), perintah yang disamarkan,
 * keluaran OLT, dan hasil terstruktur. Dialog memantau run sampai selesai.
 * Status memakai bahasa status (glyph + teks; menunggu = jam netral), mode memakai ModeChip: dua sistem terpisah.
 */
import { isFinalOltRunStatus, type OltRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { useEffect } from "react";
import { Button, Dialog, ErrorBlock, LoadingState, ModeChip, Spinner, StatusGlyph, StatusTag } from "../ui";
import { oltRunQuery, type OltRun } from "../../lib/olt";
import { DEVICE_RUN_STATUS } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { CommandBlock, DeviceNotice, SectionLabel } from "./device-notice";

export function RunStatusBadge({ status }: { status: OltRunStatus }) {
  return <StatusTag map={DEVICE_RUN_STATUS} value={status} />;
}

/** Mode run. Run berstatus Simulasi tidak diberi chip lagi (statusnya sudah berkata "Simulasi"). */
export function ModeBadge({ mode, status }: { mode: "dry_run" | "live" | null; status?: OltRunStatus }) {
  if (mode === null || (mode === "dry_run" && status === "dry_run")) return null;
  return <ModeChip mode={mode} />;
}

/** Ringkasan hasil terstruktur yang dikenal; sisanya tidak ditampilkan mentah (bisa berisi data teknis). */
function ResultSummary({ run }: { run: OltRun }) {
  const r = run.result;
  if (!r) return null;
  const optical = r.optical as { up?: { oltRxDbm: number | null; onuTxDbm: number | null }; down?: { onuRxDbm: number | null } } | null | undefined;
  const detail = r.detail as { sn?: string; name?: string; phaseRaw?: string; distanceM?: number } | undefined;
  const uncfg = r.uncfg as { sn: string; model: string | null }[] | undefined;
  return (
    <div className="space-y-1 text-sm text-ink">
      {Array.isArray(uncfg) && (
        <p>
          {uncfg.length} ONU baru terdeteksi · nomor ONU kosong berikutnya: <b className="tabular-nums">{String(r.nextFreeOnuIndex ?? "penuh")}</b>
        </p>
      )}
      {detail && (
        <p>
          ONU <span className="font-mono">{detail.sn}</span> · fase <b>{detail.phaseRaw ?? "?"}</b>
          {detail.distanceM != null && <> · jarak {detail.distanceM} m</>}
        </p>
      )}
      {optical && (
        <p className="tabular-nums">
          Redaman: RX ONU <b>{optical.down?.onuRxDbm ?? "–"}</b> dBm · TX ONU <b>{optical.up?.onuTxDbm ?? "–"}</b> dBm · RX OLT <b>{optical.up?.oltRxDbm ?? "–"}</b> dBm
        </p>
      )}
      {r.verified === true && (
        <DeviceNotice tone="success">Terverifikasi di OLT (dibaca ulang setelah menulis).</DeviceNotice>
      )}
      {r.rolledBack !== undefined && (
        <DeviceNotice tone={r.rolledBack ? "warning" : "danger"}>Rollback otomatis ONU target: {r.rolledBack ? "berhasil" : "gagal, periksa OLT"}.</DeviceNotice>
      )}
    </div>
  );
}

export function RunDetails({ run }: { run: OltRun }) {
  const final = isFinalOltRunStatus(run.status);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ink">{run.label}</span>
        <RunStatusBadge status={run.status} />
        <ModeBadge mode={run.mode} status={run.status} />
        {!final && <Spinner decorative className="size-4" />}
      </div>
      <p className="text-xs text-ink-muted">
        {run.actorLabel} · dibuat {formatDateTime(run.createdAt)}
        {run.finishedAt && <> · selesai {formatDateTime(run.finishedAt)}</>}
      </p>
      {run.status === "dry_run" && (
        <DeviceNotice tone="neutral" icon={<FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />}>
          Simulasi: perintah di bawah hanya dicatat, OLT tidak diubah. Mode LIVE butuh dua hal: saklar dry-run OLT ZTE di Pengaturan dimatikan dan OLT
          ini diaktifkan live oleh owner.
        </DeviceNotice>
      )}
      {run.status === "failed" && run.error && <DeviceNotice tone="danger">{run.error}</DeviceNotice>}
      {!final && (
        <p role="status" className="flex items-center gap-2 text-sm text-ink-muted">
          <StatusGlyph shape="clock" className="size-3.5" /> Menunggu worker memproses aksi…
        </p>
      )}
      <ResultSummary run={run} />
      {run.commands.length > 0 && (
        <div>
          <SectionLabel>Perintah (password disamarkan)</SectionLabel>
          <CommandBlock label="Perintah OLT" commands={run.commands} />
        </div>
      )}
      {run.output && (
        <details>
          <summary className="text-sm font-medium text-ink pointer-coarse:py-3">Keluaran OLT</summary>
          <pre tabIndex={0} aria-label="Keluaran OLT" className="mt-1 max-h-64 overflow-auto rounded-control border border-outline bg-surface-raised p-3 font-mono text-xs text-ink">
            {run.output}
          </pre>
        </details>
      )}
    </div>
  );
}

/** Dialog yang memantau satu run sampai selesai. */
export function RunDialog({ runId, onClose, onFinal }: { runId: string; onClose: () => void; onFinal?: (run: OltRun) => void }) {
  const q = useQuery(oltRunQuery(runId));
  const finalRun = q.data && isFinalOltRunStatus(q.data.status) ? q.data : null;
  useEffect(() => {
    if (finalRun) onFinal?.(finalRun);
    // hanya sekali per run yang selesai
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalRun?.id, finalRun?.status]);
  return (
    <Dialog open onClose={onClose} wide dismissOnBackdrop title="Hasil aksi OLT" footer={<Button variant="outline" onClick={onClose}>Tutup</Button>}>
      {q.isError ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : q.data ? <RunDetails run={q.data} /> : <LoadingState label="Memuat hasil aksi…" />}
    </Dialog>
  );
}
