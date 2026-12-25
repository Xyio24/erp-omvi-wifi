/**
 * Penagihan: daftar kerja admin untuk isolir jatuh tempo, reminder hari ini, kandidat cabut, dan
 * riwayat job harian (apps/worker). Menggantikan sheet "C. Masa Isolir" dan "REMINDER ISOLIR H-1/H-2".
 * Isolir memakai alur manual yang sama dengan profil pelanggan (PATCH /subscriptions/:id).
 */
import {
  addDays,
  BILLING_JOB_LABELS,
  BILLING_JOB_NAMES,
  canUseWorkOrders,
  formatRupiah,
  ISOLATION_AGE_LABELS,
  ISOLATION_MODE_LABELS,
  MAX_ISOLATION_DEFERRAL_DAYS,
  todayLocal,
  validateIsolationDeferral,
  woPermissions,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AlarmClockOff, CalendarClock, CheckCheck, Copy, HardHat, MessageCircle, Play, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  focusWhenLost,
  ForbiddenState,
  Input,
  LoadingState,
  ModeStrip,
  PageHeader,
  Select,
  Stat,
  StatRow,
  StatusTag,
  TabPanel,
  Tabs,
  Textarea,
  type Column,
  type TabItem,
} from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
import { deviceModeEntries, useDeviceModes } from "../../lib/device-modes";
import {
  BILLING_KEYS,
  billingDismantleQuery,
  billingIsolationQuery,
  billingJobRunsQuery,
  billingOverviewQuery,
  billingRemindersQuery,
  meQuery,
  useApiMutation,
} from "../../lib/queries";
import { OUTBOX_STATUS } from "../../lib/status";
import type {
  BillingDeferredRow,
  BillingDismantleRow,
  BillingIsolationRow,
  BillingJobNameKey,
  BillingJobRun,
  BillingOverview,
  BillingReminderRow,
  StaffRole,
} from "../../lib/types";
import { formatDate, formatDateTime } from "../../lib/utils";
import type { BillingTab } from "./search";
import { isolatedMeta, JOB_RUN_STATUS, NO_PHONE, NOT_CREATED, overdueMeta } from "./status";

/** Owner & super admin selalu boleh (sama dengan requireRole di API). */
const hasAny = (roles: readonly StaffRole[], allowed: StaffRole[]) => roles.some((r) => r === "owner" || r === "super_admin" || allowed.includes(r));

const COUNT_LABELS: Record<string, string> = {
  candidates: "kandidat",
  deferred: "ditunda",
  isolated: "diisolir",
  skipped: "dilewati",
  failed: "gagal",
  networkFailed: "antrean router gagal",
  notified: "pesan isolir",
  notifySkipped: "pesan isolir dilewati",
  due: "jatuh tempo",
  created: "pesan dibuat",
  exists: "sudah ada",
  noPhone: "tanpa nomor WA",
  dismantleCandidates: "kandidat cabut",
  agingUnder6Months: "isolir < 6 bln",
  agingOver6Months: "isolir ≥ 6 bln",
  outstanding: "tertunggak (Rp)",
};

const NOTE = "max-w-read text-sm text-ink-muted";
const CELL_LINK = "inline-flex items-baseline gap-1.5 font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:items-center";

