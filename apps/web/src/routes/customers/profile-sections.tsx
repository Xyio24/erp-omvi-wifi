/** Isi tab profil pelanggan: Layanan, Tagihan (baca saja), Perangkat, Riwayat. */
import { formatCoordinate, formatRupiah } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BadgeCheck, Banknote, MoreHorizontal, Plus, Power, Receipt, RefreshCw, Router, ShieldBan, ShieldCheck, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { AcsPanel } from "../../components/acs/acs-panel";
import { OnuRemotePanel } from "../../components/olt/onu-remote-panel";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  FactList,
  FiberPath,
  Menu,
  Panel,
  Stat,
  StatRow,
  StatusTag,
  type Column,
  type Fact,
  type MenuEntry,
} from "../../components/ui";
import { meQuery, packagesQuery, staffQuery } from "../../lib/queries";
import { ISOLATION_RESULT, NETWORK_RESULT, PAYMENT_STATUS, WO_STATUS, type StatusMeta } from "../../lib/status";
import type { AuditRow, CustomerProfile, IsolationEventRow, NetworkJobAction, PaymentRow, SubscriptionDetail, SubscriptionStatus, WorkOrderRow } from "../../lib/types";
import { cn, formatDate, formatDateTime, formatNumber } from "../../lib/utils";
import { usePppoeMode } from "../../lib/pppoe";
import { canCorrectDueDate } from "./due-date-correction";
import { RouterModeLine, useRouterMode } from "./router-mode";
import { DueDate, Notice, STATUS_LABELS, SubscriptionStatusBadge, TAP_LINK, type CustomerPermissions } from "./shared";
import { fiberHops } from "./topology-hops";

export type SubscriptionAction = "package" | "status" | "move" | "pppoe" | "defer" | "due-date";

/**
 * Tombol aksi jaringan (MikroTik) per status layanan. Server memeriksa ulang aturannya
 * (planManualNetworkAction) dan worker memeriksa lagi saat job dijalankan. `primary`: tampil sebagai tombol,
 * sisanya di menu "Aksi router lain".
 */
const NETWORK_BUTTONS: { action: NetworkJobAction; label: string; icon: typeof Power; when: readonly SubscriptionStatus[]; adopt?: boolean; primary?: boolean }[] = [
  { action: "isolate", label: "Isolir sekarang", icon: ShieldBan, when: ["active"], primary: true },
  { action: "restore", label: "Buka isolir", icon: ShieldCheck, when: ["isolated"], primary: true },
  { action: "kick_session", label: "Putus sesi", icon: Unplug, when: ["active", "isolated", "suspended", "terminated"], primary: true },
  { action: "sync_secret", label: "Sinkron secret", icon: RefreshCw, when: ["active", "isolated", "suspended"] },
  { action: "disable_secret", label: "Nonaktifkan secret", icon: Power, when: ["suspended", "terminated"] },
  { action: "adopt_secret", label: "Adopsi secret", icon: BadgeCheck, when: ["active", "isolated", "suspended", "terminated"], adopt: true },
];

function SectionEmpty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-muted">{children}</p>;
}

