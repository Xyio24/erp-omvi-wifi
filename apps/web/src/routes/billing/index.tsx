/**
 * Penagihan: daftar kerja admin untuk isolir jatuh tempo, reminder hari ini, kandidat cabut, dan
 * riwayat job harian (apps/worker). Menggantikan sheet "C. Masa Isolir" dan "REMINDER ISOLIR H-1/H-2".
 * Isolir memakai alur manual yang sama dengan profil pelanggan (PATCH /subscriptions/:id).
 */
import {
  addDays,
  BILLING_JOB_LABELS,
  BILLING_JOB_NAMES,
  BILLING_JOB_STATUS_LABELS,
  formatRupiah,
  ISOLATION_AGE_LABELS,
  ISOLATION_MODE_LABELS,
  MAX_ISOLATION_DEFERRAL_DAYS,
  OUTBOX_STATUS_LABELS,
  todayLocal,
  validateIsolationDeferral,
} from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { AlarmClockOff, CalendarClock, CheckCheck, Copy, ExternalLink, HardHat, Play, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  Tabs,
  Textarea,
  type TabItem,
} from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { copyWithToast, openWhatsApp } from "../../lib/clipboard";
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
import type {
  BillingDeferredRow,
  BillingIsolationRow,
  BillingJobNameKey,
  BillingJobRun,
  BillingOverview,
  BillingReminderRow,
  OutboxStatus,
  StaffRole,
} from "../../lib/types";
import { cn, formatDate, formatDateTime } from "../../lib/utils";
import type { BillingTab } from "./search";

/** Owner & super admin selalu boleh (sama dengan requireRole di API). */
const hasAny = (roles: readonly StaffRole[], allowed: StaffRole[]) => roles.some((r) => r === "owner" || r === "super_admin" || allowed.includes(r));

const REMINDER_TONE: Record<OutboxStatus, "slate" | "green" | "red" | "amber" | "blue" | "purple"> = {
  queued: "blue",
  held: "amber",
  sending: "blue",
  sent: "green",
  failed: "red",
  manual_pending: "purple",
  manual_done: "green",
  cancelled: "slate",
};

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

export function BillingPage() {
  const search = useSearch({ from: "/app/penagihan" });
  const navigate = useNavigate({ from: "/penagihan" });
  const { data: me } = useQuery(meQuery);
  const roles = me?.roles ?? [];
  const overview = useQuery(billingOverviewQuery);
  const [runOpen, setRunOpen] = useState(false);
  const canRun = hasAny(roles, ["admin"]);
  const c = overview.data?.counts;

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
                <Play className="size-4" /> Jalankan sekarang
              </Button>
            )}
          </>
        }
      />
      {overview.isError && <ErrorBlock error={overview.error} onRetry={() => overview.refetch()} />}
      {overview.data && <OverviewStrip data={overview.data} />}
      <Tabs items={tabs} value={search.tab} onChange={(tab) => void navigate({ search: { tab } })} className="mt-6" />
      <div className="mt-4">
        {search.tab === "isolasi" && <IsolationTab roles={roles} />}
        {search.tab === "reminder" && <RemindersTab />}
        {search.tab === "cabut" && <DismantleTab roles={roles} />}
        {search.tab === "riwayat" && <RunsTab />}
      </div>
      {runOpen && <RunNowDialog onClose={() => setRunOpen(false)} onQueued={() => void navigate({ search: { tab: "riwayat" } })} />}
    </Page>
  );
}

