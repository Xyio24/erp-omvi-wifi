/**
 * Tampilan hasil aksi ACS (acs_action_runs): status, mode (dry-run/live) dan hasil terstruktur.
 * Dialog memantau run sampai selesai. Password WiFi tidak pernah ada di data ini.
 */
import { ACS_RUN_STATUS_LABELS, isFinalAcsRunStatus, type AcsRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Clock, FlaskConical } from "lucide-react";
import { Badge, Button, Dialog, ErrorBlock, Spinner } from "../ui";
import { acsRunQuery, type AcsRun } from "../../lib/acs";
import { formatDateTime } from "../../lib/utils";

const STATUS_TONE: Record<AcsRunStatus, "slate" | "blue" | "green" | "red" | "amber"> = {
  queued: "slate",
  running: "blue",
  ok: "green",
  failed: "red",
  dry_run: "amber",
};

export function AcsRunStatusBadge({ status }: { status: AcsRunStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{ACS_RUN_STATUS_LABELS[status]}</Badge>;
}

export function AcsModeBadge({ mode }: { mode: "dry_run" | "live" | null }) {
  if (mode === null) return null;
  return mode === "live" ? <Badge tone="red">LIVE</Badge> : <Badge tone="amber">Dry-run</Badge>;
}

function ResultSummary({ run }: { run: AcsRun }) {
  const r = run.result;
  if (!r) return null;
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(String) : []);
  return (
    <div className="space-y-1 text-sm text-slate-700">
      {r.reachable === true && <p className="text-green-700">NBI GenieACS terjangkau{r.usesCredentials ? " (memakai kredensial)" : " (tanpa kredensial)"}.</p>}
      {typeof r.total === "number" && (
        <p>
          {r.total as number} perangkat disalin · {String(r.created ?? 0)} baru · {String(r.linked ?? 0)} tertaut baru · {String(r.conflicts ?? 0)} konflik penautan
        </p>
      )}
      {r.queued === true && <p className="text-amber-700">ONT sedang tidak terjangkau: tugas menunggu di antrean ACS dan dijalankan saat ONT terhubung lagi.</p>}
      {r.dryRun === true && list(r.wouldWrite).length > 0 && (
        <p>
          Yang akan ditulis (nama parameter saja): <span className="font-mono text-xs">{list(r.wouldWrite).join(", ")}</span>
        </p>
      )}
      {r.dryRun === true && list(r.wouldSend).length > 0 && <p>Yang akan dikirim: {list(r.wouldSend).join(", ")}</p>}
      {r.verified === true && <p className="text-green-700">Terverifikasi: SSID dibaca ulang dari ONT dan cocok.</p>}
      {r.verified === false && <p className="text-amber-700">SSID yang dibaca ulang belum cocok; periksa ONT (mungkin masih menerapkan).</p>}
    </div>
  );
}

export function AcsRunDetails({ run }: { run: AcsRun }) {
  const final = isFinalAcsRunStatus(run.status);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-900">{run.label}</span>
        <AcsRunStatusBadge status={run.status} />
        <AcsModeBadge mode={run.mode} />
        {!final && <Spinner className="size-4" />}
      </div>
      <p className="text-xs text-slate-500">
        {run.actorLabel} · dibuat {formatDateTime(run.createdAt)}
        {run.finishedAt && <> · selesai {formatDateTime(run.finishedAt)}</>}
      </p>
      {run.status === "dry_run" && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <FlaskConical className="mt-0.5 size-4 shrink-0" />
          <span>Dry-run: tidak ada tugas yang dikirim ke ONT. Pengiriman sungguhan butuh opsi &quot;Tugas tulis live&quot; menyala di Pengaturan &gt; GenieACS (owner).</span>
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
    </div>
  );
}

/** Dialog yang memantau satu run sampai selesai. */
export function AcsRunDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const q = useQuery(acsRunQuery(runId));
  return (
    <Dialog open onClose={onClose} wide title="Hasil aksi ACS" footer={<Button variant="outline" onClick={onClose}>Tutup</Button>}>
      {q.isError ? <ErrorBlock error={q.error} /> : q.data ? <AcsRunDetails run={q.data} /> : <Spinner />}
    </Dialog>
  );
}
