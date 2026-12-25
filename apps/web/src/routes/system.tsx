/**
 * Status Server: backup malam ke NAS, uji restore, reboot setelah update kernel, dan antrean job latar.
 *
 * Alasan (R-31):
 * - Titik fokus = satu kalimat putusan di atas (system-verdict.ts): label status + kalimat yang menyebut apa yang
 *   perlu dicek, supaya operator tidak perlu membaca empat kartu untuk tahu server aman atau tidak.
 * - Kartu memakai StatusTag (glyph + teks); judul kartu tanpa ikon hiasan.
 */
import { useQuery } from "@tanstack/react-query";
import { HardDrive, RefreshCw } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import { ApproveRebootDialog, canSeeReboot, REBOOT_STATE_LABEL, useCancelReboot, windowText } from "../components/system/reboot";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBlock,
  ErrorState,
  FactList,
  ForbiddenState,
  LoadingState,
  PageHeader,
  StatusGlyph,
  StatusTag,
  type Fact,
} from "../components/ui";
import { cn } from "../lib/cn";
import { meQuery, queueStatusQuery, systemStatusQuery } from "../lib/queries";
import type { JobStatus, QueueStatus, QueueStatusReport, RebootStatus, StaffRole } from "../lib/types";
import { formatDateTime, formatNumber } from "../lib/utils";
import { jobStatusMeta, QUEUE_HEALTH, rebootStatusMeta, systemVerdict } from "./system-verdict";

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

