/** Profil pelanggan 360°: ringkasan, layanan, tagihan, perangkat, riwayat, lokasi. Tab aktif disimpan di URL. */
import { attachmentKindLabel, canDeleteAttachments, distanceMeters, formatCoordinate, formatRupiah, googleMapsLink, ticketPermissions, waMeLink } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink, FileText, Map as MapIcon, MapPin, MessageCircle, Pencil, Plus, Trash2 } from "lucide-react";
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
  LoadingBlock,
  Tabs,
  type TabItem,
} from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { customerQuery, meQuery, useApiMutation } from "../../lib/queries";
import type { CustomerProfile, NetworkJobAction, SubscriptionDetail } from "../../lib/types";
import { cn, formatDateTime, formatNumber, formatPhone } from "../../lib/utils";
import {
  AddSubscriptionDialog,
  ChangePackageDialog,
  ChangeStatusDialog,
  DeferIsolationDialog,
  EditCustomerDialog,
  MovePortDialog,
  PppoePasswordDialog,
} from "./dialogs";
import { NetworkActionDialog } from "../network/action-dialog";
import { BillingTab, DevicesTab, HistoryTab, ServicesTab, topologyPath, type SubscriptionAction } from "./profile-sections";
import { NetworkTab } from "./network-tab";
import { DueDate, InfoRow, SubscriptionStatusBadge, useCustomerPermissions } from "./shared";
import { CustomerTicketsTab } from "../tickets/customer-tab";
import { PortalLoginLinkButton } from "./portal-login-link";
import { CustomerOnlineCharges } from "../online-payments/customer-charges";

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

export function CustomerProfilePage({ customerId, tab: requestedTab }: { customerId: string; tab: ProfileTab }) {
  let tab = requestedTab;
  const perms = useCustomerPermissions();
  const me = useQuery(meQuery);
  const navigate = useNavigate({ from: "/customers/$customerId" });
  const profile = useQuery({ ...customerQuery(customerId), enabled: perms.canRead });
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);

  const setTab = (t: ProfileTab) => void navigate({ search: t === "ringkasan" ? {} : { tab: t }, replace: true });

  if (!perms.canRead) {
    return (
      <Page>
        <EmptyState title="Tidak punya akses">Data pelanggan hanya untuk admin, kasir, NOC, teknisi, sales, super admin & owner.</EmptyState>
      </Page>
    );
  }

  const back = (
    <Link to="/customers" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
      <ArrowLeft className="size-4" /> Pelanggan
    </Link>
  );
  if (profile.isPending) return <Page>{back}<LoadingBlock /></Page>;
  if (profile.isError) {
    return (
      <Page>
        {back}
        <ErrorBlock error={profile.error} onRetry={() => void profile.refetch()} />
      </Page>
    );
  }

  const data = profile.data;
  const c = data.customer;
  const main = data.subscriptions.find((s) => s.isMain) ?? null;
  const canTickets = ticketPermissions(me.data?.roles ?? []).manage;
  const liveCount = data.subscriptions.filter((s) => s.status !== "terminated").length;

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

  return (
    <Page>
      {back}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">{c.name}</h1>
            <SubscriptionStatusBadge status={main?.status} isFasum={main?.isFasum} deferredUntil={main?.isolationDeferred ? main.isolationDeferredUntil : null} />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-500">
            <span className="font-mono font-semibold text-brand-700">{c.code}</span>
            {c.phone && <span>· {formatPhone(c.phone)}</span>}
            {main?.package && <span>· {main.package.name}</span>}
            {liveCount > 1 && <span>· {liveCount} layanan aktif</span>}
          </p>
        </div>
        {perms.canWrite && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setDialog({ kind: "edit" })}>
              <Pencil className="size-4" /> Ubah data
            </Button>
            <Button variant="outline" onClick={() => setDialog({ kind: "add-sub" })}>
              <Plus className="size-4" /> Tambah layanan
            </Button>
          </div>
        )}
      </div>

      <PortalLoginLinkButton customerId={customerId} />
      <Tabs items={tabs} value={tab} onChange={setTab} className="mb-5" />

      {tab === "ringkasan" && <SummaryTab data={data} showNik={perms.canSeeNik} onTab={setTab} />}
      {tab === "layanan" && (
        <ServicesTab
          data={data}
          perms={perms}
          onAction={(kind, sub) => setDialog({ kind, sub })}
          onNetworkAction={(action, sub) => setDialog({ kind: "network", action, sub })}
          onAdd={() => setDialog({ kind: "add-sub" })}
        />
      )}
      {tab === "tagihan" && <BillingTab data={data} />}
      {tab === "tagihan" && <div className="mt-4 empty:hidden"><CustomerOnlineCharges customerId={customerId} /></div>}
      {tab === "perangkat" && <DevicesTab data={data} />}
      {tab === "jaringan" && <NetworkTab data={data} />}
      {tab === "tiket" && <CustomerTicketsTab customerId={customerId} customerLabel={`${c.code} · ${c.name}`} />}
      {tab === "riwayat" && <HistoryTab data={data} />}
      {tab === "lokasi" && <LocationTab data={data} canWrite={perms.canWrite} onEdit={() => setDialog({ kind: "edit" })} />}

      {dialog?.kind === "edit" && <EditCustomerDialog customer={c} showNik={perms.canSeeNik} onClose={close} />}
      {dialog?.kind === "add-sub" && <AddSubscriptionDialog customer={c} onClose={close} />}
      {dialog?.kind === "package" && <ChangePackageDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "status" && <ChangeStatusDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "move" && <MovePortDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "pppoe" && <PppoePasswordDialog sub={dialog.sub} perms={perms} onClose={close} />}
      {dialog?.kind === "defer" && <DeferIsolationDialog sub={dialog.sub} onClose={close} />}
      {dialog?.kind === "network" && (
        <NetworkActionDialog
          subscriptionId={dialog.sub.id}
          action={dialog.action}
          subject={`${c.code} · ${c.name} · PPPoE ${dialog.sub.pppoeUsername}`}
          onClose={close}
        />
      )}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Ringkasan
