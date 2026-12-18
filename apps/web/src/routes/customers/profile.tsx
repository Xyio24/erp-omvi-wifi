/**
 * Profil pelanggan 360° (pola Detail, rencana bagian 3): kepala halaman (nama, status, ID, Bayar, link portal,
 * "Aksi lain"), rail fakta (layanan utama dengan jalur serat, pembayaran, kontak), dan tab. Tab aktif disimpan di URL.
 */
import { attachmentKindLabel, canDeleteAttachments, distanceMeters, formatCoordinate, formatRupiah, googleMapsLink, ticketPermissions, waMeLink } from "@omvi/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Banknote, ExternalLink, FileText, Map as MapIcon, MessageCircle, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { AttachmentGallery } from "../../components/attachments/attachment-gallery";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBlock,
  FactList,
  FiberPath,
  ForbiddenState,
  LoadingState,
  PageHeader,
  Panel,
  StatusGlyph,
  TabPanel,
  Tabs,
  type Fact,
  type MenuEntry,
  type TabItem,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { customerQuery, meQuery, useApiMutation } from "../../lib/queries";
import type { CustomerProfile, NetworkJobAction, SubscriptionDetail } from "../../lib/types";
import { cn, formatDateTime, formatNumber, formatPhone } from "../../lib/utils";
import { qs } from "../finance/shared";
import { NetworkActionDialog } from "../network/action-dialog";
import { CustomerOnlineCharges } from "../online-payments/customer-charges";
import type { OnlineChargeList } from "../online-payments/types";
import { CustomerTicketsTab } from "../tickets/customer-tab";
import {
  AddSubscriptionDialog,
  ChangePackageDialog,
  ChangeStatusDialog,
  DeferIsolationDialog,
  EditCustomerDialog,
  MovePortDialog,
  PppoePasswordDialog,
} from "./dialogs";
import { DueDateCorrectionDialog } from "./due-date-correction";
import { NetworkTab } from "./network-tab";
import { PortalLoginLinkButton } from "./portal-login-link";
import { BillingTab, DevicesTab, HistoryTab, ServicesTab, type SubscriptionAction } from "./profile-sections";
import { DueDate, SubscriptionStatusBadge, TAP_LINK, useCustomerPermissions } from "./shared";
import { useReturnFocus } from "./return-focus";
import { fiberHops } from "./topology-hops";

