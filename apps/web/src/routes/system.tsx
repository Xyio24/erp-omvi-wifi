import { useQuery } from "@tanstack/react-query";
import { DatabaseBackup, HardDrive, ListChecks, Power, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Page } from "../components/layout/app-shell";
import { ApproveRebootDialog, canSeeReboot, REBOOT_STATE_LABEL, useCancelReboot, windowText } from "../components/system/reboot";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "../components/ui";
import { meQuery, queueStatusQuery, systemStatusQuery } from "../lib/queries";
import type { JobStatus, QueueHealth, QueueStatus, QueueStatusReport, RebootStatus, StaffRole } from "../lib/types";
import { formatDateTime, formatNumber } from "../lib/utils";

function formatBytes(n: number | null): string {
  if (n === null) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function formatDuration(sec: number | null): string {
  if (sec === null) return "–";
  if (sec < 60) return `${sec} dtk`;
  return `${Math.floor(sec / 60)} mnt ${sec % 60} dtk`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 border-b border-slate-100 py-2 text-sm last:border-0">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-800">{children}</dd>
    </div>
  );
}

function jobBadge(job: JobStatus) {
  if (!job.available || !job.state) return <Badge>Belum ada data</Badge>;
  if (job.state === "running") return <Badge tone={job.warning === "stuck" ? "red" : "blue"}>{job.warning === "stuck" ? "Berjalan terlalu lama" : "Sedang berjalan"}</Badge>;
  if (job.state === "failed") return <Badge tone="red">Gagal</Badge>;
  return job.warning === "overdue" ? <Badge tone="amber">Terlambat</Badge> : <Badge tone="green">Berhasil</Badge>;
}