// ---------------------------------------------------------------------------
function SummaryTab({ data, showNik, onTab }: { data: CustomerProfile; showNik: boolean; onTab: (t: ProfileTab) => void }) {
  const c = data.customer;
  const main = data.subscriptions.find((s) => s.isMain) ?? null;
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

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Data pelanggan</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y divide-slate-100">
            <InfoRow label="ID pelanggan">
              <span className="font-mono font-semibold">{c.code}</span>
              <span className="ml-2 text-xs text-slate-500">{c.idStrategy === "manual" ? "ID manual" : "otomatis"}</span>
            </InfoRow>
            <InfoRow label="Nama">{c.name}</InfoRow>
            <InfoRow label="WhatsApp">
              {c.phone ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  {formatPhone(c.phone)}
                  <a
                    href={waMeLink(c.phone)}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline"
                  >
                    <MessageCircle className="size-3" /> Chat
                  </a>
                </span>
              ) : (
                "–"
              )}
            </InfoRow>
            <InfoRow label="Alamat">{c.address || "–"}</InfoRow>
            {showNik && (
              <InfoRow label="NIK" mono>
                {c.nik || "–"}
              </InfoRow>
            )}
            <InfoRow label="Closing oleh">{closing || "–"}</InfoRow>
            <InfoRow label="Program cashback">{c.cashbackProgram || "–"}</InfoRow>
            <InfoRow label="Catatan">{c.notes ? <span className="whitespace-pre-line">{c.notes}</span> : "–"}</InfoRow>
            <InfoRow label="Terdaftar">{formatDateTime(c.createdAt)}</InfoRow>
          </dl>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Layanan utama</CardTitle>
            <button className="text-xs text-brand-700 hover:underline" onClick={() => onTab("layanan")}>
              Semua layanan
            </button>
          </CardHeader>
          <CardContent>
            {main ? (
              <dl>
                <InfoRow label="Status">
                  <SubscriptionStatusBadge status={main.status} isFasum={main.isFasum} />
                </InfoRow>
                <InfoRow label="Paket">
                  {main.package ? `${main.package.name} · ${formatRupiah(main.package.price)}/bulan` : "–"}
                </InfoRow>
                <InfoRow label="Jatuh tempo">
                  <DueDate date={main.nextDueDate} state={main.dueState} today={data.today} />
                </InfoRow>
                <InfoRow label="ODP · port" mono>
                  {main.topology.odpCode ? `${main.topology.odpCode} · ${main.topology.portNo}` : "–"}
                </InfoRow>
                <InfoRow label="PPPoE" mono>
                  {main.pppoeUsername}
                </InfoRow>
              </dl>
            ) : (
              <p className="text-sm text-slate-500">Belum ada layanan.</p>
            )}
          </CardContent>
        </Card>

        {!data.restricted && (
          <Card>
            <CardHeader>
              <CardTitle>Pembayaran</CardTitle>
              <button className="text-xs text-brand-700 hover:underline" onClick={() => onTab("tagihan")}>
                Riwayat
              </button>
            </CardHeader>
            <CardContent>
              <dl>
                <InfoRow label="Jumlah transaksi">{formatNumber(data.paymentSummary.count)}</InfoRow>
                <InfoRow label="Total dibayar">{formatRupiah(data.paymentSummary.totalAmount)}</InfoRow>
                <InfoRow label="Terakhir bayar">{formatDateTime(data.paymentSummary.lastPaidAt)}</InfoRow>
              </dl>
            </CardContent>
          </Card>
        )}
      </div>

      {!data.restricted && (
      <Card className="lg:col-span-3">
        <CardHeader>
          <CardTitle>Foto & lampiran</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <AttachmentGallery
            ownerType="customer"
            ownerId={data.customer.id}
            editable
            emptyText="Belum ada foto pelanggan (rumah, KTP, ONT, redaman)."
          />
          {/* Lampiran per layanan (mis. hasil migrasi spreadsheet: foto jalur kabel, modem, speedtest) */}
          {serviceAttachments.length > 0 && (
            <div className="border-t border-slate-100 pt-4">
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Lampiran layanan</p>
              <ul className="divide-y divide-slate-100">
                {serviceAttachments.map((a) => {
                  const safeUrl = a.externalUrl && /^https?:\/\//i.test(a.externalUrl) ? a.externalUrl : null;
                  const meta = [a.mimeType, a.sizeBytes ? `${formatNumber(Math.ceil(a.sizeBytes / 1024))} KB` : null, formatDateTime(a.createdAt)];
                  return (
                    <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                      <FileText className="size-4 text-slate-400" />
                      <span className="font-medium text-slate-800">{attachmentKindLabel(a.kind)}</span>
                      <span className="text-xs text-slate-500">{meta.filter(Boolean).join(" · ")}</span>
                      <span className="ml-auto flex items-center gap-2">
                        {safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="inline-flex items-center gap-1 text-xs text-brand-700 hover:underline"
                          >
                            Buka <ExternalLink className="size-3" />
                          </a>
                        ) : (
                          a.hasFile && <span className="text-xs text-slate-500">File tersimpan di server</span>
                        )}
                        {canDeleteServiceAttachment && (
                          <button
                            type="button"
                            onClick={() => confirmRemove(a)}
                            disabled={removeServiceAttachment.isPending}
                            className="rounded-md p-1 text-slate-400 transition-colors hover:text-red-600 disabled:opacity-50"
                            aria-label={`Hapus lampiran ${attachmentKindLabel(a.kind)}`}
                            title="Hapus"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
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
// Lokasi
// ---------------------------------------------------------------------------
function LocationTab({ data, canWrite, onEdit }: { data: CustomerProfile; canWrite: boolean; onEdit: () => void }) {
  const c = data.customer;
  const live = data.subscriptions.filter((s) => s.status !== "terminated");

  if (!c.location) {
    return (
      <EmptyState icon={<MapPin className="size-8" />} title="Belum ada titik lokasi rumah">
        <p>{c.locationRaw ? `Teks lokasi tersimpan: "${c.locationRaw}" (belum bisa dibaca sebagai koordinat).` : "Tambahkan koordinat atau Plus Code dari Google Maps."}</p>
        {canWrite && (
          <Button size="sm" variant="outline" className="mt-3" onClick={onEdit}>
            <Pencil className="size-3.5" /> Isi titik lokasi
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Titik rumah</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="divide-y divide-slate-100">
            <InfoRow label="Koordinat" mono>
              {formatCoordinate(c.location, 6)}
            </InfoRow>
            {c.locationRaw && c.locationRaw !== formatCoordinate(c.location) && <InfoRow label="Input asli">{c.locationRaw}</InfoRow>}
            <InfoRow label="Alamat">{c.address || "–"}</InfoRow>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Link to="/map" search={{ customer: c.id }} className={buttonClass("primary", "sm")}>
              <MapIcon className="size-4" /> Lihat di peta jaringan
            </Link>
            <a href={googleMapsLink(c.location)} target="_blank" rel="noreferrer noopener" className={buttonClass("outline", "sm")}>
              Google Maps <ExternalLink className="size-3.5" />
            </a>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Jarak ke ODP</CardTitle>
        </CardHeader>
        <CardContent>
          {live.length === 0 ? (
            <p className="text-sm text-slate-500">Tidak ada layanan aktif.</p>
          ) : (
            <ul className="space-y-3">
              {live.map((s) => {
                const odp = s.topology.odpLocation;
                const m = odp ? Math.round(distanceMeters(c.location!, odp)) : null;
                return (
                  <li key={s.id} className="text-sm">
                    <p className="font-mono text-xs text-slate-500">{s.pppoeUsername}</p>
                    <p className="text-slate-800">{topologyPath(s) || "–"}</p>
                    <p className={cn("text-xs", m !== null && m > 250 ? "font-medium text-amber-700" : "text-slate-500")}>
                      {m === null ? "ODP belum punya titik lokasi" : `± ${formatNumber(m)} m garis lurus${m > 250 ? " (jauh, cek ulang titik)" : ""}`}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-3 text-xs text-slate-400">Panjang kabel drop aktual biasanya lebih jauh dari jarak garis lurus.</p>
        </CardContent>
      </Card>
    </div>
  );
}