export function BillingPage() {
  const search = useSearch({ from: "/app/penagihan" });
  const navigate = useNavigate({ from: "/penagihan" });
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  // Sama dengan canView di API (admin, kasir; owner dan super admin selalu): peran lain tidak memicu permintaan 403
  const canView = hasAny(roles, ["admin", "kasir"]);
  const overview = useQuery({ ...billingOverviewQuery, enabled: canView });
  const [runOpen, setRunOpen] = useState(false);
  const canRun = hasAny(roles, ["admin"]);
  const c = overview.data?.counts;

  if (me.isPending) return <LoadingState label="Memuat…" />;
  if (me.isError)
    return (
      <Page>
        <PageHeader title="Penagihan" />
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      </Page>
    );
  if (!canView)
    return (
      <Page>
        <PageHeader title="Penagihan" />
        <ForbiddenState message="Penagihan hanya untuk kasir, admin, super admin, dan owner." />
      </Page>
    );

  const tabs: TabItem<BillingTab>[] = [
    { key: "isolasi", label: "Kandidat isolir", badge: c?.isolationCandidates },
    { key: "reminder", label: "Reminder hari ini", badge: c?.remindersDue },
    { key: "cabut", label: "Kandidat cabut", badge: c?.dismantleCandidates },
    { key: "riwayat", label: "Riwayat job" },
  ];

  return (
    <Page>
      <PageHeader
        title="Penagihan"
        description="Isolir jatuh tempo, reminder H-n, dan kandidat cabut. Job harian dijalankan worker; perintah ke router tetap lewat antrean aman (dry-run sampai mode live dinyalakan)."
        actions={
          <>
            <HelpLink target={canRun ? "penagihanAdmin" : "penagihanKasir"} />
            {canRun && (
              <Button onClick={() => setRunOpen(true)}>
                <Play className="size-4" aria-hidden /> Jalankan sekarang
              </Button>
            )}
          </>
        }
      />
      <section aria-label="Ringkasan penagihan">
        {overview.isError ? (
          <ErrorBlock error={overview.error} onRetry={() => void overview.refetch()} />
        ) : overview.data ? (
          <OverviewStrip data={overview.data} />
        ) : (
          <LoadingState label="Memuat ringkasan penagihan…" />
        )}
      </section>
      <Tabs idBase="penagihan" label="Daftar penagihan" items={tabs} value={search.tab} onChange={(tab) => void navigate({ search: { tab } })} className="mt-8" />
      <TabPanel idBase="penagihan" tabKey={search.tab} className="mt-4">
        {search.tab === "isolasi" && <IsolationTab roles={roles} />}
        {search.tab === "reminder" && <RemindersTab />}
        {search.tab === "cabut" && <DismantleTab roles={roles} />}
        {search.tab === "riwayat" && <RunsTab />}
      </TabPanel>
      {runOpen && <RunNowDialog onClose={() => setRunOpen(false)} onQueued={() => void navigate({ search: { tab: "riwayat" } })} />}
    </Page>
  );
}

function OverviewStrip({ data }: { data: BillingOverview }) {
  return (
    <StatRow>
      <Stat
        label="Mode isolir"
        value={ISOLATION_MODE_LABELS[data.isolation.mode]}
        hint={data.isolation.mode === "auto" ? `Job mengisolir otomatis pukul ${data.schedule.isolationRunAt}` : "Isolir hanya lewat tombol di ERP"}
      />
      <Stat
        label="Jadwal job harian"
        value={data.schedule.enabled ? "Aktif" : "Dimatikan"}
        hint={`Isolir ${data.schedule.isolationRunAt}, reminder ${data.schedule.remindersAt} WIB`}
      />
      <Stat
        label="Reminder hari ini"
        value={String(data.counts.remindersDue)}
        hint={data.whatsappAutoEnabled ? "Kirim otomatis WhatsApp aktif" : `${data.counts.remindersPending} menunggu kirim manual`}
      />
      <Stat
        label="Layanan isolir"
        value={String(data.counts.isolatedTotal)}
        hint={`${data.counts.dismantleCandidates} melewati batas ${data.schedule.dismantleCandidateMonths} bulan`}
      />
    </StatRow>
  );
}

/** Tombol dengan aria-label persis ini (pencocokan teks, bukan selektor CSS, supaya nama pelanggan apa pun aman). */
function buttonLabelled(label: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>("button[aria-label]")].find((b) => b.getAttribute("aria-label") === label) ?? null;
}