/** Catatan bertint di dalam kartu (galat job, peringatan). Teks ink di atas tint, glyph membawa arti. */
function Notice({ tone, children }: { tone: "danger" | "warning"; children: ReactNode }) {
  return (
    <p className={cn("mb-3 flex items-start gap-2 rounded-control px-3 py-2 text-sm text-ink", tone === "danger" ? "bg-danger-tint" : "bg-warning-tint")}>
      <StatusGlyph shape={tone === "danger" ? "square" : "triangle"} className={cn("mt-1 shrink-0", tone === "danger" ? "text-danger" : "text-warning-ink")} />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}

function JobCard({ title, job, facts, emptyHint }: { title: string; job: JobStatus; facts: Fact[]; emptyHint: string }) {
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>{title}</CardTitle>
        <StatusTag meta={jobStatusMeta(job)} />
      </CardHeader>
      <CardContent>
        {!job.available ? (
          <p className="text-sm text-ink-muted">{emptyHint}</p>
        ) : (
          <>
            {job.error && <Notice tone="danger">{job.error}</Notice>}
            {job.warning === "overdue" && !job.error && <Notice tone="warning">Belum ada yang berhasil dalam waktu yang wajar. Periksa timer systemd dan koneksi NAS di server.</Notice>}
            <FactList
              facts={[
                { label: "Sukses terakhir", value: formatDateTime(job.lastSuccessAt) },
                { label: "Percobaan terakhir", value: formatDateTime(job.startedAt) },
                ...(job.snapshotId ? [{ label: "Snapshot", value: job.snapshotId, mono: true }] : []),
                ...(job.durationSec !== null ? [{ label: "Lama", value: formatDuration(job.durationSec) }] : []),
                ...facts,
              ]}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RebootCard({ reboot, canApprove }: { reboot: RebootStatus; canApprove: boolean }) {
  const [open, setOpen] = useState(false);
  const cancel = useCancelReboot();
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Reboot setelah update kernel</CardTitle>
        <StatusTag meta={rebootStatusMeta(reboot, REBOOT_STATE_LABEL)} />
      </CardHeader>
      <CardContent>
        {!reboot.available ? (
          <p className="text-sm text-ink-muted">
            Pemantau reboot di server belum aktif. Pasang <code>omvi-reboot-watch.timer</code> (docs/deploy.md bagian 10).
          </p>
        ) : (
          <>
            {reboot.stale && <Notice tone="warning">Status tidak diperbarui lebih dari 30 menit: pemantau di server kemungkinan mati. Persetujuan belum bisa diproses.</Notice>}
            <FactList
              facts={[
                ...(reboot.kernelRunning ? [{ label: "Kernel berjalan", value: reboot.kernelRunning, mono: true }] : []),
                ...(reboot.state !== "none"
                  ? [
                      { label: "Diminta sejak", value: formatDateTime(reboot.requestedAt) },
                      { label: "Pemicu", value: reboot.packages.length ? reboot.packages.join(", ") : "Update keamanan" },
                      { label: "Jendela reboot", value: windowText(reboot) },
                    ]
                  : []),
                ...(reboot.approvedBy ? [{ label: "Disetujui oleh", value: `${reboot.approvedBy} (${formatDateTime(reboot.approvedAt)})` }] : []),
                ...(reboot.blockedBy ? [{ label: "Ditunda karena", value: `${reboot.blockedBy} masih berjalan` }] : []),
              ]}
            />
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
            {!canApprove && reboot.state === "pending" && <p className="mt-3 text-sm text-ink-muted">Hanya NOC (atau owner/super admin) yang bisa menyetujui reboot.</p>}
            {reboot.state === "none" && <p className="mt-3 text-sm text-ink-muted">Update kernel berikutnya akan memunculkan permintaan reboot di sini dan sebagai penanda di bilah atas.</p>}
            {open && <ApproveRebootDialog status={reboot} onClose={() => setOpen(false)} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Status antrean latar hanya untuk admin/NOC (owner & super admin selalu boleh). */
function canSeeQueues(roles: readonly StaffRole[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
}

function QueueRow({ q }: { q: QueueStatus }) {
  return (
    <li className="border-b border-outline py-3 text-sm last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium text-ink">{q.label}</h3>
        <StatusTag meta={QUEUE_HEALTH[q.health]} />
      </div>
      <p className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-ink-muted tabular-nums">
        <span>Menunggu: {formatNumber(q.counts.waiting)}</span>
        <span>Aktif: {formatNumber(q.counts.active)}</span>
        <span>Tertunda: {formatNumber(q.counts.delayed)}</span>
        <span className={q.counts.failed > 0 ? "font-medium text-danger" : undefined}>Gagal: {formatNumber(q.counts.failed)}</span>
      </p>
      {q.reasons.length > 0 && <p className="mt-1 text-xs text-warning-ink">{q.reasons.join(" ")}</p>}
      {q.lastCompleted && (
        <p className="mt-1 text-xs text-ink-muted">
          Selesai terakhir: {formatDateTime(q.lastCompleted.at)} ({q.lastCompleted.job}
          {q.lastCompleted.durationMs !== null ? `, ${formatNumber(q.lastCompleted.durationMs)} ms` : ""})
        </p>
      )}
      {q.lastFailed && (
        <p className="mt-1 text-xs text-danger [overflow-wrap:anywhere]">
          Gagal terakhir: {formatDateTime(q.lastFailed.at)} ({q.lastFailed.job}): {q.lastFailed.reason}
        </p>
      )}
      {q.schedulers.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-ink-muted">
          {q.schedulers.map((s) => (
            <li key={s.id}>
              {s.job} ({s.schedule}): berikutnya {formatDateTime(s.nextRunAt)}, terakhir {formatDateTime(s.lastRunAt)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function QueueCard({ query }: { query: { data: QueueStatusReport | undefined; isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown } }) {
  const report = query.data;
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>Antrean &amp; job latar</CardTitle>
        {report && <StatusTag meta={report.available ? { label: "Valkey terhubung", family: "success" } : { label: "Valkey tidak terjangkau", family: "danger" }} />}
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <LoadingState label="Memuat status antrean…" />
        ) : query.isError || !report ? (
          <ErrorState title="Status antrean gagal dimuat" error={query.error} onRetry={() => void query.refetch()} />
        ) : !report.available ? (
          <p className="text-sm text-ink-muted">{report.error ?? "Status antrean tidak bisa dibaca."} Periksa container Valkey dan proses worker.</p>
        ) : (
          <>
            <ul>
              {report.queues.map((q) => (
                <QueueRow key={q.name} q={q} />
              ))}
            </ul>
            {report.billingRuns.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-1 text-sm font-semibold text-ink">Job harian penagihan (terakhir)</h3>
                <FactList facts={report.billingRuns.map((r) => ({ label: r.job, value: `${r.status} (${r.businessDate}, ${r.trigger}) mulai ${formatDateTime(r.startedAt)}` }))} />
              </div>
            )}
            <p className="mt-3 text-xs text-ink-muted">Hanya baca. Diperiksa {formatDateTime(report.checkedAt)}.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SystemPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles;
  // Sama dengan GET /api/system/status dan /api/system/queues (admin, NOC; owner & super admin selalu):
  // role lain langsung melihat ForbiddenState tanpa permintaan 403
  const canView = roles ? canSeeQueues(roles) : undefined;
  const { data, error, refetch } = useQuery({ ...systemStatusQuery, enabled: canView === true });
  const [manualRefresh, setManualRefresh] = useState(false);
  const queues = useQuery({ ...queueStatusQuery, enabled: canView === true });
  const verdictId = useId();
  // Antrean yang belum/gagal dimuat tidak ikut putusan; kartunya sendiri menampilkan keadaannya
  const verdict = data?.configured ? systemVerdict(data, queues.data ?? null) : null;

  return (
    <Page>
      <PageHeader
        title="Status Server"
        description="Backup malam ke NAS, uji restore, reboot setelah update kernel, dan antrean job latar. Data dari skrip di server dan Valkey, diperbarui otomatis."
        actions={
          canView && (
            <Button
              variant="outline"
              // Hanya berputar saat diklik: polling latar (30 dtk) tidak membuat tombol berkedip/nonaktif
              loading={manualRefresh}
              onClick={() => {
                setManualRefresh(true);
                void Promise.allSettled([refetch(), queues.refetch()]).finally(() => setManualRefresh(false));
              }}
            >
              <RefreshCw className="size-4" aria-hidden /> Periksa ulang
            </Button>
          )
        }
      />
      {me.isError && <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />}
      {canView === false && <ForbiddenState />}
      {(me.isPending || (canView && !data && !error)) && <LoadingState label="Memuat status server…" />}
      {error && <ErrorBlock error={error} onRetry={() => void refetch()} />}
      {verdict && (
        <section aria-labelledby={verdictId} className="mb-8 max-w-read">
          <h2 id={verdictId} className="sr-only">
            Ringkasan status server
          </h2>
          <StatusTag size="md" meta={{ label: verdict.label, family: verdict.family }} />
          <p className="mt-2 text-lg font-semibold text-ink">{verdict.sentence}</p>
        </section>
      )}
      {data && !data.configured && (
        <EmptyState icon={<HardDrive className="size-8" />} title="Folder status server belum dipasang">
          Isi <code>OMVI_HOST_STATUS_DIR</code> dan <code>OMVI_HOST_APPROVAL_DIR</code> di <code>.env.production</code> lalu jalankan ulang aplikasi (docs/deploy.md bagian 9-10).
        </EmptyState>
      )}
      {data?.configured && (
        <div className="grid gap-5 lg:grid-cols-2">
          <JobCard
            title="Backup malam ke NAS"
            job={data.backup}
            emptyHint="Belum ada hasil backup. Backup berjalan tiap malam pukul 02:00 WIB setelah timer dipasang (docs/deploy.md bagian 9)."
            facts={[
              { label: "Database", value: `${formatBytes(data.backup.dumpBytes)}${data.backup.tables !== null ? `, ${formatNumber(data.backup.tables)} tabel` : ""}` },
              { label: "File upload", value: data.backup.storageFiles === null ? "–" : `${formatNumber(data.backup.storageFiles)} file` },
              { label: ".env.production ikut dibackup", value: data.backup.envIncluded === null ? "–" : data.backup.envIncluded ? "Ya" : "Tidak" },
              ...(data.backup.keep ? [{ label: "Retensi", value: data.backup.keep }] : []),
            ]}
          />
          <JobCard
            title="Uji restore mingguan"
            job={data.restoreTest}
            emptyHint="Belum ada hasil uji restore. Berjalan tiap Minggu pukul 04:00 WIB."
            facts={[
              ...(data.restoreTest.tables !== null ? [{ label: "Tabel dicocokkan", value: formatNumber(data.restoreTest.tables) }] : []),
              { label: ".env.production ada di snapshot", value: data.restoreTest.envIncluded === null ? "–" : data.restoreTest.envIncluded ? "Ya" : "Tidak" },
            ]}
          />
          <div className="lg:col-span-2">
            <RebootCard reboot={data.reboot} canApprove={data.canApprove && canSeeReboot(roles ?? [])} />
          </div>
        </div>
      )}
      {canView && (
        <div className="mt-5">
          <QueueCard query={queues} />
        </div>
      )}
    </Page>
  );
}