const tag = (label: string, family: StatusMeta["family"], glyph?: StatusMeta["glyph"]): StatusMeta => ({ label, family, ...(glyph ? { glyph } : {}) });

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
  perms: CustomerPermissions;
  onAction: (kind: SubscriptionAction, sub: SubscriptionDetail) => void;
  onNetworkAction: (action: NetworkJobAction, sub: SubscriptionDetail) => void;
  onAdd: () => void;
}) {
  const { canWrite, canNetwork, canAdopt } = perms;
  const sharedPassword = usePppoeMode() === "shared";
  if (data.subscriptions.length === 0) {
    return (
      <EmptyState
        title="Belum ada layanan"
        action={
          canWrite && (
            <Button onClick={onAdd}>
              <Plus className="size-4" aria-hidden /> Tambah layanan
            </Button>
          )
        }
      >
        Layanan berisi paket, port ODP, dan akun PPPoE pelanggan.
      </EmptyState>
    );
  }

  function actionsFor(s: SubscriptionDetail): MenuEntry[] {
    const items: MenuEntry[] = [];
    if (canWrite) {
      items.push({ label: "Ganti paket", onSelect: () => onAction("package", s) });
      if (s.allowedTransitions.length > 0) items.push({ label: "Ubah status", onSelect: () => onAction("status", s) });
      items.push({ label: "Pindah port", onSelect: () => onAction("move", s) });
    }
    if (perms.canDeferIsolation && s.status === "active" && !s.isFasum) {
      items.push({ label: s.isolationDeferred ? "Ubah tunda isolir" : "Tunda isolir", onSelect: () => onAction("defer", s) });
    }
    if (canCorrectDueDate(perms.canCorrectDueDate, s)) items.push({ label: "Koreksi jatuh tempo", onSelect: () => onAction("due-date", s) });
    if (canWrite || perms.canRevealPassword) items.push({ label: "Password PPPoE", onSelect: () => onAction("pppoe", s) });
    return items;
  }

  return (
    <div className="space-y-4">
      {data.subscriptions.map((s) => {
        const t = s.topology;
        const live = s.status !== "terminated";
        const actions = live ? actionsFor(s) : [];
        const hops = fiberHops(t);
        const passwordTag = s.hasPppoePassword
          ? tag(sharedPassword ? "Password bersama (terenkripsi)" : "Dibuat sistem (terenkripsi)", "success")
          : tag(sharedPassword ? "Belum ada password tersimpan" : "Password lama (belum dirotasi)", "warning");

        const serviceFacts: Fact[] = [
          { label: "Username PPPoE", value: s.pppoeUsername, mono: true },
          {
            label: "Password PPPoE",
            value: (
              <span className="inline-flex flex-col items-end gap-1">
                <span className="flex flex-wrap justify-end gap-1.5">
                  <StatusTag meta={passwordTag} />
                  {s.pppoeSyncPending && <StatusTag meta={tag("Belum dipasang di router/ONU", "warning")} />}
                </span>
                {s.hasPppoePassword && s.pppoePasswordRotatedAt && (
                  <span className="text-xs text-ink-muted">
                    {sharedPassword ? "Disimpan" : "Dibuat"} {formatDateTime(s.pppoePasswordRotatedAt)}
                  </span>
                )}
              </span>
            ),
          },
          { label: "Tanggal PSB", value: formatDate(s.psbDate) },
          { label: "Aktif sejak", value: formatDateTime(s.activatedAt) },
          { label: "Jatuh tempo", value: live ? <DueDate date={s.nextDueDate} state={s.dueState} today={data.today} /> : null },
          ...(s.isolatedSince ? [{ label: "Isolir sejak", value: formatDate(s.isolatedSince) }] : []),
          ...(s.isolationDeferredUntil && live
            ? [
                {
                  label: "Tunda isolir",
                  value: (
                    <span>
                      <span className={cn(!s.isolationDeferred && "text-ink-soft line-through")}>s/d {formatDate(s.isolationDeferredUntil)}</span>
                      {!s.isolationDeferred && <span className="ml-1 text-xs text-ink-muted">(sudah lewat)</span>}
                      <span className="block text-xs text-ink-muted">
                        {s.isolationDeferReason}
                        {s.isolationDeferredByName ? ` · oleh ${s.isolationDeferredByName}` : ""}
                      </span>
                    </span>
                  ),
                },
              ]
            : []),
          ...(s.terminatedAt
            ? [
                {
                  label: "Berhenti",
                  value: (
                    <span>
                      {formatDateTime(s.terminatedAt)}
                      {s.terminationReason && <span className="block text-xs text-ink-muted">{s.terminationReason}</span>}
                    </span>
                  ),
                },
              ]
            : []),
        ];
        const networkFacts: Fact[] = [
          {
            label: "Area",
            value: t.areaId ? (
              <Link to="/topology/areas/$areaId" params={{ areaId: t.areaId }} className={TAP_LINK}>
                {t.areaName}
              </Link>
            ) : null,
          },
          { label: "PON / OLT", value: t.ponCode ? `${t.ponCode}${t.oltName ? ` · ${t.oltName}` : ""}` : null },
          { label: "ONU", value: s.onuInterface ?? (t.onuIndex ? `ONU ${t.onuIndex}` : null), mono: true },
        ];

        return (
          <Card key={s.id} className={cn(!live && "bg-surface-raised")}>
            <CardHeader className="flex-wrap">
              <div className="min-w-0">
                <CardTitle className="flex flex-wrap items-center gap-2">
                  <span className="font-mono [overflow-wrap:anywhere]">{s.pppoeUsername}</span>
                  <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} deferredUntil={s.isolationDeferred ? s.isolationDeferredUntil : null} />
                  {s.isMain && <StatusTag meta={tag("Layanan utama", "neutral", "ring")} />}
                </CardTitle>
                <p className={cn("mt-0.5 text-sm", live ? "text-ink-muted" : "text-ink-soft")}>
                  {s.package ? `${s.package.name} · ${formatRupiah(s.package.price)}/bulan` : "Tanpa paket"}
                </p>
              </div>
              {actions.length > 0 && (
                <Menu
                  trigger={
                    <>
                      <MoreHorizontal className="size-4" aria-hidden /> Aksi lain
                    </>
                  }
                  triggerLabel={`Aksi lain untuk layanan ${s.pppoeUsername}`}
                  items={actions}
                />
              )}
            </CardHeader>
            <CardContent className="grid gap-x-8 gap-y-4 md:grid-cols-2">
              <FactList facts={serviceFacts} />
              <div className="min-w-0 space-y-3">
                {hops.length > 0 ? (
                  <Panel className="overflow-x-auto">
                    <FiberPath hops={hops} />
                  </Panel>
                ) : (
                  <Panel>
                    <p className="text-sm text-ink-soft">Belum ada port ODP.</p>
                  </Panel>
                )}
                <FactList facts={networkFacts} />
              </div>
            </CardContent>
            <NetworkSection sub={s} data={data} canNetwork={canNetwork} canAdopt={canAdopt} onNetworkAction={onNetworkAction} />
          </Card>
        );
      })}
      {canWrite && (
        <Button variant="outline" onClick={onAdd}>
          <Plus className="size-4" aria-hidden /> Tambah layanan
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
  const mode = useRouterMode();
  const events = data.isolationEvents.filter((e) => e.subscriptionId === sub.id);
  const buttons = canNetwork ? NETWORK_BUTTONS.filter((b) => b.when.includes(sub.status) && (!b.adopt || canAdopt)) : [];
  const primary = buttons.filter((b) => b.primary);
  const more = buttons.filter((b) => !b.primary);
  if (buttons.length === 0 && events.length === 0) return null;
  return (
    <section aria-label={`Jaringan MikroTik ${sub.pppoeUsername}`} className="space-y-3 border-t border-outline px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto text-sm font-semibold text-ink">Jaringan (MikroTik)</h3>
        {primary.map((b) => (
          <Button key={b.action} size="sm" variant="outline" onClick={() => onNetworkAction(b.action, sub)}>
            <b.icon className="size-4" aria-hidden /> {b.label}
          </Button>
        ))}
        {more.length > 0 && (
          <Menu
            trigger={
              <>
                <MoreHorizontal className="size-4" aria-hidden /> Aksi router lain
              </>
            }
            triggerLabel={`Aksi router lain untuk ${sub.pppoeUsername}`}
            items={more.map((b) => ({ label: b.label, onSelect: () => onNetworkAction(b.action, sub) }))}
          />
        )}
      </div>
      {buttons.length > 0 && <RouterModeLine mode={mode} />}
      {events.length > 0 ? (
        <div>
          <h4 className="mb-1 text-sm font-medium text-ink">Riwayat isolir layanan ini</h4>
          <IsolationEventList rows={events.slice(0, 5)} />
          {events.length > 5 && <p className="mt-1 text-xs text-ink-muted">{events.length - 5} catatan lain di tab Riwayat.</p>}
        </div>
      ) : (
        <p className="text-xs text-ink-muted">Belum ada riwayat isolir. Hasil aksi muncul setelah worker selesai menjalankannya.</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Tagihan: riwayat pembayaran + pintasan "Bayar" ke modul Kasir (kasir/admin)
// ---------------------------------------------------------------------------
const METHOD_LABELS: Record<PaymentRow["method"], string> = { cash: "Tunai", transfer: "Transfer", gateway: "Payment gateway" };
const SOURCE_LABELS: Record<PaymentRow["source"], string> = { psb: "PSB", cashier: "Kasir", gateway: "Gateway", migration: "Migrasi" };

export function BillingTab({ data, canPay }: { data: CustomerProfile; canPay: boolean }) {
  const usernames = new Map(data.subscriptions.map((s) => [s.id, s.pppoeUsername]));
  const multi = data.subscriptions.length > 1;
  const billed = data.subscriptions.filter((s) => s.status === "active" || s.status === "isolated");

  const columns: Column<PaymentRow>[] = [
    {
      key: "code",
      header: "Kode",
      mobile: "title",
      className: "whitespace-nowrap",
      cell: (p) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className={cn("font-mono text-xs", p.voidedAt && "text-ink-soft line-through")}>{p.code}</span>
          {p.voidedAt && <StatusTag meta={PAYMENT_STATUS.void!} title={p.voidReason ?? undefined} />}
          {multi && p.subscriptionId && <span className="block w-full font-mono text-xs text-ink-muted">{usernames.get(p.subscriptionId)}</span>}
        </span>
      ),
    },
    { key: "paidAt", header: "Tanggal", mobile: "meta", className: "whitespace-nowrap", cell: (p) => formatDateTime(p.paidAt) },
    {
      key: "period",
      header: "Periode",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (p) => (
        <span>
          {p.periodStart ? `${formatDate(p.periodStart)} s/d ${formatDate(p.periodEnd)}` : "–"}
          <span className="block text-xs text-ink-muted max-md:inline max-md:before:content-['_·_']">{p.periods} bulan</span>
        </span>
      ),
    },
    {
      key: "amount",
      header: "Jumlah",
      numeric: true,
      mobile: "title",
      cell: (p) => <span className={cn("font-medium", p.voidedAt && "text-ink-soft line-through")}>{formatRupiah(p.amount)}</span>,
    },
    {
      key: "method",
      header: "Metode",
      mobile: "meta",
      cell: (p) => (
        <span>
          {METHOD_LABELS[p.method] ?? p.method}
          <span className="block text-xs text-ink-muted max-md:inline max-md:before:content-['_·_']">
            {[p.cashAccountName, SOURCE_LABELS[p.source] ?? p.source].filter(Boolean).join(" · ")}
          </span>
        </span>
      ),
    },
    {
      key: "cashier",
      header: "Kasir",
      mobile: "meta",
      cell: (p) => (
        <span>
          {p.cashierName ?? "–"}
          {p.notes && <span className="block text-xs text-ink-muted">{p.notes}</span>}
        </span>
      ),
    },
    ...(canPay
      ? [
          {
            key: "receipt",
            header: <span className="sr-only">Kuitansi</span>,
            mobile: "meta" as const,
            className: "w-12",
            cell: (p: PaymentRow) => (
              <a href={`/kuitansi/${p.id}`} target="_blank" rel="noopener" className={buttonClass("ghost", "icon")} title="Kuitansi" aria-label={`Kuitansi ${p.code}`}>
                <Receipt className="size-4" aria-hidden />
              </a>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <Panel>
        <StatRow>
          <Stat label="Jumlah pembayaran" value={formatNumber(data.paymentSummary.count)} />
          <Stat label="Total dibayar" value={formatRupiah(data.paymentSummary.totalAmount)} />
          <Stat label="Terakhir bayar" value={formatDateTime(data.paymentSummary.lastPaidAt)} />
        </StatRow>
      </Panel>

      {billed.length > 0 && (
        <ul className="divide-y divide-outline rounded-control border border-outline bg-surface">
          {billed.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm">
              <span className="text-ink-muted">Jatuh tempo{multi ? <span className="font-mono"> {s.pppoeUsername}</span> : ""}</span>
              <DueDate date={s.nextDueDate} state={s.dueState} today={data.today} />
              {s.package && <span className="text-ink-muted">· {formatRupiah(s.package.price)}/bulan</span>}
              {canPay && !s.isFasum && (
                <Link to="/kasir" search={{ customer: data.customer.id, subscription: s.id }} className={cn(buttonClass("primary", "sm"), "ml-auto")}>
                  <Banknote className="size-4" aria-hidden /> Bayar{multi ? ` ${s.pppoeUsername}` : ""}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      {!canPay && <Notice tone="neutral">Pembayaran dicatat oleh kasir atau admin lewat modul Kasir.</Notice>}

      <DataTable
        label="Riwayat pembayaran"
        columns={columns}
        rows={data.payments}
        rowKey={(p) => p.id}
        empty={<EmptyState title="Belum ada pembayaran">Pembayaran yang dicatat kasir muncul di sini.</EmptyState>}
      />
    </div>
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
  if (data.subscriptions.length === 0) return <EmptyState title="Belum ada layanan">ONU tercatat per layanan; tambahkan layanan lebih dulu.</EmptyState>;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      {data.subscriptions.map((s) => {
        const facts: Fact[] = [
          { label: "Interface OLT", value: s.onuInterface, mono: true },
          { label: "PON / OLT", value: s.topology.ponCode ? `${s.topology.ponCode}${s.topology.oltName ? ` · ${s.topology.oltName}` : ""}` : null },
          { label: "Nomor ONU", value: s.topology.onuIndex },
          ...(s.onu
            ? [
                { label: "Kode aset", value: s.onu.assetCode, mono: true },
                { label: "SN GPON", value: s.onu.gponSn, mono: true },
                { label: "Model", value: s.onu.modelName },
                { label: "Status perangkat", value: ONU_STATUS_LABELS[s.onu.status] ?? s.onu.status },
                {
                  label: "Akun superadmin",
                  value: <StatusTag meta={s.onu.hasSuperadminCredentials ? tag("Tersimpan (terenkripsi)", "success") : tag("Belum ada", "neutral", "ring")} />,
                },
              ]
            : []),
        ];
        return (
          <Card key={s.id} className={cn("min-w-0", s.status === "terminated" && "bg-surface-raised")}>
            <CardHeader>
              <CardTitle className="flex min-w-0 flex-wrap items-center gap-2">
                <Router className="size-4 text-ink-soft" aria-hidden /> ONU <span className="font-mono [overflow-wrap:anywhere]">{s.pppoeUsername}</span>
              </CardTitle>
              <SubscriptionStatusBadge status={s.status} isFasum={s.isFasum} />
            </CardHeader>
            <CardContent>
              <FactList facts={facts} />
              {!s.onu && (
                <div className="mt-2 border-t border-outline pt-2">
                  <SectionEmpty>Belum ada ONU yang tercatat untuk layanan ini.</SectionEmpty>
                </div>
              )}
              {canOlt && s.status !== "terminated" && (
                <div className="mt-3 min-w-0 border-t border-outline pt-3">
                  <OnuRemotePanel subscriptionId={s.id} customerCode={data.customer.code} canReveal={canReveal} />
                  <div className="mt-3 border-t border-outline pt-3 empty:hidden">
                    <AcsPanel subscriptionId={s.id} />
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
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
const ISOLATION_REASON: Record<IsolationEventRow["reason"], string> = { overdue: "Telat bayar", payment: "Pembayaran", manual: "Manual" };
const ISOLATE_TAG = tag("Isolir", "neutral", "lock");
const RESTORE_TAG = tag("Buka isolir", "success");

function IsolationEventList({ rows, usernames }: { rows: IsolationEventRow[]; usernames?: Map<string, string> }) {
  return (
    <ul className="divide-y divide-outline">
      {rows.map((e) => (
        <li key={e.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5 text-sm">
          <StatusTag meta={e.action === "isolate" ? ISOLATE_TAG : RESTORE_TAG} />
          <div className="min-w-48 flex-1">
            <p className="text-ink">
              {ISOLATION_REASON[e.reason] ?? e.reason}
              {e.actorName && <span className="text-ink-muted"> · oleh {e.actorName}</span>}
              {usernames && <span className="font-mono text-xs text-ink-muted"> · {usernames.get(e.subscriptionId)}</span>}
            </p>
            {e.detail && <p className="text-xs whitespace-pre-line break-words text-ink-muted">{e.detail}</p>}
          </div>
          <div className="text-right">
            <StatusTag map={ISOLATION_RESULT} value={e.result} />
            <p className="mt-0.5 text-xs text-ink-muted">{formatDateTime(e.executedAt)}</p>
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
          <span className="text-xs text-ink-muted">{data.audit.length} catatan terakhir</span>
        </CardHeader>
        <CardContent>{data.audit.length === 0 ? <SectionEmpty>Belum ada catatan.</SectionEmpty> : <AuditList rows={data.audit} usernames={usernames} />}</CardContent>
      </Card>
    </div>
  );
}

function WorkOrderList({ rows }: { rows: WorkOrderRow[] }) {
  return (
    <ul className="divide-y divide-outline">
      {rows.map((w) => (
        <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
          <Link to="/work-orders/$woId" params={{ woId: w.id }} className={cn(TAP_LINK, "font-mono text-xs font-semibold")}>
            {w.code}
          </Link>
          <span className="text-xs font-medium text-ink-soft">{WO_TYPE_LABELS[w.type] ?? w.type}</span>
          <span className="min-w-0 flex-1 text-ink">{w.title}</span>
          <StatusTag map={WO_STATUS} value={w.status} />
          <span className="w-full text-xs text-ink-muted sm:w-auto">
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
          <li key={r.id} className="border-l-2 border-outline pl-3 text-sm">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-ink">{AUDIT_ACTIONS[r.action] ?? r.action}</span>
              {r.entityType === "subscription" && r.entityId && usernames.get(r.entityId) && (
                <span className="font-mono text-xs text-ink-muted">{usernames.get(r.entityId)}</span>
              )}
              <span className="text-xs text-ink-muted">
                {formatDateTime(r.at)}
                {r.actorLabel ? ` · ${r.actorLabel}` : ""}
              </span>
            </p>
            {r.action.startsWith("network.") && isRecord(r.after) && <NetworkAuditDetail after={r.after} />}
            {!r.action.startsWith("network.") && list.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-ink-soft">
                {list.map((ch) => (
                  <li key={ch.key}>
                    <span className="text-ink-muted">{FIELD_LABELS[ch.key] ?? ch.key}:</span>{" "}
                    {ch.from !== undefined && (
                      <>
                        <span className="text-ink-muted line-through">{ch.from}</span>
                        <span className="sr-only"> menjadi </span>
                        <span aria-hidden> → </span>
                      </>
                    )}
                    <span className="text-ink">{ch.to}</span>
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
    <div className="mt-1 space-y-0.5 text-xs text-ink-soft">
      {result && <StatusTag meta={result} />}
      {typeof after.detail === "string" && <p className="whitespace-pre-line break-words">{after.detail}</p>}
    </div>
  );
}