function JobCard({ title, icon, job, extra, emptyHint }: { title: string; icon: React.ReactNode; job: JobStatus; extra?: React.ReactNode; emptyHint: string }) {
  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle className="flex items-center gap-2">
          {icon} {title}
        </CardTitle>
        {jobBadge(job)}
      </CardHeader>
      <CardContent>
        {!job.available ? (
          <p className="text-sm text-slate-500">{emptyHint}</p>
        ) : (
          <>
            {job.error && <p className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{job.error}</p>}
            {job.warning === "overdue" && !job.error && (
              <p className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Belum ada yang berhasil dalam waktu yang wajar. Periksa timer systemd dan koneksi NAS di server.
              </p>
            )}
            <dl>
              <Row label="Sukses terakhir">{formatDateTime(job.lastSuccessAt)}</Row>
              <Row label="Percobaan terakhir">{formatDateTime(job.startedAt)}</Row>
              {job.snapshotId && <Row label="Snapshot">{job.snapshotId}</Row>}
              {job.durationSec !== null && <Row label="Lama">{formatDuration(job.durationSec)}</Row>}
              {extra}
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RebootCard({ reboot, canApprove }: { reboot: RebootStatus; canApprove: boolean }) {
  const [open, setOpen] = useState(false);
  const cancel = useCancelReboot();
  const tone = reboot.state === "none" ? "green" : reboot.state === "pending" ? "amber" : "blue";
  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle className="flex items-center gap-2">
          <Power className="size-4" /> Reboot setelah update kernel
        </CardTitle>
        {reboot.available ? <Badge tone={tone}>{REBOOT_STATE_LABEL[reboot.state]}</Badge> : <Badge>Pemantau belum terpasang</Badge>}
      </CardHeader>
      <CardContent>
        {!reboot.available ? (
          <p className="text-sm text-slate-500">
            Pemantau reboot di server belum aktif. Pasang <code>omvi-reboot-watch.timer</code> (docs/deploy.md bagian 10).
          </p>
        ) : (
          <>
            {reboot.stale && (
              <p className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                Status tidak diperbarui lebih dari 30 menit: pemantau di server kemungkinan mati. Persetujuan belum bisa diproses.
              </p>
            )}
            <dl>
              {reboot.kernelRunning && <Row label="Kernel berjalan">{reboot.kernelRunning}</Row>}
              {reboot.state !== "none" && (
                <>
                  <Row label="Diminta sejak">{formatDateTime(reboot.requestedAt)}</Row>
                  <Row label="Pemicu">{reboot.packages.length ? reboot.packages.join(", ") : "Update keamanan"}</Row>
                  <Row label="Jendela reboot">{windowText(reboot)}</Row>
                </>
              )}
              {reboot.approvedBy && <Row label="Disetujui oleh">{`${reboot.approvedBy} (${formatDateTime(reboot.approvedAt)})`}</Row>}
              {reboot.blockedBy && <Row label="Ditunda karena">{reboot.blockedBy} masih berjalan</Row>}
            </dl>
            {canApprove && reboot.state === "pending" && (
              <div className="mt-4">
                <Button variant="danger" disabled={reboot.stale} onClick={() => setOpen(true)}>
                  Setujui reboot malam ini
                </Button>
              </div>
            )}
            {canApprove && reboot.state === "approved" && (
              <div className="mt-4">
                <Button variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
                  Batalkan persetujuan
                </Button>
              </div>
            )}
            {!canApprove && reboot.state === "pending" && <p className="mt-3 text-sm text-slate-500">Hanya NOC (atau owner/super admin) yang bisa menyetujui reboot.</p>}
            {reboot.state === "none" && <p className="mt-3 text-sm text-slate-500">Update kernel berikutnya akan memunculkan permintaan reboot di sini dan sebagai penanda di bilah atas.</p>}
            {open && <ApproveRebootDialog status={reboot} onClose={() => setOpen(false)} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}

const QUEUE_HEALTH: Record<QueueHealth, { label: string; tone: "green" | "amber" | "red" }> = {
  ok: { label: "Normal", tone: "green" },
  warn: { label: "Perlu dicek", tone: "amber" },
  error: { label: "Bermasalah", tone: "red" },
};

/** Status antrean latar hanya untuk admin/NOC (owner & super admin selalu boleh). */
function canSeeQueues(roles: readonly StaffRole[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
}

function QueueRow({ q }: { q: QueueStatus }) {
  const h = QUEUE_HEALTH[q.health];
  return (
    <div className="border-b border-slate-100 py-3 text-sm last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium text-slate-800">{q.label}</div>
        <Badge tone={h.tone}>{h.label}</Badge>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-slate-600">
        <span>Menunggu: {formatNumber(q.counts.waiting)}</span>
        <span>Aktif: {formatNumber(q.counts.active)}</span>
        <span>Tertunda: {formatNumber(q.counts.delayed)}</span>
        <span className={q.counts.failed > 0 ? "font-medium text-red-700" : ""}>Gagal: {formatNumber(q.counts.failed)}</span>
      </div>
      {q.reasons.length > 0 && <p className="mt-1 text-xs text-amber-800">{q.reasons.join(" ")}</p>}
      {q.lastCompleted && (
        <p className="mt-1 text-xs text-slate-500">
          Selesai terakhir: {formatDateTime(q.lastCompleted.at)} ({q.lastCompleted.job}
          {q.lastCompleted.durationMs !== null ? `, ${formatNumber(q.lastCompleted.durationMs)} ms` : ""})
        </p>
      )}
      {q.lastFailed && (
        <p className="mt-1 text-xs text-red-700">
          Gagal terakhir: {formatDateTime(q.lastFailed.at)} ({q.lastFailed.job}): {q.lastFailed.reason}
        </p>
      )}
      {q.schedulers.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-slate-500">
          {q.schedulers.map((s) => (
            <li key={s.id}>
              {s.job} ({s.schedule}): berikutnya {formatDateTime(s.nextRunAt)}, terakhir {formatDateTime(s.lastRunAt)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QueueCard({ report }: { report: QueueStatusReport }) {
  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle className="flex items-center gap-2">
          <ListChecks className="size-4" /> Antrean &amp; job latar
        </CardTitle>
        <Badge tone={report.available ? "green" : "red"}>{report.available ? "Valkey terhubung" : "Valkey tidak terjangkau"}</Badge>
      </CardHeader>
      <CardContent>
        {!report.available ? (
          <p className="text-sm text-slate-500">{report.error ?? "Status antrean tidak bisa dibaca."} Periksa container Valkey dan proses worker.</p>
        ) : (
          <>
            <div>
              {report.queues.map((q) => (
                <QueueRow key={q.name} q={q} />
              ))}
            </div>
            {report.billingRuns.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-1 text-sm font-semibold text-slate-700">Job harian penagihan (terakhir)</h3>
                <dl>
                  {report.billingRuns.map((r) => (
                    <Row key={r.job} label={r.job}>{`${r.status} (${r.businessDate}, ${r.trigger}) mulai ${formatDateTime(r.startedAt)}`}</Row>
                  ))}
                </dl>
              </div>
            )}
            <p className="mt-3 text-xs text-slate-400">Hanya baca. Diperiksa {formatDateTime(report.checkedAt)}.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SystemPage() {
  const { data: me } = useQuery(meQuery);
  const { data, error, isLoading, refetch } = useQuery(systemStatusQuery);
  const queues = useQuery({ ...queueStatusQuery, enabled: canSeeQueues(me?.roles ?? []) });

  return (
    <Page>
      <PageHeader title="Status Server" description="Backup malam ke NAS, uji restore, reboot setelah update kernel, dan antrean job latar. Data dari skrip di server dan Valkey, diperbarui otomatis." />
      {isLoading && <LoadingBlock />}
      {error && <ErrorBlock error={error} onRetry={() => void refetch()} />}
      {data && !data.configured && (
        <EmptyState icon={<HardDrive className="size-8" />} title="Folder status server belum dipasang">
          Isi <code>OMVI_HOST_STATUS_DIR</code> dan <code>OMVI_HOST_APPROVAL_DIR</code> di <code>.env.production</code> lalu jalankan ulang aplikasi (docs/deploy.md bagian 9-10).
        </EmptyState>
      )}
      {data?.configured && (
        <div className="grid gap-5 lg:grid-cols-2">
          <JobCard
            title="Backup malam ke NAS"
            icon={<DatabaseBackup className="size-4" />}
            job={data.backup}
            emptyHint="Belum ada hasil backup. Backup berjalan tiap malam pukul 02:00 WIB setelah timer dipasang (docs/deploy.md bagian 9)."
            extra={
              <>
                <Row label="Database">{`${formatBytes(data.backup.dumpBytes)}${data.backup.tables !== null ? `, ${formatNumber(data.backup.tables)} tabel` : ""}`}</Row>
                <Row label="File upload">{data.backup.storageFiles === null ? "–" : `${formatNumber(data.backup.storageFiles)} file`}</Row>
                <Row label=".env.production ikut dibackup">{data.backup.envIncluded === null ? "–" : data.backup.envIncluded ? "Ya" : "Tidak"}</Row>
                {data.backup.keep && <Row label="Retensi">{data.backup.keep}</Row>}
              </>
            }
          />
          <JobCard
            title="Uji restore mingguan"
            icon={<ShieldCheck className="size-4" />}
            job={data.restoreTest}
            emptyHint="Belum ada hasil uji restore. Berjalan tiap Minggu pukul 04:00 WIB."
            extra={
              <>
                {data.restoreTest.tables !== null && <Row label="Tabel dicocokkan">{formatNumber(data.restoreTest.tables)}</Row>}
                <Row label=".env.production ada di snapshot">{data.restoreTest.envIncluded === null ? "–" : data.restoreTest.envIncluded ? "Ya" : "Tidak"}</Row>
              </>
            }
          />
          <div className="lg:col-span-2">
            <RebootCard reboot={data.reboot} canApprove={data.canApprove && canSeeReboot(me?.roles ?? [])} />
          </div>
        </div>
      )}
      {queues.data && (
        <div className="mt-5">
          <QueueCard report={queues.data} />
        </div>
      )}
    </Page>
  );
}
