/**
 * Tampilan hasil aksi OLT (olt_action_runs): status, mode (dry-run/live), perintah yang disamarkan,
 * keluaran OLT, dan hasil terstruktur. Dialog memantau run sampai selesai.
 */
import { OLT_RUN_STATUS_LABELS, isFinalOltRunStatus, type OltRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Clock, FlaskConical } from "lucide-react";
import { useEffect } from "react";
import { Badge, Button, Dialog, ErrorBlock, Spinner } from "../ui";
import { oltRunQuery, type OltRun } from "../../lib/olt";
import { formatDateTime } from "../../lib/utils";

const STATUS_TONE: Record<OltRunStatus, "slate" | "blue" | "green" | "red" | "amber"> = {
  queued: "slate",
  running: "blue",
  ok: "green",
  failed: "red",
  dry_run: "amber",
};

export function RunStatusBadge({ status }: { status: OltRunStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{OLT_RUN_STATUS_LABELS[status]}</Badge>;
}

export function ModeBadge({ mode }: { mode: "dry_run" | "live" | null }) {
  if (mode === null) return null;
  return mode === "live" ? <Badge tone="red">LIVE</Badge> : <Badge tone="amber">Dry-run</Badge>;
}

function CommandList({ commands }: { commands: string[] }) {
  if (commands.length === 0) return null;
  return (
    <pre className="max-h-64 overflow-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">{commands.join("\n")}</pre>
  );
}

/** Ringkasan hasil terstruktur yang dikenal; sisanya tidak ditampilkan mentah (bisa berisi data teknis). */
function ResultSummary({ run }: { run: OltRun }) {
  const r = run.result;
  if (!r) return null;
  const optical = r.optical as { up?: { oltRxDbm: number | null; onuTxDbm: number | null }; down?: { onuRxDbm: number | null } } | null | undefined;
  const detail = r.detail as { sn?: string; name?: string; phaseRaw?: string; distanceM?: number } | undefined;
  const uncfg = r.uncfg as { sn: string; model: string | null }[] | undefined;
  return (
    <div className="space-y-1 text-sm text-slate-700">
      {Array.isArray(uncfg) && <p>{uncfg.length} ONU baru terdeteksi · nomor ONU kosong berikutnya: <b>{String(r.nextFreeOnuIndex ?? "penuh")}</b></p>}
      {detail && (
        <p>
          ONU <span className="font-mono">{detail.sn}</span> · fase <b>{detail.phaseRaw ?? "?"}</b>
          {detail.distanceM != null && <> · jarak {detail.distanceM} m</>}
        </p>
      )}
      {optical && (
        <p>
          Redaman: RX ONU <b>{optical.down?.onuRxDbm ?? "–"}</b> dBm · TX ONU <b>{optical.up?.onuTxDbm ?? "–"}</b> dBm · RX OLT <b>{optical.up?.oltRxDbm ?? "–"}</b> dBm
        </p>
      )}
      {r.verified === true && <p className="text-green-700">Terverifikasi di OLT (dibaca ulang setelah menulis).</p>}
      {r.rolledBack !== undefined && <p className="text-amber-700">Rollback otomatis ONU target: {r.rolledBack ? "berhasil" : "gagal, periksa OLT"}.</p>}
    </div>
  );
}

export function RunDetails({ run }: { run: OltRun }) {
  const final = isFinalOltRunStatus(run.status);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-900">{run.label}</span>
        <RunStatusBadge status={run.status} />
        <ModeBadge mode={run.mode} />
        {!final && <Spinner className="size-4" />}
      </div>
      <p className="text-xs text-slate-500">
        {run.actorLabel} · dibuat {formatDateTime(run.createdAt)}
        {run.finishedAt && <> · selesai {formatDateTime(run.finishedAt)}</>}
      </p>
      {run.status === "dry_run" && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <span>Dry-run: perintah di bawah hanya dicatat. OLT tidak diubah. Live butuh pengaturan OLT ZTE dimatikan dry-run-nya dan OLT diaktifkan live oleh owner.</span>
        </div>
      )}
      {run.status === "failed" && run.error && (
        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{run.error}</span>
        </div>
      )}
      {run.status === "ok" && (
        <div className="flex items-center gap-2 text-sm text-green-700">
          <CheckCircle2 className="size-4" /> Selesai
        </div>
      )}
      {!final && (
        <div className="flex items-center gap-2 text-sm text-slate-500">
          <Clock className="size-4" /> Menunggu worker memproses aksi…
        </div>
      )}
      <ResultSummary run={run} />
      {run.commands.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Perintah (password disamarkan)</p>
          <CommandList commands={run.commands} />
        </div>
      )}
      {run.output && (
        <details>
          <summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-slate-500">Keluaran OLT</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-slate-50 p-3 text-xs text-slate-700">{run.output}</pre>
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
    <Dialog open onClose={onClose} wide title="Hasil aksi OLT" footer={<Button variant="outline" onClick={onClose}>Tutup</Button>}>
      {q.isError ? <ErrorBlock error={q.error} /> : q.data ? <RunDetails run={q.data} /> : <Spinner />}
    </Dialog>
  );
}
