/**
 * Tampilan hasil aksi ACS (acs_action_runs): status, mode (Simulasi/LIVE) dan hasil terstruktur.
 * Dialog memantau run sampai selesai. Password WiFi tidak pernah ada di data ini.
 * Status memakai bahasa status (glyph + teks; menunggu = jam netral), mode memakai ModeChip: dua sistem terpisah.
 */
import { isFinalAcsRunStatus, type AcsRunStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { FlaskConical } from "lucide-react";
import { Button, Dialog, ErrorBlock, LoadingState, ModeChip, Spinner, StatusGlyph, StatusTag } from "../ui";
import { acsRunQuery, type AcsRun } from "../../lib/acs";
import { DEVICE_RUN_STATUS } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { DeviceNotice } from "../olt/device-notice";

export function AcsRunStatusBadge({ status }: { status: AcsRunStatus }) {
  return <StatusTag map={DEVICE_RUN_STATUS} value={status} />;
}

/** Mode run. Run berstatus Simulasi tidak diberi chip lagi (statusnya sudah berkata "Simulasi"). */
export function AcsModeBadge({ mode, status }: { mode: "dry_run" | "live" | null; status?: AcsRunStatus }) {
  if (mode === null || (mode === "dry_run" && status === "dry_run")) return null;
  return <ModeChip mode={mode} />;
}

function ResultSummary({ run }: { run: AcsRun }) {
  const r = run.result;
  if (!r) return null;
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(String) : []);
  return (
    <div className="space-y-1 text-sm text-ink">
      {r.reachable === true && (
        <DeviceNotice tone="success">NBI GenieACS terjangkau{r.usesCredentials ? " (memakai kredensial)" : " (tanpa kredensial)"}.</DeviceNotice>
      )}
      {typeof r.total === "number" && (
        <p className="tabular-nums">
          {r.total as number} perangkat disalin · {String(r.created ?? 0)} baru · {String(r.linked ?? 0)} tertaut baru · {String(r.conflicts ?? 0)} konflik penautan
        </p>
      )}
      {r.queued === true && (
        <p role="status" className="flex items-start gap-2 text-ink">
          <StatusGlyph shape="clock" className="mt-1 size-3.5 shrink-0" />
          ONT sedang tidak terjangkau: tugas menunggu di antrean ACS dan dijalankan saat ONT terhubung lagi.
        </p>
      )}
      {r.dryRun === true && list(r.wouldWrite).length > 0 && (
        <p>
          Yang akan ditulis (nama parameter saja): <span className="font-mono text-xs [overflow-wrap:anywhere]">{list(r.wouldWrite).join(", ")}</span>
        </p>
      )}
      {r.dryRun === true && list(r.wouldSend).length > 0 && <p>Yang akan dikirim: {list(r.wouldSend).join(", ")}</p>}
      {r.verified === true && <DeviceNotice tone="success">Terverifikasi: SSID dibaca ulang dari ONT dan cocok.</DeviceNotice>}
      {r.verified === false && <DeviceNotice tone="warning">SSID yang dibaca ulang belum cocok; periksa ONT (mungkin masih menerapkan).</DeviceNotice>}
    </div>
  );
}

export function AcsRunDetails({ run }: { run: AcsRun }) {
  const final = isFinalAcsRunStatus(run.status);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ink">{run.label}</span>
        <AcsRunStatusBadge status={run.status} />
        <AcsModeBadge mode={run.mode} status={run.status} />
        {!final && <Spinner decorative className="size-4" />}
      </div>
      <p className="text-xs text-ink-muted">
        {run.actorLabel} · dibuat {formatDateTime(run.createdAt)}
        {run.finishedAt && <> · selesai {formatDateTime(run.finishedAt)}</>}
      </p>
      {run.status === "dry_run" && (
        <DeviceNotice tone="neutral" icon={<FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />}>
          Simulasi: tidak ada tugas yang dikirim ke ONT. Pengiriman sungguhan butuh opsi &quot;Tugas tulis live&quot; menyala di Pengaturan &gt; GenieACS
          (owner).
        </DeviceNotice>
      )}
      {run.status === "failed" && run.error && <DeviceNotice tone="danger">{run.error}</DeviceNotice>}
      {!final && (
        <p role="status" className="flex items-center gap-2 text-sm text-ink-muted">
          <StatusGlyph shape="clock" className="size-3.5" /> Menunggu worker memproses aksi…
        </p>
      )}
      <ResultSummary run={run} />
    </div>
  );
}

/** Dialog yang memantau satu run sampai selesai. */
export function AcsRunDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const q = useQuery(acsRunQuery(runId));
  return (
    <Dialog open onClose={onClose} wide dismissOnBackdrop title="Hasil aksi ACS" footer={<Button variant="outline" onClick={onClose}>Tutup</Button>}>
      {q.isError ? <ErrorBlock error={q.error} onRetry={() => void q.refetch()} /> : q.data ? <AcsRunDetails run={q.data} /> : <LoadingState label="Memuat hasil aksi…" />}
    </Dialog>
  );
}
