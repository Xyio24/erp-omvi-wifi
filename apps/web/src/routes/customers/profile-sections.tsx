/** Isi tab profil pelanggan: Layanan, Tagihan (baca saja), Perangkat, Riwayat. */
import { formatCoordinate, formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightLeft, BadgeCheck, Banknote, CalendarClock, Info, KeyRound, Package as PackageIcon, Plus, Power, Receipt, RefreshCw, Router, ShieldBan, ShieldCheck, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { AcsPanel } from "../../components/acs/acs-panel";
import { OnuRemotePanel } from "../../components/olt/onu-remote-panel";
import { Badge, Button, buttonClass, Card, CardContent, CardHeader, CardTitle, EmptyState } from "../../components/ui";
import { meQuery, packagesQuery, staffQuery } from "../../lib/queries";
import type { AuditRow, CustomerProfile, IsolationEventRow, NetworkJobAction, PaymentRow, SubscriptionDetail, SubscriptionStatus, WorkOrderRow } from "../../lib/types";
import { cn, formatDate, formatDateTime, formatNumber } from "../../lib/utils";
import { usePppoeMode } from "../../lib/pppoe";
import { DueDateCorrectionButton } from "./due-date-correction";
import { DueDate, InfoRow, STATUS_LABELS, SubscriptionStatusBadge, type useCustomerPermissions } from "./shared";

export type SubscriptionAction = "package" | "status" | "move" | "pppoe" | "defer";

/**
 * Tombol aksi jaringan (MikroTik) per status layanan. Server memeriksa ulang aturannya
 * (planManualNetworkAction) dan worker memeriksa lagi saat job dijalankan.
 */
const NETWORK_BUTTONS: { action: NetworkJobAction; label: string; icon: typeof Power; when: readonly SubscriptionStatus[]; adopt?: boolean }[] = [
  { action: "isolate", label: "Isolir sekarang", icon: ShieldBan, when: ["active"] },
  { action: "restore", label: "Buka isolir", icon: ShieldCheck, when: ["isolated"] },
  { action: "kick_session", label: "Putus sesi", icon: Unplug, when: ["active", "isolated", "suspended", "terminated"] },
  { action: "sync_secret", label: "Sinkron secret", icon: RefreshCw, when: ["active", "isolated", "suspended"] },
  { action: "disable_secret", label: "Nonaktifkan secret", icon: Power, when: ["suspended", "terminated"] },
  { action: "adopt_secret", label: "Adopsi secret", icon: BadgeCheck, when: ["active", "isolated", "suspended", "terminated"], adopt: true },
];

/** "Zona A › RK TSTM 1.3.7.1 › ODP TSTM 1.3.7.1.3 · port 5" */
export function topologyPath(s: SubscriptionDetail): string {
  const t = s.topology;
  return [t.areaName, t.rkCode && `RK ${t.rkCode}`, t.odpCode && `ODP ${t.odpCode}${t.portNo ? ` · port ${t.portNo}` : ""}`]
    .filter(Boolean)
    .join(" › ");
}

function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-slate-500">{children}</p>;
}