/** Tautan profil pelanggan di tab yang sedang tampil (target fokus setelah tombol aksi barisnya hilang). */
function customerLink(customerId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[role="tabpanel"] a[href="/customers/${customerId}"]`) ?? document.querySelector<HTMLElement>(`a[href="/customers/${customerId}"]`);
}

function CustomerCell({ code, name, customerId }: { code: string; name: string; customerId: string }) {
  return (
    <Link to="/customers/$customerId" params={{ customerId }} className={CELL_LINK}>
      {name} <span className="font-mono text-xs font-normal text-ink-muted">{code}</span>
    </Link>
  );
}

// ---------------------------------------------------------------------------
// Kandidat isolir
// ---------------------------------------------------------------------------
function IsolationTab({ roles }: { roles: readonly StaffRole[] }) {
  const { data, isLoading, isError, error, refetch } = useQuery(billingIsolationQuery);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [defer, setDefer] = useState<BillingIsolationRow | BillingDeferredRow | null>(null);
  const canIsolate = hasAny(roles, ["admin"]);
  const canDefer = hasAny(roles, ["admin", "kasir"]);

  if (isLoading) return <LoadingState label="Memuat kandidat isolir…" rows={4} />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => void refetch()} />;
  const rows = data.candidates;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.subscriptionId));
  const chosen = rows.filter((r) => selected.has(r.subscriptionId));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const columns: Column<BillingIsolationRow>[] = [
    ...(canIsolate
      ? [
          {
            key: "pilih",
            header: <span className="sr-only">Pilih</span>,
            // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
            headerClassName: "relative",
            mobile: "title" as const,
            className: "w-10",
            cell: (r: BillingIsolationRow) => (
              // Label relatif berukuran 44px di layar sentuh: seluruh area bisa diketuk dan teks sr-only tetap di dalamnya
              <label className="relative inline-flex min-h-6 min-w-6 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 rounded-chip accent-primary-strong"
                  checked={selected.has(r.subscriptionId)}
                  onChange={() => toggle(r.subscriptionId)}
                />
                <span className="sr-only">Pilih {r.customerName}</span>
              </label>
            ),
          },
        ]
      : []),
    { key: "pelanggan", header: "Pelanggan", mobile: "title", cell: (r) => <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} /> },
    { key: "paket", header: "Paket", cell: (r) => `${r.packageName}, ${formatRupiah(r.price)}` },
    { key: "jatuh-tempo", header: "Jatuh tempo", cell: (r) => formatDate(r.nextDueDate) },
    { key: "lewat", header: "Lewat", mobile: "title", cell: (r) => <StatusTag meta={overdueMeta(r.daysOverdue)} /> },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (r) =>
        canDefer ? (
          <Button size="sm" variant="outline" onClick={() => setDefer(r)} aria-label={`Tunda isolir ${r.customerName}`}>
            <AlarmClockOff className="size-3.5" aria-hidden /> Tunda
          </Button>
        ) : null,
    },
  ];

  const deferredColumns: Column<BillingDeferredRow>[] = [
    { key: "pelanggan", header: "Pelanggan", mobile: "title", cell: (r) => <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} /> },
    { key: "jatuh-tempo", header: "Jatuh tempo", cell: (r) => formatDate(r.nextDueDate) },
    { key: "sampai", header: "Ditunda sampai", mobile: "title", cell: (r) => formatDate(r.deferredUntil) },
    { key: "alasan", header: "Alasan", cell: (r) => r.deferReason ?? "–" },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (r) =>
        canDefer ? (
          <Button size="sm" variant="ghost" onClick={() => setDefer(r)} aria-label={`Ubah tunda isolir ${r.customerName}`}>
            Ubah
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-4">
      <p className={NOTE}>
        Layanan aktif (bukan fasum) yang sudah lewat jatuh tempo{data.graceDays > 0 ? ` + ${data.graceDays} hari toleransi` : ""} dan tidak sedang ditunda.{" "}
        {data.mode === "auto"
          ? "Mode otomatis: job harian mengisolir daftar ini; admin juga bisa mengisolir sekarang."
          : "Mode manual: tidak ada yang diisolir otomatis, admin memilih dari daftar ini."}
      </p>
      {rows.length === 0 ? (
        <EmptyState icon={<ShieldAlert className="size-8" />} title="Tidak ada kandidat isolir">
          Semua layanan aktif belum lewat jatuh tempo, ditunda, atau fasum.
        </EmptyState>
      ) : (
        <>
          {canIsolate && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button variant="danger" disabled={chosen.length === 0} onClick={() => setConfirm(true)}>
                <ShieldAlert className="size-4" aria-hidden /> Isolir terpilih ({chosen.length})
              </Button>
              <Checkbox
                label="Pilih semua"
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.subscriptionId)))}
              />
              <span className="text-xs text-ink-muted">Setiap layanan memakai alur isolir manual yang sama dengan profil pelanggan (riwayat isolir dan audit).</span>
            </div>
          )}
          <DataTable
            label="Kandidat isolir"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.subscriptionId}
            isSelected={(r) => selected.has(r.subscriptionId)}
          />
        </>
      )}

      {data.deferred.length > 0 && (
        <section aria-labelledby="penagihan-ditunda" className="space-y-2 pt-4">
          <h2 id="penagihan-ditunda" className="text-base font-semibold text-ink">
            Ditunda isolirnya ({data.deferred.length})
          </h2>
          <DataTable label="Layanan yang ditunda isolirnya" columns={deferredColumns} rows={data.deferred} rowKey={(r) => r.subscriptionId} />
        </section>
      )}

      {confirm && (
        <IsolateDialog
          rows={chosen}
          roles={roles}
          onClose={() => setConfirm(false)}
          onDone={() => {
            setConfirm(false);
            setSelected(new Set());
          }}
        />
      )}
      {defer && (
        <DeferDialog
          row={defer}
          onClose={() => setDefer(null)}
          // Setelah simpan atau batal tunda baris pindah antara Kandidat isolir dan Ditunda, jadi tombol pembukanya
          // hilang: fokus ke tombol baris itu di tempat barunya, atau ke tautan pelanggannya
          returnFocus={() =>
            buttonLabelled(`Ubah tunda isolir ${defer.customerName}`) ?? buttonLabelled(`Tunda isolir ${defer.customerName}`) ?? customerLink(defer.customerId)
          }
        />
      )}
    </div>
  );
}

function IsolateDialog({ rows, roles, onClose, onDone }: { rows: BillingIsolationRow[]; roles: readonly StaffRole[]; onClose: () => void; onDone: () => void }) {
  const [progress, setProgress] = useState<{ done: number; failed: string[] } | null>(null);
  // Hanya admin yang membuka dialog ini; hook sendiri menolak peran tanpa akses mode perangkat
  const modes = useDeviceModes(roles);
  const routers = modes ? deviceModeEntries(modes).filter((d) => d.kind === "Router") : undefined;
  const run = useApiMutation({
    fn: async () => {
      const failed: string[] = [];
      let done = 0;
      for (const r of rows) {
        try {
          await api(`/subscriptions/${r.subscriptionId}`, {
            method: "PATCH",
            body: { status: "isolated", reason: "Jatuh tempo terlewati (isolir dari menu Penagihan)" },
          });
          done += 1;
        } catch (e) {
          failed.push(`${r.customerCode}: ${errorMessage(e)}`);
        }
        setProgress({ done, failed: [...failed] });
      }
      return { done, failed };
    },
    invalidate: BILLING_KEYS,
    success: (r) => (r.failed.length ? `${r.done} diisolir, ${r.failed.length} gagal` : `${r.done} layanan diisolir`),
    onSuccess: (r) => {
      if (r.failed.length === 0) onDone();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Isolir ${rows.length} layanan?`}
      description="Status layanan menjadi Isolir dan perintah ke router diantrekan. Selama mode router masih dry-run, perintah hanya dicatat."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={run.isPending}>
            {run.isSuccess ? "Tutup" : "Batal"}
          </Button>
          {!run.isSuccess && (
            <Button variant="danger" loading={run.isPending} onClick={() => run.mutate(undefined)}>
              Isolir sekarang
            </Button>
          )}
        </>
      }
    >
      <ModeStrip devices={routers} className="mb-3" />
      <ul className="max-h-60 divide-y divide-outline overflow-y-auto text-sm text-ink">
        {rows.map((r) => (
          <li key={r.subscriptionId} className="py-1.5">
            {r.customerName} <span className="text-ink-soft">({r.customerCode}), lewat {r.daysOverdue} hari</span>
          </li>
        ))}
      </ul>
      {progress && (
        <div role="status" className="mt-3 space-y-1 text-sm">
          <p className="text-ink">
            Berhasil {progress.done} dari {rows.length}.
          </p>
          {progress.failed.map((f) => (
            <p key={f} className="text-danger">
              {f}
            </p>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function DeferDialog({
  row,
  onClose,
  returnFocus,
}: {
  row: BillingIsolationRow | BillingDeferredRow;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const today = todayLocal();
  const existing = "deferredUntil" in row ? row : null;
  const [until, setUntil] = useState(existing?.deferredUntil ?? addDays(today, 7));
  const [reason, setReason] = useState(existing?.deferReason ?? "");
  const problem = validateIsolationDeferral(until, today);
  const save = useApiMutation({
    fn: () => api(`/subscriptions/${row.subscriptionId}/isolation-deferral`, { method: "PUT", body: { until, reason } }),
    invalidate: BILLING_KEYS,
    success: "Isolir ditunda",
    onSuccess: onClose,
  });
  const clear = useApiMutation({
    fn: () => api(`/subscriptions/${row.subscriptionId}/isolation-deferral`, { method: "DELETE" }),
    invalidate: BILLING_KEYS,
    success: "Tunda isolir dibatalkan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      returnFocus={returnFocus}
      title="Tunda isolir"
      description={`${row.customerName} (${row.customerCode}). Layanan tidak muncul di kandidat dan dilewati isolir otomatis sampai tanggal ini.`}
      footer={
        <>
          {existing && (
            <Button variant="outline" className="sm:mr-auto" loading={clear.isPending} onClick={() => clear.mutate(undefined)}>
              Batalkan tunda
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={Boolean(problem) || reason.trim().length < 3} onClick={() => save.mutate(undefined)}>
            Simpan
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Tunda sampai tanggal" hint={`Maksimal ${MAX_ISOLATION_DEFERRAL_DAYS} hari dari hari ini`} error={problem ?? undefined}>
          {(id, describedBy) => (
            <Input
              id={id}
              type="date"
              aria-describedby={describedBy}
              aria-invalid={problem ? true : undefined}
              min={today}
              max={addDays(today, MAX_ISOLATION_DEFERRAL_DAYS)}
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          )}
        </Field>
        <Field label="Alasan (wajib)" hint="Minimal 3 huruf">
          {(id, describedBy) => (
            <Textarea id={id} rows={2} aria-describedby={describedBy} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. pelanggan minta bayar setelah gajian" />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reminder hari ini
// ---------------------------------------------------------------------------
function RemindersTab() {
  const { data, isLoading, isError, error, refetch } = useQuery(billingRemindersQuery);
  const markSent = useApiMutation({
    fn: (id: string) => api(`/messages/${id}/mark-sent`, { method: "POST" }),
    invalidate: BILLING_KEYS,
    success: "Ditandai terkirim",
  });
  if (isLoading) return <LoadingState label="Memuat reminder hari ini…" rows={4} />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => void refetch()} />;

  const columns: Column<BillingReminderRow>[] = [
    { key: "pelanggan", header: "Pelanggan", mobile: "title", cell: (r) => <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} /> },
    { key: "jatuh-tempo", header: "Jatuh tempo", cell: (r) => formatDate(r.nextDueDate) },
    { key: "reminder", header: "Reminder", cell: (r) => `H-${r.offsetDays}` },
    {
      key: "status",
      header: "Status pesan",
      mobile: "title",
      cell: (r) => {
        const m = r.message;
        if (!m) return <StatusTag meta={r.hasPhone ? NOT_CREATED : NO_PHONE} />;
        return (
          <div className="flex flex-col items-start gap-0.5">
            <StatusTag map={OUTBOX_STATUS} value={m.status} />
            {m.holdReason && <span className="text-xs text-ink-muted">{m.holdReason}</span>}
            {m.lastError && <span className="text-xs text-danger">{m.lastError}</span>}
            {m.sentAt && <span className="text-xs text-ink-muted">{formatDateTime(m.sentAt)}</span>}
          </div>
        );
      },
    },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (r) => {
        const m = r.message;
        const actionable = m && (m.status === "manual_pending" || m.status === "held" || m.status === "queued" || m.status === "failed");
        if (!m || !actionable) return null;
        return (
          <div className="flex flex-wrap justify-end gap-1.5">
            {m.waMeLink && (
              <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)} aria-label={`Buka WhatsApp ${r.customerName}`}>
                <MessageCircle className="size-3.5" aria-hidden /> WhatsApp
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)} aria-label={`Salin pesan ${r.customerName}`}>
              <Copy className="size-3.5" aria-hidden /> Salin
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={markSent.isPending && markSent.variables === m.id}
              // Setelah ditandai, kelompok tombol baris ini hilang: fokus ke tautan pelanggan di baris yang sama
              onClick={() => markSent.mutate(m.id, { onSuccess: () => focusWhenLost(() => customerLink(r.customerId)) })}
              aria-label={`Tandai terkirim ${r.customerName}`}
            >
              <CheckCheck className="size-3.5" aria-hidden /> Terkirim
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <p className={NOTE}>
        Layanan yang jatuh tempo H-{data.offsetsDays.join(" / H-")} dari hari ini. Pesan dibuat job harian pukul {data.sendAt} WIB (atau lewat Jalankan sekarang) dan tidak pernah dibuat dua kali.{" "}
        {data.whatsappAutoEnabled ? "Kirim otomatis WhatsApp aktif." : "Kirim otomatis WhatsApp mati: kirim manual dengan tombol WhatsApp atau Salin di setiap baris."}
      </p>
      <DataTable
        label="Reminder hari ini"
        columns={columns}
        rows={data.items}
        rowKey={(r) => `${r.subscriptionId}-${r.offsetDays}`}
        empty={
          <EmptyState icon={<CalendarClock className="size-8" />} title="Tidak ada reminder hari ini">
            Tidak ada layanan aktif yang jatuh tempo pada H-{data.offsetsDays.join(" atau H-")}.
          </EmptyState>
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kandidat cabut + umur isolir
// ---------------------------------------------------------------------------
function DismantleTab({ roles }: { roles: readonly StaffRole[] }) {
  const { data, isLoading, isError, error, refetch } = useQuery(billingDismantleQuery);
  const navigate = useNavigate();
  const canCreate = hasAny(roles, ["admin"]);
  // Kasir tidak punya menu Work Order: kodenya ditampilkan tanpa tautan ke halaman yang akan menolaknya
  const canOpenWo = canUseWorkOrders(woPermissions(roles));
  const create = useApiMutation({
    fn: (r: { subscriptionId: string; isolatedSince: string }) =>
      api<{ id: string }>("/work-orders", {
        method: "POST",
        body: {
          type: "dismantle",
          payload: { subscriptionId: r.subscriptionId, reason: `Isolir sejak ${formatDate(r.isolatedSince)} melewati batas masa isolir` },
        },
      }),
    invalidate: BILLING_KEYS,
    success: "WO Dismantle dibuat",
    onSuccess: (wo) => void navigate({ to: "/work-orders/$woId", params: { woId: wo.id } }),
  });
  if (isLoading) return <LoadingState label="Memuat kandidat cabut…" rows={4} />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => void refetch()} />;

  const columns: Column<BillingDismantleRow>[] = [
    { key: "pelanggan", header: "Pelanggan", mobile: "title", cell: (r) => <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} /> },
    { key: "paket", header: "Paket", cell: (r) => `${r.packageName}, ${formatRupiah(r.price)}` },
    { key: "sejak", header: "Isolir sejak", cell: (r) => formatDate(r.isolatedSince) },
    { key: "batas", header: "Batas", cell: (r) => formatDate(r.deadline) },
    { key: "lama", header: "Lama", mobile: "title", cell: (r) => <StatusTag meta={isolatedMeta(r.monthsIsolated)} /> },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (r) =>
        r.dismantleWo ? (
          canOpenWo ? (
            <Link to="/work-orders/$woId" params={{ woId: r.dismantleWo.id }} className={`${CELL_LINK} font-mono text-sm`}>
              {r.dismantleWo.code}
            </Link>
          ) : (
            <span className="font-mono text-sm text-ink">{r.dismantleWo.code}</span>
          )
        ) : canCreate ? (
          <Button
            size="sm"
            variant="outline"
            loading={create.isPending && create.variables?.subscriptionId === r.subscriptionId}
            onClick={() => create.mutate(r)}
            aria-label={`Buat WO Dismantle ${r.customerName}`}
          >
            <HardHat className="size-3.5" aria-hidden /> Buat WO Dismantle
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-6">
      <StatRow>
        {data.aging.groups.map((g) => (
          <Stat key={g.group} label={ISOLATION_AGE_LABELS[g.group]} value={`${g.count} layanan`} hint={`Perkiraan tagihan ${formatRupiah(g.outstanding)}`} />
        ))}
        <Stat label="Total layanan isolir" value={`${data.aging.total.count} layanan`} hint={`Perkiraan tagihan ${formatRupiah(data.aging.total.outstanding)} (1 periode per layanan)`} />
      </StatRow>
      <p className={NOTE}>
        Layanan yang diisolir lebih dari {data.months} bulan. WO Dismantle tidak pernah dibuat otomatis: admin memutuskan per layanan setelah pelanggan dihubungi.
      </p>
      <DataTable
        label="Kandidat cabut"
        columns={columns}
        rows={data.candidates}
        rowKey={(r) => r.subscriptionId}
        empty={
          <EmptyState icon={<HardHat className="size-8" />} title="Belum ada kandidat cabut">
            Tidak ada layanan isolir yang melewati batas {data.months} bulan.
          </EmptyState>
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Riwayat job
// ---------------------------------------------------------------------------
function describeCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts).map(([k, v]) => `${COUNT_LABELS[k] ?? k} ${v}`);
  return parts.length ? parts.join(", ") : "–";
}

const RUN_COLUMNS: Column<BillingJobRun>[] = [
  { key: "mulai", header: "Mulai", cell: (r) => formatDateTime(r.startedAt) },
  { key: "job", header: "Job", mobile: "title", cell: (r) => <span className="font-medium text-ink">{BILLING_JOB_LABELS[r.name]}</span> },
  { key: "tanggal", header: "Tanggal", cell: (r) => formatDate(r.businessDate) },
  { key: "pemicu", header: "Pemicu", cell: (r) => (r.trigger === "schedule" ? "Jadwal" : `Manual${r.requestedByName ? `, ${r.requestedByName}` : ""}`) },
  { key: "status", header: "Status", mobile: "title", cell: (r) => <StatusTag meta={JOB_RUN_STATUS[r.status]} /> },
  {
    key: "hasil",
    header: "Hasil",
    cell: (r) => <span className={r.error ? "text-xs text-danger" : "text-xs text-ink-muted"}>{r.error ?? describeCounts(r.counts)}</span>,
  },
];

function RunsTab() {
  const { data, isLoading, isError, error, refetch } = useQuery(billingJobRunsQuery);
  if (isLoading) return <LoadingState label="Memuat riwayat job…" rows={4} />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => void refetch()} />;
  return (
    <div className="space-y-4">
      <p className={NOTE}>
        {data.schedule.enabled
          ? `Terjadwal setiap hari: isolir pukul ${data.schedule.isolationRunAt}, reminder pukul ${data.schedule.remindersAt} (WIB). Satu job hanya satu kali per tanggal.`
          : "Penjadwal dimatikan di Pengaturan › Job harian penagihan; hanya Jalankan sekarang yang aktif."}
      </p>
      <DataTable
        label="Riwayat job"
        columns={RUN_COLUMNS}
        rows={data.items}
        rowKey={(r) => r.id}
        empty={<EmptyState title="Belum ada riwayat job">Job pertama akan tercatat setelah worker menjalankannya atau setelah Jalankan sekarang.</EmptyState>}
      />
    </div>
  );
}

function RunNowDialog({ onClose, onQueued }: { onClose: () => void; onQueued: () => void }) {
  const [job, setJob] = useState<BillingJobNameKey | "all">("all");
  const run = useApiMutation({
    fn: () => api<{ queued: boolean }>("/billing/run", { method: "POST", body: { job } }),
    invalidate: BILLING_KEYS,
    success: "Job dimasukkan ke antrean worker; hasilnya muncul di Riwayat job",
    onSuccess: () => {
      onClose();
      onQueued();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Jalankan job sekarang"
      description="Menjalankan job untuk tanggal hari ini lewat worker. Aman diulang: isolir hanya untuk layanan yang masih memenuhi aturan dan reminder tidak pernah dobel."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button loading={run.isPending} onClick={() => run.mutate(undefined)}>
            <Play className="size-4" aria-hidden /> Jalankan
          </Button>
        </>
      }
    >
      <Field label="Job">
        {(id) => (
          <Select id={id} value={job} onChange={(e) => setJob(e.target.value as BillingJobNameKey | "all")}>
            <option value="all">Semua job (isolir, reminder, batas masa isolir)</option>
            {BILLING_JOB_NAMES.map((n) => (
              <option key={n} value={n}>
                {BILLING_JOB_LABELS[n]}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </Dialog>
  );
}