function OverviewStrip({ data }: { data: BillingOverview }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <Stat
        label="Mode isolir"
        value={<Badge tone={data.isolation.mode === "auto" ? "amber" : "brand"}>{ISOLATION_MODE_LABELS[data.isolation.mode]}</Badge>}
        hint={data.isolation.mode === "auto" ? `Job mengisolir otomatis pukul ${data.schedule.isolationRunAt}` : "Isolir hanya lewat tombol di ERP"}
      />
      <Stat
        label="Jadwal job harian"
        value={data.schedule.enabled ? <Badge tone="green">Aktif</Badge> : <Badge tone="slate">Dimatikan</Badge>}
        hint={`Isolir ${data.schedule.isolationRunAt} · reminder ${data.schedule.remindersAt} WIB`}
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
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <Card>
      <CardContent className="py-3">
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <div className="mt-1 text-lg font-semibold text-slate-900">{value}</div>
        {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function CustomerCell({ code, name, customerId }: { code: string; name: string; customerId: string }) {
  return (
    <Link to="/customers/$customerId" params={{ customerId }} className="font-medium text-brand-800 hover:underline">
      {name} <span className="font-normal text-slate-500">({code})</span>
    </Link>
  );
}

function TableShell({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className="w-full min-w-[40rem] text-sm">
        <thead className="border-b border-slate-100 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={`${h}-${i}`} className="px-3 py-2">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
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

  if (isLoading) return <LoadingBlock />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => refetch()} />;
  const rows = data.candidates;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.subscriptionId));
  const chosen = rows.filter((r) => selected.has(r.subscriptionId));
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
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
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="danger" disabled={chosen.length === 0} onClick={() => setConfirm(true)}>
                <ShieldAlert className="size-4" /> Isolir terpilih ({chosen.length})
              </Button>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  className="size-4 rounded border-slate-300"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.subscriptionId)))}
                />
                Pilih semua
              </label>
              <span className="text-xs text-slate-500">Setiap layanan memakai alur isolir manual yang sama dengan profil pelanggan (riwayat isolir & audit).</span>
            </div>
          )}
          <TableShell head={[...(canIsolate ? [""] : []), "Pelanggan", "Paket", "Jatuh tempo", "Lewat", ""]}>
            {rows.map((r) => (
              <tr key={r.subscriptionId}>
                {canIsolate && (
                  <td className="w-8 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Pilih ${r.customerName}`}
                      checked={selected.has(r.subscriptionId)}
                      onChange={() => toggle(r.subscriptionId)}
                      className="size-4 rounded border-slate-300"
                    />
                  </td>
                )}
                <td className="px-3 py-2">
                  <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} />
                </td>
                <td className="px-3 py-2 text-slate-600">
                  {r.packageName} · {formatRupiah(r.price)}
                </td>
                <td className="px-3 py-2 text-slate-600">{formatDate(r.nextDueDate)}</td>
                <td className="px-3 py-2">
                  <Badge tone={r.daysOverdue >= 7 ? "red" : "amber"}>{r.daysOverdue} hari</Badge>
                </td>
                <td className="px-3 py-2 text-right">
                  {canDefer && (
                    <Button size="sm" variant="outline" onClick={() => setDefer(r)}>
                      <AlarmClockOff className="size-3.5" /> Tunda
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </TableShell>
        </>
      )}

      {data.deferred.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-800">Ditunda isolirnya ({data.deferred.length})</h3>
          <TableShell head={["Pelanggan", "Jatuh tempo", "Ditunda sampai", "Alasan", ""]}>
            {data.deferred.map((r) => (
              <tr key={r.subscriptionId}>
                <td className="px-3 py-2">
                  <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} />
                </td>
                <td className="px-3 py-2 text-slate-600">{formatDate(r.nextDueDate)}</td>
                <td className="px-3 py-2 text-slate-600">{formatDate(r.deferredUntil)}</td>
                <td className="px-3 py-2 text-slate-600">{r.deferReason ?? "–"}</td>
                <td className="px-3 py-2 text-right">
                  {canDefer && (
                    <Button size="sm" variant="ghost" onClick={() => setDefer(r)}>
                      Ubah
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </TableShell>
        </div>
      )}

      {confirm && (
        <IsolateDialog
          rows={chosen}
          onClose={() => setConfirm(false)}
          onDone={() => {
            setConfirm(false);
            setSelected(new Set());
          }}
        />
      )}
      {defer && <DeferDialog row={defer} onClose={() => setDefer(null)} />}
    </div>
  );
}

function IsolateDialog({ rows, onClose, onDone }: { rows: BillingIsolationRow[]; onClose: () => void; onDone: () => void }) {
  const [progress, setProgress] = useState<{ done: number; failed: string[] } | null>(null);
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
      description="Status layanan menjadi Isolir dan perintah ke MikroTik diantrekan (dry-run bila mode live belum dinyalakan)."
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
      <ul className="max-h-60 space-y-1 overflow-y-auto text-sm text-slate-700">
        {rows.map((r) => (
          <li key={r.subscriptionId}>
            {r.customerName} <span className="text-slate-500">({r.customerCode}) · lewat {r.daysOverdue} hari</span>
          </li>
        ))}
      </ul>
      {progress && (
        <div className="mt-3 text-sm">
          <p className="text-slate-700">
            Berhasil {progress.done} dari {rows.length}.
          </p>
          {progress.failed.map((f) => (
            <p key={f} className="text-red-700">
              {f}
            </p>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function DeferDialog({ row, onClose }: { row: BillingIsolationRow | BillingDeferredRow; onClose: () => void }) {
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
      title="Tunda isolir"
      description={`${row.customerName} (${row.customerCode}). Layanan tidak muncul di kandidat dan dilewati isolir otomatis sampai tanggal ini.`}
      footer={
        <>
          {existing && (
            <Button variant="ghost" className="mr-auto text-red-700" loading={clear.isPending} onClick={() => clear.mutate(undefined)}>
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
          {(id) => <Input id={id} type="date" min={today} max={addDays(today, MAX_ISOLATION_DEFERRAL_DAYS)} value={until} onChange={(e) => setUntil(e.target.value)} />}
        </Field>
        <Field label="Alasan (wajib)">
          {(id) => <Textarea id={id} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. pelanggan minta bayar setelah gajian" />}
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
  if (isLoading) return <LoadingBlock />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => refetch()} />;
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">
        Layanan yang jatuh tempo H-{data.offsetsDays.join(" / H-")} dari hari ini. Pesan dibuat job harian pukul {data.sendAt} WIB (atau lewat Jalankan sekarang) dan tidak pernah dibuat dua kali.{" "}
        {data.whatsappAutoEnabled ? "Kirim otomatis WhatsApp aktif." : "Kirim otomatis WhatsApp mati: kirim manual lewat tombol di bawah."}
      </p>
      {data.items.length === 0 ? (
        <EmptyState icon={<CalendarClock className="size-8" />} title="Tidak ada reminder hari ini">
          Tidak ada layanan aktif yang jatuh tempo pada H-{data.offsetsDays.join(" atau H-")}.
        </EmptyState>
      ) : (
        <TableShell head={["Pelanggan", "Jatuh tempo", "Reminder", "Status pesan", ""]}>
          {data.items.map((r: BillingReminderRow) => {
            const m = r.message;
            const actionable = m && (m.status === "manual_pending" || m.status === "held" || m.status === "queued" || m.status === "failed");
            return (
              <tr key={`${r.subscriptionId}-${r.offsetDays}`}>
                <td className="px-3 py-2">
                  <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} />
                </td>
                <td className="px-3 py-2 text-slate-600">{formatDate(r.nextDueDate)}</td>
                <td className="px-3 py-2 text-slate-600">H-{r.offsetDays}</td>
                <td className="px-3 py-2">
                  {m ? (
                    <div className="flex flex-col gap-0.5">
                      <Badge tone={REMINDER_TONE[m.status]} className="w-fit">
                        {OUTBOX_STATUS_LABELS[m.status]}
                      </Badge>
                      {m.holdReason && <span className="text-xs text-slate-500">{m.holdReason}</span>}
                      {m.lastError && <span className="text-xs text-red-700">{m.lastError}</span>}
                      {m.sentAt && <span className="text-xs text-slate-500">{formatDateTime(m.sentAt)}</span>}
                    </div>
                  ) : !r.hasPhone ? (
                    <Badge tone="red">Tanpa nomor WA</Badge>
                  ) : (
                    <Badge tone="slate">Belum dibuat</Badge>
                  )}
                </td>
                <td className="px-3 py-2">
                  {m && actionable && (
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {m.waMeLink && (
                        <Button size="sm" variant="outline" onClick={() => openWhatsApp(m.waMeLink!)}>
                          <ExternalLink className="size-3.5" /> WhatsApp
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => void copyWithToast(m.body)}>
                        <Copy className="size-3.5" /> Salin
                      </Button>
                      <Button size="sm" variant="ghost" loading={markSent.isPending && markSent.variables === m.id} onClick={() => markSent.mutate(m.id)}>
                        <CheckCheck className="size-3.5" /> Terkirim
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </TableShell>
      )}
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
  if (isLoading) return <LoadingBlock />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => refetch()} />;
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        {data.aging.groups.map((g) => (
          <Stat key={g.group} label={ISOLATION_AGE_LABELS[g.group]} value={`${g.count} layanan`} hint={`Perkiraan tagihan ${formatRupiah(g.outstanding)}`} />
        ))}
        <Stat label="Total layanan isolir" value={`${data.aging.total.count} layanan`} hint={`Perkiraan tagihan ${formatRupiah(data.aging.total.outstanding)} (1 periode per layanan)`} />
      </div>
      <p className="text-sm text-slate-600">
        Layanan yang diisolir lebih dari {data.months} bulan. WO Dismantle tidak pernah dibuat otomatis: admin memutuskan per layanan setelah pelanggan dihubungi.
      </p>
      {data.candidates.length === 0 ? (
        <EmptyState icon={<HardHat className="size-8" />} title="Belum ada kandidat cabut">
          Tidak ada layanan isolir yang melewati batas {data.months} bulan.
        </EmptyState>
      ) : (
        <TableShell head={["Pelanggan", "Paket", "Isolir sejak", "Batas", "Lama", ""]}>
          {data.candidates.map((r) => (
            <tr key={r.subscriptionId}>
              <td className="px-3 py-2">
                <CustomerCell code={r.customerCode} name={r.customerName} customerId={r.customerId} />
              </td>
              <td className="px-3 py-2 text-slate-600">
                {r.packageName} · {formatRupiah(r.price)}
              </td>
              <td className="px-3 py-2 text-slate-600">{formatDate(r.isolatedSince)}</td>
              <td className="px-3 py-2 text-slate-600">{formatDate(r.deadline)}</td>
              <td className="px-3 py-2">
                <Badge tone={r.monthsIsolated >= 6 ? "red" : "amber"}>{r.monthsIsolated} bulan</Badge>
              </td>
              <td className="px-3 py-2 text-right">
                {r.dismantleWo ? (
                  <Link to="/work-orders/$woId" params={{ woId: r.dismantleWo.id }} className="text-sm font-medium text-brand-800 hover:underline">
                    {r.dismantleWo.code}
                  </Link>
                ) : (
                  canCreate && (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={create.isPending && create.variables?.subscriptionId === r.subscriptionId}
                      onClick={() => create.mutate(r)}
                    >
                      <HardHat className="size-3.5" /> Buat WO Dismantle
                    </Button>
                  )
                )}
              </td>
            </tr>
          ))}
        </TableShell>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Riwayat job
// ---------------------------------------------------------------------------
const RUN_TONE = { running: "blue", success: "green", failed: "red" } as const;

function describeCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts).map(([k, v]) => `${COUNT_LABELS[k] ?? k} ${v}`);
  return parts.length ? parts.join(" · ") : "–";
}

function RunsTab() {
  const { data, isLoading, isError, error, refetch } = useQuery(billingJobRunsQuery);
  if (isLoading) return <LoadingBlock />;
  if (isError || !data) return <ErrorBlock error={error} onRetry={() => refetch()} />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        {data.schedule.enabled
          ? `Terjadwal setiap hari: isolir pukul ${data.schedule.isolationRunAt}, reminder pukul ${data.schedule.remindersAt} (WIB). Satu job hanya satu kali per tanggal.`
          : "Penjadwal dimatikan di Pengaturan › Job harian penagihan; hanya Jalankan sekarang yang aktif."}
      </p>
      {data.items.length === 0 ? (
        <EmptyState title="Belum ada riwayat job">Job pertama akan tercatat setelah worker menjalankannya atau setelah Jalankan sekarang.</EmptyState>
      ) : (
        <TableShell head={["Mulai", "Job", "Tanggal", "Pemicu", "Status", "Hasil"]}>
          {data.items.map((r: BillingJobRun) => (
            <tr key={r.id}>
              <td className="px-3 py-2 text-slate-600">{formatDateTime(r.startedAt)}</td>
              <td className="px-3 py-2 font-medium text-slate-800">{BILLING_JOB_LABELS[r.name]}</td>
              <td className="px-3 py-2 text-slate-600">{formatDate(r.businessDate)}</td>
              <td className="px-3 py-2 text-slate-600">{r.trigger === "schedule" ? "Jadwal" : `Manual${r.requestedByName ? ` · ${r.requestedByName}` : ""}`}</td>
              <td className="px-3 py-2">
                <Badge tone={RUN_TONE[r.status]}>{BILLING_JOB_STATUS_LABELS[r.status]}</Badge>
              </td>
              <td className={cn("px-3 py-2 text-xs", r.error ? "text-red-700" : "text-slate-600")}>{r.error ?? describeCounts(r.counts)}</td>
            </tr>
          ))}
        </TableShell>
      )}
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
            <Play className="size-4" /> Jalankan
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