// ---------------------------------------------------------------------------
// Layanan
// ---------------------------------------------------------------------------
export function ServicesTab({
  data,
  perms,
  onAction,
  onNetworkAction,
  onAdd,
}: {
  data: CustomerProfile;
  perms: ReturnType<typeof useCustomerPermissions>;
  onAction: (kind: SubscriptionAction, sub: SubscriptionDetail) => void;
  onNetworkAction: (action: NetworkJobAction, sub: SubscriptionDetail) => void;
  onAdd: () => void;
}) {
  const { canWrite, canNetwork, canAdopt } = perms;
  const sharedPassword = usePppoeMode() === "shared";
  if (data.subscriptions.length === 0) {
    return (
      <EmptyState icon={<PackageIcon className="size-8" />} title="Belum ada layanan">
        {canWrite && (
          <Button size="sm" className="mt-2" onClick={onAdd}>
            <Plus className="size-4" /> Tambah layanan
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <div className="space-y-4">
      {data.subscriptions.map((s) => {
        const t = s.topology;
        const live = s.status !== "terminated";
        return (
          <Card key={s.id} className={cn(!live && "bg-slate-50/60")}>
            <CardHeader className="flex-wrap">
              <div className="min-w-0">
                <CardTitle className="flex flex-wrap items-center gap-2">
                  <span className="font-mono">{s.pppoeUsername}</span>
                  <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} deferredUntil={s.isolationDeferred ? s.isolationDeferredUntil : null} />
                  {s.isMain && <Badge tone="brand">Utama</Badge>}
                </CardTitle>
                <p className="mt-0.5 text-sm text-slate-500">
                  {s.package ? `${s.package.name} · ${formatRupiah(s.package.price)}/bulan` : "Tanpa paket"}
                </p>
              </div>
              {live && (
                <div className="flex flex-wrap gap-1.5">
                  {canWrite && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => onAction("package", s)}>
                        <PackageIcon className="size-3.5" /> Ganti paket
                      </Button>
                      {s.allowedTransitions.length > 0 && (
                        <Button size="sm" variant="outline" onClick={() => onAction("status", s)}>
                          <Power className="size-3.5" /> Ubah status
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => onAction("move", s)}>
                        <ArrowRightLeft className="size-3.5" /> Pindah port
                      </Button>
                    </>
                  )}
                  {perms.canDeferIsolation && s.status === "active" && !s.isFasum && (
                    <Button size="sm" variant="outline" onClick={() => onAction("defer", s)}>
                      <CalendarClock className="size-3.5" /> {s.isolationDeferred ? "Ubah tunda isolir" : "Tunda isolir"}
                    </Button>
                  )}
                  <DueDateCorrectionButton sub={s} />
                  {(canWrite || perms.canRevealPassword) && (
                    <Button size="sm" variant="outline" onClick={() => onAction("pppoe", s)}>
                      <KeyRound className="size-3.5" /> Password PPPoE
                    </Button>
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent className="grid gap-x-8 md:grid-cols-2">
              <dl className="divide-y divide-slate-100">
                <InfoRow label="Username PPPoE" mono>
                  {s.pppoeUsername}
                </InfoRow>
                <InfoRow label="Password PPPoE">
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    {s.hasPppoePassword ? (
                      <Badge tone="green">{sharedPassword ? "Password bersama (terenkripsi)" : "Dibuat sistem (terenkripsi)"}</Badge>
                    ) : sharedPassword ? (
                      <Badge tone="amber">Belum ada password tersimpan</Badge>
                    ) : (
                      <Badge tone="amber">Password lama (belum dirotasi)</Badge>
                    )}
                    {s.pppoeSyncPending && <Badge tone="amber">Belum dipasang di router/ONU</Badge>}
                  </span>
                  {s.hasPppoePassword && s.pppoePasswordRotatedAt && (
                    <span className="block text-xs text-slate-500">{sharedPassword ? "Disimpan" : "Dibuat"} {formatDateTime(s.pppoePasswordRotatedAt)}</span>
                  )}
                </InfoRow>
                <InfoRow label="Tanggal PSB">{formatDate(s.psbDate)}</InfoRow>
                <InfoRow label="Aktif sejak">{formatDateTime(s.activatedAt)}</InfoRow>
                <InfoRow label="Jatuh tempo">
                  {live ? <DueDate date={s.nextDueDate} state={s.dueState} today={data.today} /> : "–"}
                </InfoRow>
                {s.isolatedSince && <InfoRow label="Isolir sejak">{formatDate(s.isolatedSince)}</InfoRow>}
                {s.isolationDeferredUntil && live && (
                  <InfoRow label="Tunda isolir">
                    <span className={cn(!s.isolationDeferred && "text-slate-500 line-through")}>s/d {formatDate(s.isolationDeferredUntil)}</span>
                    {!s.isolationDeferred && <span className="ml-1 text-xs text-slate-500">(sudah lewat)</span>}
                    <span className="block text-xs text-slate-500">
                      {s.isolationDeferReason}
                      {s.isolationDeferredByName ? ` · oleh ${s.isolationDeferredByName}` : ""}
                    </span>
                  </InfoRow>
                )}
                {s.terminatedAt && (
                  <InfoRow label="Berhenti">
                    {formatDateTime(s.terminatedAt)}
                    {s.terminationReason && <span className="block text-xs text-slate-500">{s.terminationReason}</span>}
                  </InfoRow>
                )}
              </dl>
              <dl className="divide-y divide-slate-100">
                <InfoRow label="Area">
                  {t.areaId ? (
                    <Link to="/topology/areas/$areaId" params={{ areaId: t.areaId }} className="text-brand-700 hover:underline">
                      {t.areaName}
                    </Link>
                  ) : (
                    "–"
                  )}
                </InfoRow>
                <InfoRow label="RK" mono>
                  {t.rkCode ?? "–"}
                </InfoRow>
                <InfoRow label="ODP · port" mono>
                  {t.odpCode ? `${t.odpCode} · ${t.portNo}` : "–"}
                </InfoRow>
                <InfoRow label="PON / OLT">{t.ponCode ? `${t.ponCode}${t.oltName ? ` · ${t.oltName}` : ""}` : "–"}</InfoRow>
                <InfoRow label="ONU" mono>
                  {s.onuInterface ?? (t.onuIndex ? `ONU ${t.onuIndex}` : "–")}
                </InfoRow>
              </dl>
            </CardContent>
            <NetworkSection sub={s} data={data} canNetwork={canNetwork} canAdopt={canAdopt} onNetworkAction={onNetworkAction} />
          </Card>
        );
      })}
      {canWrite && (
        <Button variant="outline" onClick={onAdd}>
          <Plus className="size-4" /> Tambah layanan
        </Button>
      )}
    </div>
  );
}

/** Aksi MikroTik + riwayat isolir layanan ini (5 terakhir; selengkapnya di tab Riwayat). */
function NetworkSection({
  sub,
  data,
  canNetwork,
  canAdopt,
  onNetworkAction,
}: {
  sub: SubscriptionDetail;
  data: CustomerProfile;
  canNetwork: boolean;
  canAdopt: boolean;
  onNetworkAction: (action: NetworkJobAction, sub: SubscriptionDetail) => void;
}) {
  const events = data.isolationEvents.filter((e) => e.subscriptionId === sub.id);
  const buttons = canNetwork ? NETWORK_BUTTONS.filter((b) => b.when.includes(sub.status) && (!b.adopt || canAdopt)) : [];
  if (buttons.length === 0 && events.length === 0) return null;
  return (
    <div className="space-y-3 border-t border-slate-100 px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm font-medium text-slate-700">Jaringan (MikroTik)</p>
        {buttons.map((b) => (
          <Button key={b.action} size="sm" variant="outline" onClick={() => onNetworkAction(b.action, sub)}>
            <b.icon className="size-3.5" /> {b.label}
          </Button>
        ))}
      </div>
      {events.length > 0 ? (
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Riwayat isolir layanan ini</p>
          <IsolationEventList rows={events.slice(0, 5)} />
          {events.length > 5 && <p className="mt-1 text-xs text-slate-500">{events.length - 5} catatan lain di tab Riwayat.</p>}
        </div>
      ) : (
        <p className="text-xs text-slate-500">Belum ada riwayat isolir. Hasil aksi muncul setelah worker selesai menjalankannya.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tagihan: riwayat pembayaran + pintasan "Bayar" ke modul Kasir (kasir/admin)
// ---------------------------------------------------------------------------
const METHOD_LABELS: Record<PaymentRow["method"], string> = { cash: "Tunai", transfer: "Transfer", gateway: "Payment gateway" };
const SOURCE_LABELS: Record<PaymentRow["source"], string> = { psb: "PSB", cashier: "Kasir", gateway: "Gateway", migration: "Migrasi" };

export function BillingTab({ data }: { data: CustomerProfile }) {
  const usernames = new Map(data.subscriptions.map((s) => [s.id, s.pppoeUsername]));
  const multi = data.subscriptions.length > 1;
  const billed = data.subscriptions.filter((s) => s.status === "active" || s.status === "isolated");
  const me = useQuery(meQuery);
  // Sama dengan hak modul Kasir di API: kasir, admin, super admin & owner
  const canPay = (me.data?.roles ?? []).some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "kasir");

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Jumlah pembayaran" value={formatNumber(data.paymentSummary.count)} />
        <Stat label="Total dibayar" value={formatRupiah(data.paymentSummary.totalAmount)} />
        <Stat label="Terakhir bayar" value={formatDateTime(data.paymentSummary.lastPaidAt)} />
      </div>

      {billed.length > 0 && (
        <Card>
          <CardContent className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            {billed.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2">
                <span className="text-slate-500">Jatuh tempo{multi ? <span className="font-mono"> {s.pppoeUsername}</span> : ""}:</span>
                <DueDate date={s.nextDueDate} state={s.dueState} today={data.today} />
                {s.package && <span className="text-slate-500">· {formatRupiah(s.package.price)}/bulan</span>}
                {canPay && !s.isFasum && (
                  <Link to="/kasir" search={{ customer: data.customer.id, subscription: s.id }} className={buttonClass("primary", "sm")}>
                    <Banknote className="size-3.5" /> Bayar
                  </Link>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {!canPay && (
        <p className="flex gap-2 rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-600">
          <Info className="size-4 shrink-0" /> Pembayaran dicatat oleh kasir atau admin lewat modul Kasir.
        </p>
      )}

      {data.payments.length === 0 ? (
        <EmptyState title="Belum ada pembayaran" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Tanggal</th>
                <th className="px-4 py-2.5">Kode</th>
                <th className="hidden px-4 py-2.5 md:table-cell">Periode</th>
                <th className="px-4 py-2.5 text-right">Jumlah</th>
                <th className="hidden px-4 py-2.5 sm:table-cell">Metode</th>
                <th className="hidden px-4 py-2.5 lg:table-cell">Kasir</th>
                {canPay && <th className="w-10 px-2 py-2.5" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.payments.map((p) => (
                <tr key={p.id} className={cn(p.voidedAt && "text-slate-400")}>
                  <td className="whitespace-nowrap px-4 py-2.5 align-top">{formatDateTime(p.paidAt)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 align-top">
                    <span className={cn("font-mono text-xs", p.voidedAt && "line-through")}>{p.code}</span>
                    {p.voidedAt && (
                      <Badge tone="red" className="ml-2" title={p.voidReason ?? undefined}>
                        Dibatalkan
                      </Badge>
                    )}
                    {multi && p.subscriptionId && <span className="block font-mono text-[11px] text-slate-500">{usernames.get(p.subscriptionId)}</span>}
                  </td>
                  <td className="hidden whitespace-nowrap px-4 py-2.5 align-top md:table-cell">
                    {p.periodStart ? `${formatDate(p.periodStart)} – ${formatDate(p.periodEnd)}` : "–"}
                    <span className="block text-xs text-slate-500">{p.periods} bulan</span>
                  </td>
                  <td className={cn("whitespace-nowrap px-4 py-2.5 text-right align-top font-medium tabular-nums", p.voidedAt && "line-through")}>
                    {formatRupiah(p.amount)}
                  </td>
                  <td className="hidden whitespace-nowrap px-4 py-2.5 align-top sm:table-cell">
                    {METHOD_LABELS[p.method] ?? p.method}
                    <span className="block text-xs text-slate-500">
                      {[p.cashAccountName, SOURCE_LABELS[p.source] ?? p.source].filter(Boolean).join(" · ")}
                    </span>
                  </td>
                  <td className="hidden px-4 py-2.5 align-top lg:table-cell">
                    {p.cashierName ?? "–"}
                    {p.notes && <span className="block text-xs text-slate-500">{p.notes}</span>}
                  </td>
                  {canPay && (
                    <td className="px-2 py-2.5 align-top">
                      <a
                        href={`/kuitansi/${p.id}`}
                        target="_blank"
                        rel="noopener"
                        className={buttonClass("ghost", "icon")}
                        title="Kuitansi"
                        aria-label={`Kuitansi ${p.code}`}
                      >
                        <Receipt className="size-4" />
                      </a>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{value}</p>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Perangkat
// ---------------------------------------------------------------------------
const ONU_STATUS_LABELS: Record<string, string> = {
  stock: "Stok gudang",
  installed: "Terpasang",
  faulty: "Rusak",
  returned: "Dikembalikan",
  lost: "Hilang",
};

export function DevicesTab({ data }: { data: CustomerProfile }) {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  // Aksi OLT: noc & admin (owner/super admin selalu); membuka password di pratinjau: noc/owner/super admin
  const canOlt = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
  const canReveal = roles.some((r) => r === "owner" || r === "super_admin" || r === "noc");
  if (data.subscriptions.length === 0) return <EmptyState icon={<Router className="size-8" />} title="Belum ada layanan" />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {data.subscriptions.map((s) => (
        <Card key={s.id} className={cn(s.status === "terminated" && "bg-slate-50/60")}>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">
              <Router className="size-4 text-slate-400" /> ONU <span className="font-mono">{s.pppoeUsername}</span>
            </CardTitle>
            <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} />
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-slate-100">
              <InfoRow label="Interface OLT" mono>
                {s.onuInterface ?? "–"}
              </InfoRow>
              <InfoRow label="PON / OLT">{s.topology.ponCode ? `${s.topology.ponCode}${s.topology.oltName ? ` · ${s.topology.oltName}` : ""}` : "–"}</InfoRow>
              <InfoRow label="Nomor ONU">{s.topology.onuIndex ?? "–"}</InfoRow>
              {s.onu && (
                <>
                  <InfoRow label="Kode aset" mono>
                    {s.onu.assetCode}
                  </InfoRow>
                  <InfoRow label="SN GPON" mono>
                    {s.onu.gponSn}
                  </InfoRow>
                  <InfoRow label="Model">{s.onu.modelName ?? "–"}</InfoRow>
                  <InfoRow label="Status perangkat">{ONU_STATUS_LABELS[s.onu.status] ?? s.onu.status}</InfoRow>
                  <InfoRow label="Akun superadmin">
                    {s.onu.hasSuperadminCredentials ? <Badge tone="green">Tersimpan (terenkripsi)</Badge> : <Badge tone="slate">Belum ada</Badge>}
                  </InfoRow>
                </>
              )}
            </dl>
            {!s.onu && (
              <div className="mt-2 border-t border-slate-100 pt-2">
                <SectionEmpty>Belum ada ONU yang tercatat untuk layanan ini.</SectionEmpty>
              </div>
            )}
            {canOlt && s.status !== "terminated" && (
              <div className="mt-3 border-t border-slate-100 pt-3">
                <OnuRemotePanel subscriptionId={s.id} customerCode={data.customer.code} canReveal={canReveal} />
                <div className="mt-3 border-t border-slate-100 pt-3 empty:hidden"><AcsPanel subscriptionId={s.id} /></div>
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Riwayat: work order, isolir, audit
// ---------------------------------------------------------------------------
const WO_TYPE_LABELS: Record<string, string> = {
  open_area: "Buka area",
  build_rk: "Bangun RK",
  build_odp: "Bangun ODP",
  psb: "PSB",
  gangguan: "Gangguan",
  dismantle: "Bongkar",
  relocate: "Relokasi",
  device_swap: "Ganti perangkat",
};
const WO_STATUS_LABELS: Record<string, string> = {
  draft: "Draf",
  assigned: "Ditugaskan",
  in_progress: "Dikerjakan",
  submitted: "Menunggu validasi",
  validated: "Tervalidasi",
  closed: "Selesai",
  cancelled: "Batal",
};
const ISOLATION_REASON: Record<IsolationEventRow["reason"], string> = { overdue: "Telat bayar", payment: "Pembayaran", manual: "Manual" };
const ISOLATION_RESULT: Record<IsolationEventRow["result"], { label: string; tone: "green" | "red" | "slate" | "amber" }> = {
  ok: { label: "Berhasil", tone: "green" },
  failed: { label: "Gagal", tone: "red" },
  skipped: { label: "Router tidak diubah", tone: "slate" },
  dry_run: { label: "Simulasi", tone: "amber" },
};

function IsolationEventList({ rows, usernames }: { rows: IsolationEventRow[]; usernames?: Map<string, string> }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((e) => (
        <li key={e.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5 text-sm">
          <Badge tone={e.action === "isolate" ? "red" : "green"}>{e.action === "isolate" ? "Isolir" : "Buka isolir"}</Badge>
          <div className="min-w-[12rem] flex-1">
            <p className="text-slate-800">
              {ISOLATION_REASON[e.reason] ?? e.reason}
              {e.actorName && <span className="text-slate-500"> · oleh {e.actorName}</span>}
              {usernames && <span className="font-mono text-xs text-slate-500"> · {usernames.get(e.subscriptionId)}</span>}
            </p>
            {e.detail && <p className="whitespace-pre-line break-words text-xs text-slate-500">{e.detail}</p>}
          </div>
          <div className="text-right">
            <Badge tone={ISOLATION_RESULT[e.result]?.tone ?? "slate"}>{ISOLATION_RESULT[e.result]?.label ?? e.result}</Badge>
            <p className="mt-0.5 text-xs text-slate-500">{formatDateTime(e.executedAt)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function HistoryTab({ data }: { data: CustomerProfile }) {
  const usernames = new Map(data.subscriptions.map((s) => [s.id, s.pppoeUsername]));
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Work order</CardTitle>
        </CardHeader>
        <CardContent>
          {data.workOrders.length === 0 ? <SectionEmpty>Belum ada work order.</SectionEmpty> : <WorkOrderList rows={data.workOrders} />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Riwayat isolir</CardTitle>
        </CardHeader>
        <CardContent>
          {data.isolationEvents.length === 0 ? (
            <SectionEmpty>Belum pernah diisolir.</SectionEmpty>
          ) : (
            <IsolationEventList rows={data.isolationEvents} usernames={data.subscriptions.length > 1 ? usernames : undefined} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Jejak perubahan (audit)</CardTitle>
          <span className="text-xs text-slate-500">{data.audit.length} catatan terakhir</span>
        </CardHeader>
        <CardContent>
          {data.audit.length === 0 ? <SectionEmpty>Belum ada catatan.</SectionEmpty> : <AuditList rows={data.audit} usernames={usernames} />}
        </CardContent>
      </Card>
    </div>
  );
}

function WorkOrderList({ rows }: { rows: WorkOrderRow[] }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((w) => (
        <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
          <Link to="/work-orders/$woId" params={{ woId: w.id }} className="font-mono text-xs font-semibold text-brand-700 hover:underline">
            {w.code}
          </Link>
          <Badge tone="blue">{WO_TYPE_LABELS[w.type] ?? w.type}</Badge>
          <span className="min-w-0 flex-1 text-slate-800">{w.title}</span>
          <Badge tone={w.status === "closed" || w.status === "validated" ? "green" : w.status === "cancelled" ? "slate" : "amber"}>
            {WO_STATUS_LABELS[w.status] ?? w.status}
          </Badge>
          <span className="w-full text-xs text-slate-500 sm:w-auto">
            {w.scheduledDate ? `Jadwal ${formatDate(w.scheduledDate)} · ` : ""}dibuat {formatDateTime(w.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

const AUDIT_ACTIONS: Record<string, string> = {
  "customer.create": "Pelanggan dibuat",
  "customer.update": "Data pelanggan diubah",
  "subscription.create": "Layanan dibuat",
  "subscription.update": "Layanan diubah",
  "subscription.status": "Status layanan diubah",
  "subscription.move_port": "Pindah port ODP",
  "subscription.pppoe_password": "Password PPPoE diubah",
  "network.isolate": "Isolir di MikroTik",
  "network.restore": "Buka isolir di MikroTik",
  "network.sync_secret": "Sinkron secret PPPoE",
  "network.disable_secret": "Nonaktifkan secret PPPoE",
  "network.kick_session": "Putus sesi PPPoE",
  "network.adopt_secret": "Adopsi secret PPPoE",
};

const NETWORK_RESULT: Record<string, { label: string; tone: "green" | "red" | "slate" | "amber" }> = ISOLATION_RESULT;

const FIELD_LABELS: Record<string, string> = {
  code: "ID",
  name: "Nama",
  phone: "WhatsApp",
  address: "Alamat",
  location: "Titik rumah",
  locationRaw: "Teks lokasi",
  nik: "NIK",
  closingByStaffId: "Closing oleh",
  closingByLabel: "Label closing",
  cashbackProgram: "Cashback",
  notes: "Catatan",
  status: "Status",
  packageId: "Paket",
  isFasum: "Fasum",
  psbDate: "Tanggal PSB",
  nextDueDate: "Jatuh tempo",
  isolatedSince: "Isolir sejak",
  terminationReason: "Alasan berhenti",
  pppoeUsername: "Username PPPoE",
  hasPppoePassword: "Password PPPoE",
  odpCode: "ODP",
  portNo: "Port",
  onuIndex: "Nomor ONU",
  reason: "Alasan",
};

/** Kolom yang ditampilkan untuk catatan "dibuat" (tanpa data sebelumnya). */
const CREATE_FIELDS = ["code", "status", "pppoeUsername", "odpCode", "portNo", "packageId", "isFasum", "nextDueDate"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function AuditList({ rows, usernames }: { rows: AuditRow[]; usernames: Map<string, string> }) {
  const pkgs = useQuery(packagesQuery);
  const staff = useQuery(staffQuery);
  const pkgName = new Map((pkgs.data ?? []).map((p) => [p.id, p.name]));
  const staffName = new Map((staff.data ?? []).map((s) => [s.id, s.name]));

  function fmt(key: string, v: unknown): string {
    if (v === null || v === undefined || v === "") return "–";
    if (typeof v === "boolean") return v ? "Ya" : "Tidak";
    if (key === "status" && typeof v === "string") return STATUS_LABELS[v as keyof typeof STATUS_LABELS] ?? v;
    if (key === "packageId" && typeof v === "string") return pkgName.get(v) ?? "paket lain";
    if (key === "closingByStaffId" && typeof v === "string") return staffName.get(v) ?? "pegawai lain";
    if (key === "location" && isRecord(v) && typeof v.lat === "number" && typeof v.lng === "number") {
      return formatCoordinate({ lat: v.lat, lng: v.lng }, 6);
    }
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }

  function changes(r: AuditRow): { key: string; from?: string; to: string }[] {
    const after = isRecord(r.after) ? r.after : {};
    if (!isRecord(r.before)) {
      return CREATE_FIELDS.filter((k) => after[k] !== undefined && after[k] !== null).map((k) => ({ key: k, to: fmt(k, after[k]) }));
    }
    const before = r.before;
    return Object.keys(after)
      .filter((k) => FIELD_LABELS[k] && JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null))
      .map((k) => ({ key: k, from: fmt(k, before[k]), to: fmt(k, after[k]) }));
  }

  return (
    <ol className="space-y-3">
      {rows.map((r) => {
        const list = changes(r);
        return (
          <li key={r.id} className="border-l-2 border-slate-200 pl-3 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-slate-800">{AUDIT_ACTIONS[r.action] ?? r.action}</span>
              {r.entityType === "subscription" && r.entityId && usernames.get(r.entityId) && (
                <span className="font-mono text-xs text-slate-500">{usernames.get(r.entityId)}</span>
              )}
              <span className="text-xs text-slate-500">
                {formatDateTime(r.at)}
                {r.actorLabel ? ` · ${r.actorLabel}` : ""}
              </span>
            </p>
            {r.action.startsWith("network.") && isRecord(r.after) && <NetworkAuditDetail after={r.after} />}
            {!r.action.startsWith("network.") && list.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-slate-600">
                {list.map((ch) => (
                  <li key={ch.key}>
                    <span className="text-slate-500">{FIELD_LABELS[ch.key] ?? ch.key}:</span>{" "}
                    {ch.from !== undefined && (
                      <>
                        <span className="text-slate-400 line-through">{ch.from}</span> →{" "}
                      </>
                    )}
                    <span className="text-slate-800">{ch.to}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Hasil aksi jaringan dari worker (after = { result, mode, detail, ... }). */
function NetworkAuditDetail({ after }: { after: Record<string, unknown> }) {
  const result = typeof after.result === "string" ? NETWORK_RESULT[after.result] : undefined;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-slate-600">
      {result && <Badge tone={result.tone}>{result.label}</Badge>}
      {typeof after.detail === "string" && <p className="whitespace-pre-line break-words">{after.detail}</p>}
    </div>
  );
}