export const PROFILE_TABS = ["ringkasan", "layanan", "tagihan", "perangkat", "jaringan", "tiket", "riwayat", "lokasi"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

/** validateSearch untuk /customers/$customerId: hanya ?tab= yang dikenal. */
export function parseProfileSearch(s: Record<string, unknown>): { tab?: ProfileTab } {
  const tab = PROFILE_TABS.find((t) => t === s.tab);
  return tab && tab !== "ringkasan" ? { tab } : {};
}

type DialogState =
  | { kind: "edit" }
  | { kind: "add-sub" }
  | { kind: SubscriptionAction; sub: SubscriptionDetail }
  | { kind: "network"; action: NetworkJobAction; sub: SubscriptionDetail }
  | null;

const TAB_ID_BASE = "profil";
/** Di HP bilah tab lengket di bawah bilah atas (56px): elemen yang difokus di panel tidak tertutup bilah tab. */
const PANEL_SCROLL_MARGIN = "max-md:[&_:is(a,button,input,select,textarea,summary,[tabindex])]:scroll-mt-32";

const breadcrumb = [
  <Link key="list" to="/customers">
    Pelanggan
  </Link>,
];

export function CustomerProfilePage({ customerId, tab: requestedTab }: { customerId: string; tab: ProfileTab }) {
  let tab = requestedTab;
  const perms = useCustomerPermissions();
  const me = useQuery(meQuery);
  const navigate = useNavigate({ from: "/customers/$customerId" });
  const profile = useQuery({ ...customerQuery(customerId), enabled: perms.canRead });
  const [dialog, setDialogState] = useState<DialogState>(null);
  const focus = useReturnFocus();
  const setDialog = (d: Exclude<DialogState, null>) => {
    focus.remember();
    setDialogState(d);
  };
  const close = () => {
    setDialogState(null);
    focus.restore();
  };

  const setTab = (t: ProfileTab) => void navigate({ search: t === "ringkasan" ? {} : { tab: t }, replace: true });

  if (!perms.canRead) {
    return (
      <Page>
        <PageHeader size="display" title="Profil pelanggan" breadcrumb={breadcrumb} />
        <ForbiddenState message="Data pelanggan hanya untuk admin, kasir, NOC, teknisi, sales, super admin dan owner." />
      </Page>
    );
  }

  if (profile.isPending || profile.isError) {
    return (
      <Page>
        <PageHeader size="display" title="Profil pelanggan" breadcrumb={breadcrumb} />
        {profile.isPending ? <LoadingState label="Memuat profil pelanggan…" rows={4} /> : <ErrorBlock error={profile.error} onRetry={() => void profile.refetch()} />}
      </Page>
    );
  }

  const data = profile.data;
  const c = data.customer;
  const main = data.subscriptions.find((s) => s.isMain) ?? null;
  const canTickets = ticketPermissions(me.data?.roles ?? []).manage;
  const liveCount = data.subscriptions.filter((s) => s.status !== "terminated").length;
  const payable = perms.canPay && main && !main.isFasum && (main.status === "active" || main.status === "isolated") ? main : null;

  // Sales membaca profil tanpa tagihan dan riwayat (server mengosongkan datanya: data.restricted)
  const tabs: TabItem<ProfileTab>[] = [
    { key: "ringkasan", label: "Ringkasan" },
    { key: "layanan", label: "Layanan", badge: data.subscriptions.length },
    ...(data.restricted ? [] : [{ key: "tagihan" as const, label: "Tagihan", badge: data.payments.length || undefined }]),
    { key: "perangkat", label: "Perangkat" },
    // Grafik NOC (redaman, traffic, status ONU): hanya untuk NOC, admin, super admin & owner
    ...(perms.canNetwork ? [{ key: "jaringan" as const, label: "Jaringan" }] : []),
    ...(canTickets ? [{ key: "tiket" as const, label: "Tiket" }] : []),
    ...(data.restricted ? [] : [{ key: "riwayat" as const, label: "Riwayat" }]),
    { key: "lokasi", label: "Lokasi" },
  ];
  if (!tabs.some((t) => t.key === tab)) tab = "ringkasan";

  const overflow: MenuEntry[] = perms.canWrite
    ? [
        { label: "Ubah data", onSelect: () => setDialog({ kind: "edit" }) },
        { label: "Tambah layanan", onSelect: () => setDialog({ kind: "add-sub" }) },
      ]
    : [];

  return (
    <Page>
      <PageHeader
        size="display"
        breadcrumb={breadcrumb}
        // Di bawah xl aksi selalu di baris sendiri: tanpa ini lebar judul yang berubah saat dimuat memindahkan aksi (CLS)
        className="max-xl:[&>div:last-child]:basis-full"
        title={c.name}
        meta={
          <>
            <SubscriptionStatusBadge
              status={main?.status}
              isFasum={main?.isFasum}
              deferredUntil={main?.isolationDeferred ? main.isolationDeferredUntil : null}
              size="md"
            />
            <span className="rounded-chip bg-surface-sunken px-2 py-0.5 font-mono text-sm font-medium text-ink">{c.code}</span>
            {main?.package && <span className="text-sm text-ink-muted">{main.package.name}</span>}
            {liveCount > 1 && <span className="text-sm text-ink-muted">{liveCount} layanan aktif</span>}
          </>
        }
        actions={
          <>
            {payable && (
              <Link to="/kasir" search={{ customer: c.id, subscription: payable.id }} className={buttonClass()}>
                <Banknote className="size-4" aria-hidden /> Bayar
              </Link>
            )}
            <PortalLoginLinkButton customerId={customerId} />
          </>
        }
        overflowActions={overflow}
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <FactsRail data={data} main={main} onTab={setTab} />

        <div className="min-w-0 xl:col-start-1 xl:row-start-1">
          <Tabs
            items={tabs}
            value={tab}
            onChange={setTab}
            label="Bagian profil"
            idBase={TAB_ID_BASE}
            className="mb-5 max-md:sticky max-md:top-14 max-md:z-20"
          />
          <TabPanel idBase={TAB_ID_BASE} tabKey={tab} className={cn("min-w-0", PANEL_SCROLL_MARGIN)}>
            {tab === "ringkasan" && <SummaryTab data={data} showNik={perms.canSeeNik} />}
            {tab === "layanan" && (
              <ServicesTab
                data={data}
                perms={perms}
                onAction={(kind, sub) => setDialog({ kind, sub })}
                onNetworkAction={(action, sub) => setDialog({ kind: "network", action, sub })}
                onAdd={() => setDialog({ kind: "add-sub" })}
              />
            )}
            {tab === "tagihan" && (
              <div className="space-y-4">
                <BillingTab data={data} canPay={perms.canPay} />
                <OnlineChargesSection customerId={customerId} allowed={perms.canPay} />
              </div>
            )}
            {tab === "perangkat" && <DevicesTab data={data} />}
            {tab === "jaringan" && <NetworkTab data={data} />}
            {tab === "tiket" && <CustomerTicketsTab customerId={customerId} customerLabel={`${c.code} · ${c.name}`} />}
            {tab === "riwayat" && <HistoryTab data={data} />}
            {tab === "lokasi" && <LocationTab data={data} canWrite={perms.canWrite} onEdit={() => setDialog({ kind: "edit" })} />}
          </TabPanel>
        </div>
      </div>

      {dialog?.kind === "edit" && <EditCustomerDialog customer={c} showNik={perms.canSeeNik} onClose={close} />}
      {dialog?.kind === "add-sub" && <AddSubscriptionDialog customer={c} onClose={close} />}
      {dialog?.kind === "package" && <ChangePackageDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "status" && <ChangeStatusDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "move" && <MovePortDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "pppoe" && <PppoePasswordDialog sub={dialog.sub} perms={perms} onClose={close} />}
      {dialog?.kind === "defer" && <DeferIsolationDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "due-date" && <DueDateCorrectionDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "network" && (
        <NetworkActionDialog subscriptionId={dialog.sub.id} action={dialog.action} subject={`${c.code} · ${c.name} · PPPoE ${dialog.sub.pppoeUsername}`} onClose={close} />
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Rail fakta: layanan utama (dengan jalur serat), pembayaran, kontak
// ---------------------------------------------------------------------------
function FactsRail({ data, main, onTab }: { data: CustomerProfile; main: SubscriptionDetail | null; onTab: (t: ProfileTab) => void }) {
  const c = data.customer;
  const hops = main ? fiberHops(main.topology) : [];
  const mainFacts: Fact[] = main
    ? [
        { label: "Paket", value: main.package ? `${main.package.name} · ${formatRupiah(main.package.price)}/bulan` : null },
        { label: "Jatuh tempo", value: <DueDate date={main.nextDueDate} state={main.dueState} today={data.today} /> },
        { label: "PPPoE", value: main.pppoeUsername, mono: true },
      ]
    : [];
  return (
    <aside aria-label="Ringkasan pelanggan" className="grid content-start gap-4 md:grid-cols-2 xl:sticky xl:top-20 xl:col-start-2 xl:row-start-1 xl:grid-cols-1 xl:self-start">
      <Panel as="section" aria-labelledby="rail-main">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="rail-main" className="text-sm font-semibold text-ink">
            Layanan utama
          </h2>
          <button type="button" className={cn(TAP_LINK, "text-sm")} onClick={() => onTab("layanan")}>
            Semua layanan
          </button>
        </div>
        {main ? (
          <div className="space-y-3">
            {hops.length > 0 ? <FiberPath hops={hops} /> : <p className="text-sm text-ink-soft">Belum ada port ODP.</p>}
            <FactList facts={mainFacts} />
          </div>
        ) : (
          <p className="text-sm text-ink-soft">Belum ada layanan.</p>
        )}
      </Panel>

      {!data.restricted && (
        <Panel as="section" aria-labelledby="rail-pay">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 id="rail-pay" className="text-sm font-semibold text-ink">
              Pembayaran
            </h2>
            <button type="button" className={cn(TAP_LINK, "text-sm")} onClick={() => onTab("tagihan")}>
              Riwayat pembayaran
            </button>
          </div>
          <FactList
            facts={[
              { label: "Jumlah transaksi", value: formatNumber(data.paymentSummary.count) },
              { label: "Total dibayar", value: formatRupiah(data.paymentSummary.totalAmount) },
              { label: "Terakhir bayar", value: data.paymentSummary.lastPaidAt ? formatDateTime(data.paymentSummary.lastPaidAt) : "Belum pernah" },
            ]}
          />
        </Panel>
      )}

      <Panel as="section" aria-labelledby="rail-contact" className="md:col-span-2 xl:col-span-1">
        <h2 id="rail-contact" className="mb-2 text-sm font-semibold text-ink">
          Kontak
        </h2>
        <FactList
          facts={[
            {
              label: "WhatsApp",
              value: c.phone ? (
                <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
                  {formatPhone(c.phone)}
                  <a href={waMeLink(c.phone)} target="_blank" rel="noreferrer noopener" className={cn(TAP_LINK, "text-sm")}>
                    <MessageCircle className="size-4" aria-hidden /> Chat
                  </a>
                </span>
              ) : null,
            },
            { label: "Alamat", value: c.address },
          ]}
        />
      </Panel>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Ringkasan
// ---------------------------------------------------------------------------
function SummaryTab({ data, showNik }: { data: CustomerProfile; showNik: boolean }) {
  const c = data.customer;
  const closing = [c.closingByStaffName, c.closingByLabel].filter(Boolean).join(" · ");
  // Lampiran milik pelanggan tampil di galeri (upload/hapus lewat /api/attachments); sisanya per layanan
  const serviceAttachments = data.attachments.filter((a) => a.ownerType !== "customer");
  const me = useQuery(meQuery);
  const { confirm } = useConfirm();
  const canDeleteServiceAttachment = canDeleteAttachments(me.data?.roles ?? []);
  const removeServiceAttachment = useApiMutation({
    fn: (id: string) => api(`/attachments/${id}`, { method: "DELETE" }),
    invalidate: [customerQuery(c.id).queryKey],
    success: "Lampiran dihapus",
  });
  async function confirmRemove(a: CustomerProfile["attachments"][number]) {
    const what = a.hasFile ? "lampiran" : "link foto";
    const ok = await confirm({
      title: `Hapus ${what} "${attachmentKindLabel(a.kind)}"?`,
      message: "Lampiran yang dihapus tidak bisa dikembalikan.",
      confirmLabel: a.hasFile ? "Hapus lampiran" : "Hapus link",
      destructive: true,
    });
    if (!ok) return;
    removeServiceAttachment.mutate(a.id);
  }

  const facts: Fact[] = [
    {
      label: "ID pelanggan",
      value: (
        <span>
          <span className="font-mono font-semibold">{c.code}</span>
          <span className="ml-2 text-xs text-ink-muted">{c.idStrategy === "manual" ? "ID manual" : "otomatis"}</span>
        </span>
      ),
    },
    { label: "Nama", value: c.name },
    { label: "WhatsApp", value: c.phone ? formatPhone(c.phone) : null },
    { label: "Alamat", value: c.address },
    ...(showNik ? [{ label: "NIK", value: c.nik, mono: true }] : []),
    { label: "Closing oleh", value: closing },
    { label: "Program cashback", value: c.cashbackProgram },
    { label: "Catatan", value: c.notes ? <span className="whitespace-pre-line">{c.notes}</span> : null },
    { label: "Terdaftar", value: formatDateTime(c.createdAt) },
  ];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Data pelanggan</CardTitle>
        </CardHeader>
        <CardContent>
          <FactList facts={facts} layout="stack" />
        </CardContent>
      </Card>

      {!data.restricted && (
        <Card>
          <CardHeader>
            <CardTitle>Foto dan lampiran</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <AttachmentGallery ownerType="customer" ownerId={data.customer.id} editable emptyText="Belum ada foto pelanggan (rumah, KTP, ONT, redaman)." />
            {/* Lampiran per layanan (mis. hasil migrasi spreadsheet: foto jalur kabel, modem, speedtest) */}
            {serviceAttachments.length > 0 && (
              <div className="border-t border-outline pt-4">
                <h3 className="mb-1 text-sm font-medium text-ink">Lampiran layanan</h3>
                <ul className="divide-y divide-outline">
                  {serviceAttachments.map((a) => {
                    const safeUrl = a.externalUrl && /^https?:\/\//i.test(a.externalUrl) ? a.externalUrl : null;
                    const meta = [a.mimeType, a.sizeBytes ? `${formatNumber(Math.ceil(a.sizeBytes / 1024))} KB` : null, formatDateTime(a.createdAt)];
                    return (
                      <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                        <FileText className="size-4 text-ink-muted" aria-hidden />
                        <span className="font-medium text-ink">{attachmentKindLabel(a.kind)}</span>
                        <span className="text-xs text-ink-muted">{meta.filter(Boolean).join(" · ")}</span>
                        <span className="ml-auto flex items-center gap-2">
                          {safeUrl ? (
                            <a href={safeUrl} target="_blank" rel="noreferrer noopener" className={cn(TAP_LINK, "text-sm")}>
                              Buka lampiran <ExternalLink className="size-3.5" aria-hidden />
                            </a>
                          ) : (
                            a.hasFile && <span className="text-xs text-ink-muted">File tersimpan di server</span>
                          )}
                          {canDeleteServiceAttachment && (
                            <Button
                              size="icon"
                              variant="ghost"
                              onClick={() => void confirmRemove(a)}
                              disabled={removeServiceAttachment.isPending}
                              className="text-ink-soft hover:text-danger-strong"
                              aria-label={`Hapus lampiran ${attachmentKindLabel(a.kind)}`}
                              title="Hapus lampiran"
                            >
                              <Trash2 className="size-4" aria-hidden />
                            </Button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tagihan online (QRIS/VA): kueri yang sama dengan CustomerOnlineCharges (kunci sama, satu permintaan), di sini
// hanya untuk keadaan memuat dan galat yang sebelumnya diam (R-27). Isi daftarnya tetap dari modul kasir.
// ---------------------------------------------------------------------------
function OnlineChargesSection({ customerId, allowed }: { customerId: string; allowed: boolean }) {
  const q = useQuery({
    queryKey: ["gateway", "charges", "customer", customerId],
    queryFn: () => api<OnlineChargeList>(`/payment-gateway/charges${qs({ customerId, page: 1, pageSize: 10 })}`),
    placeholderData: keepPreviousData,
    enabled: allowed,
  });
  if (!allowed) return null;
  if (q.isPending) return <LoadingState label="Memuat pembayaran online…" className="py-4" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  return <CustomerOnlineCharges customerId={customerId} />;
}

// ---------------------------------------------------------------------------
// Lokasi
// ---------------------------------------------------------------------------
function LocationTab({ data, canWrite, onEdit }: { data: CustomerProfile; canWrite: boolean; onEdit: () => void }) {
  const c = data.customer;
  const live = data.subscriptions.filter((s) => s.status !== "terminated");

  if (!c.location) {
    return (
      <EmptyState
        title="Belum ada titik lokasi rumah"
        action={
          canWrite && (
            <Button variant="outline" onClick={onEdit}>
              <Pencil className="size-4" aria-hidden /> Isi titik lokasi
            </Button>
          )
        }
      >
        {c.locationRaw ? `Teks lokasi tersimpan: "${c.locationRaw}" (belum bisa dibaca sebagai koordinat).` : "Tambahkan koordinat atau Plus Code dari Google Maps."}
      </EmptyState>
    );
  }

  const facts: Fact[] = [
    { label: "Koordinat", value: formatCoordinate(c.location, 6), mono: true },
    ...(c.locationRaw && c.locationRaw !== formatCoordinate(c.location) ? [{ label: "Input asli", value: c.locationRaw }] : []),
    { label: "Alamat", value: c.address },
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Titik rumah</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <FactList facts={facts} />
          <div className="flex flex-wrap gap-2">
            <Link to="/map" search={{ customer: c.id }} className={buttonClass("primary", "sm")}>
              <MapIcon className="size-4" aria-hidden /> Lihat di peta jaringan
            </Link>
            <a href={googleMapsLink(c.location)} target="_blank" rel="noreferrer noopener" className={buttonClass("outline", "sm")}>
              Buka di Google Maps <ExternalLink className="size-3.5" aria-hidden />
            </a>
          </div>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Jarak ke ODP</CardTitle>
        </CardHeader>
        <CardContent>
          {live.length === 0 ? (
            <p className="text-sm text-ink-muted">Tidak ada layanan aktif.</p>
          ) : (
            <ul className="space-y-4">
              {live.map((s) => {
                const odp = s.topology.odpLocation;
                const m = odp ? Math.round(distanceMeters(c.location!, odp)) : null;
                const far = m !== null && m > 250;
                const hops = fiberHops(s.topology);
                return (
                  <li key={s.id} className="space-y-1 text-sm">
                    <p className="font-mono text-xs text-ink-muted">{s.pppoeUsername}</p>
                    {hops.length > 0 ? <FiberPath hops={hops} compact /> : <p className="text-ink-soft">Belum ada port ODP.</p>}
                    <p className={cn("flex items-center gap-1.5 text-xs", far ? "font-medium text-warning-ink" : "text-ink-muted")}>
                      {far && <StatusGlyph shape="triangle" />}
                      {m === null ? "ODP belum punya titik lokasi" : `± ${formatNumber(m)} m garis lurus${far ? " (jauh, cek ulang titik)" : ""}`}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-3 text-xs text-ink-muted">Panjang kabel drop aktual biasanya lebih jauh dari jarak garis lurus.</p>
        </CardContent>
      </Card>
    </div>
  );
}
