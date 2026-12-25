/** Tab "Pembayaran Online" di Keuangan: daftar tagihan QRIS/VA, antrean tinjauan, dan rekonsiliasi harian. */
import { CHARGE_STATUSES, CHARGE_STATUS_LABELS, formatRupiah, GATEWAY_CHANNELS, GATEWAY_CHANNEL_LABELS, GATEWAY_PROVIDER_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Eye, Plus, QrCode as QrIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  FactList,
  Field,
  FilterBar,
  Input,
  LoadingState,
  Pagination,
  Select,
  Stat,
  StatRow,
  tabIds,
  TabPanel,
  Tabs,
  type Column,
  type TabItem,
} from "../../components/ui";
import { api } from "../../lib/api";
import { cashierCustomerQuery, meQuery, useApiMutation } from "../../lib/queries";
import { useDebounced } from "../../lib/use-debounced";
import { formatDateTime } from "../../lib/utils";
import { CustomerPicker, useFinanceRole } from "../finance/shared";
import { CheckoutDialog } from "./checkout-dialog";
import { channelText, ChargePayload, ChargeStatusBadge, GatewayOffNotice } from "./charge-view";
import { chargesQuery, GATEWAY_KEYS, gatewayConfigQuery, gatewaySummaryQuery, type ChargeFilters } from "./queries";
import { ReconciliationPanel } from "./reconciliation";
import { ReviewPanel } from "./review";
import type { OnlineCharge } from "./types";

type SubTab = "daftar" | "tinjauan" | "rekonsiliasi";

const TEXT_LINK = "inline-flex items-center text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";
const REQUEST_SOURCE = { staff: "staf", portal: "portal pelanggan", system: "sistem" } as const;

function DetailDialog({ charge, onClose }: { charge: OnlineCharge; onClose: () => void }) {
  const { isManager } = useFinanceRole();
  const simulate = useApiMutation({
    fn: () => api(`/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} }),
    invalidate: GATEWAY_KEYS,
    success: "Pembayaran simulasi diproses",
    onSuccess: onClose,
  });
  const facts = [
    { label: "Provider", value: `${GATEWAY_PROVIDER_LABELS[charge.provider]}, ${charge.environment === "production" ? "produksi" : "sandbox"}` },
    { label: "Dibuat", value: `${formatDateTime(charge.createdAt)} (${REQUEST_SOURCE[charge.requestSource] ?? "sistem"})` },
    ...(charge.paidAt ? [{ label: "Dibayar", value: formatDateTime(charge.paidAt) }] : []),
    ...(charge.paymentCode && charge.paymentId
      ? [
          {
            label: "Pembayaran",
            value: (
              <a href={`/kuitansi/${charge.paymentId}`} target="_blank" rel="noreferrer" className={`${TEXT_LINK} font-mono`}>
                {charge.paymentCode}
              </a>
            ),
          },
        ]
      : []),
    ...(charge.failureReason ? [{ label: "Catatan", value: charge.failureReason }] : []),
    ...(charge.resolutionNote ? [{ label: "Penyelesaian", value: charge.resolutionNote }] : []),
  ];
  return (
    <Dialog open onClose={onClose} title={`Tagihan online ${charge.customerCode}`} description={charge.customerName} footer={<Button onClick={onClose}>Tutup</Button>}>
      <div className="space-y-4">
        <ChargePayload charge={charge} />
        <FactList facts={facts} />
        <Link to="/customers/$customerId" params={{ customerId: charge.customerId }} className={`${TEXT_LINK} text-sm`}>
          Buka profil pelanggan
        </Link>
        {isManager && charge.provider === "simulator" && charge.status === "pending" && (
          <div className="rounded-control border border-dashed border-outline-strong p-3">
            <p className="text-sm text-ink-muted">Provider simulator: bayar tagihan ini tanpa uang sungguhan (lewat jalur webhook yang sama).</p>
            <Button className="mt-2" size="sm" variant="outline" loading={simulate.isPending} onClick={() => simulate.mutate(undefined)}>
              Simulasikan pembayaran
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Pilih pelanggan lalu layanan, kemudian buka dialog checkout. */
function NewCheckout({ onClose }: { onClose: () => void }) {
  const [customerId, setCustomerId] = useState("");
  const [label, setLabel] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  const customer = useQuery({ ...cashierCustomerQuery(customerId), enabled: Boolean(customerId) });
  const subs = (customer.data?.subscriptions ?? []).filter((s) => s.payable);
  const sub = subs.find((s) => s.id === subscriptionId) ?? subs[0];
  return (
    <Dialog
      open
      onClose={onClose}
      title="Buat QR / VA untuk pelanggan"
      footer={
        <Button variant="outline" onClick={onClose}>
          Batal
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Pelanggan">
          {(id) => (
            <CustomerPicker
              id={id}
              value={customerId}
              label={label}
              onChange={(cid, l) => {
                setCustomerId(cid);
                setLabel(l);
                setSubscriptionId("");
              }}
            />
          )}
        </Field>
        {customerId && customer.isPending && <LoadingState label="Memuat layanan pelanggan…" className="py-4" />}
        {customerId && customer.isError && <ErrorBlock error={customer.error} onRetry={() => void customer.refetch()} />}
        {customerId && customer.isSuccess && subs.length === 0 && <p className="text-sm text-ink-muted">Pelanggan ini tidak punya layanan yang bisa dibayar.</p>}
        {sub && (
          <Field label="Layanan">
            {(id) => (
              <Select id={id} value={sub.id} onChange={(e) => setSubscriptionId(e.target.value)}>
                {subs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.pppoeUsername}, {s.package?.name ?? "–"}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {sub && <OpenCheckout key={sub.id} subscriptionId={sub.id} unitPrice={sub.package?.price} packageLabel={sub.package?.name} onClose={onClose} />}
      </div>
    </Dialog>
  );
}

function OpenCheckout({ subscriptionId, unitPrice, packageLabel, onClose }: { subscriptionId: string; unitPrice?: number; packageLabel?: string; onClose: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <QrIcon className="size-4" aria-hidden /> Lanjut pilih cara bayar
      </Button>
      {open && <CheckoutDialog subscriptionId={subscriptionId} unitPrice={unitPrice} packageLabel={packageLabel} onClose={onClose} />}
    </>
  );
}

function ChargesPanel() {
  const [filters, setFilters] = useState<ChargeFilters>({ page: 1, pageSize: 25 });
  const [q, setQ] = useState("");
  const debouncedQ = useDebounced(q.trim(), 400);
  const list = useQuery(chargesQuery(filters));
  const [detail, setDetail] = useState<OnlineCharge | null>(null);
  const [creating, setCreating] = useState(false);
  const set = (patch: Partial<ChargeFilters>) => setFilters((f) => ({ ...f, ...patch, page: patch.page ?? 1 }));
  const totals = Object.fromEntries((list.data?.byStatus ?? []).map((s) => [s.status, s]));
  const activeCount = [filters.status, filters.channel, filters.from, filters.to].filter(Boolean).length;

  useEffect(() => {
    setFilters((f) => (f.q === (debouncedQ || undefined) ? f : { ...f, q: debouncedQ || undefined, page: 1 }));
  }, [debouncedQ]);

  const columns: Column<OnlineCharge>[] = [
    { key: "dibuat", header: "Dibuat", cell: (c) => <span className="whitespace-nowrap">{formatDateTime(c.createdAt)}</span> },
    {
      key: "pelanggan",
      header: "Pelanggan",
      mobile: "title",
      cell: (c) => (
        <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className={`${TEXT_LINK} gap-1.5`}>
          <span className="font-mono">{c.customerCode}</span> {c.customerName}
        </Link>
      ),
    },
    { key: "cara", header: "Cara bayar", cell: (c) => `${channelText(c)}${c.provider === "simulator" ? " (simulator)" : ""}` },
    { key: "nominal", header: "Nominal", numeric: true, mobile: "title", cell: (c) => formatRupiah(c.amount) },
    { key: "status", header: "Status", cell: (c) => <ChargeStatusBadge charge={c} /> },
    {
      key: "pembayaran",
      header: "Pembayaran",
      cell: (c) =>
        c.paymentCode && c.paymentId ? (
          <a href={`/kuitansi/${c.paymentId}`} target="_blank" rel="noreferrer" className={`${TEXT_LINK} font-mono text-xs`}>
            {c.paymentCode}
          </a>
        ) : (
          "–"
        ),
    },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      className: "text-right",
      cell: (c) => (
        // Satu pelanggan bisa punya beberapa tagihan: nama tombol memuat cara bayar, status, dan waktu dibuat supaya unik
        <Button
          size="icon"
          variant="ghost"
          onClick={() => setDetail(c)}
          aria-label={`Detail tagihan ${c.customerCode}, ${channelText(c)}, ${CHARGE_STATUS_LABELS[c.status]}, dibuat ${formatDateTime(c.createdAt)}`}
        >
          <Eye className="size-4" aria-hidden />
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <StatRow>
        <Stat label="Menunggu bayar" value={totals.pending?.count ?? 0} hint={formatRupiah(totals.pending?.amount ?? 0)} />
        <Stat label="Lunas" value={totals.paid?.count ?? 0} hint={formatRupiah(totals.paid?.amount ?? 0)} />
        <Stat label="Perlu ditinjau" value={totals.review?.count ?? 0} hint={formatRupiah(totals.review?.amount ?? 0)} />
        <Stat label="Kedaluwarsa atau gagal" value={(totals.expired?.count ?? 0) + (totals.failed?.count ?? 0)} />
      </StatRow>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <FilterBar
          // HP: bilah memakai satu baris penuh dan "Buat QR / VA" turun ke baris sendiri; berdampingan hanya dari sm
          // (di 360px kolom cari tersisa 125px dan placeholder terbaca "Kode ata"; gerbang v3)
          className="w-full sm:w-auto sm:min-w-0 sm:flex-1"
          search={{ label: "Cari tagihan online", value: q, onChange: setQ, placeholder: "Kode, nama, referensi" }}
          activeCount={activeCount}
          resultCount={list.data ? `${list.data.total} tagihan` : undefined}
          onClear={() => {
            setQ("");
            setFilters({ page: 1, pageSize: 25 });
          }}
          filters={
            <>
              <Field label="Status" className="w-44">
                {(id) => (
                  <Select id={id} controlSize="sm" value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value || undefined })}>
                    <option value="">Semua status</option>
                    {CHARGE_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {CHARGE_STATUS_LABELS[s]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Cara bayar" className="w-44">
                {(id) => (
                  <Select id={id} controlSize="sm" value={filters.channel ?? ""} onChange={(e) => set({ channel: e.target.value || undefined })}>
                    <option value="">Semua cara bayar</option>
                    {GATEWAY_CHANNELS.map((c) => (
                      <option key={c} value={c}>
                        {GATEWAY_CHANNEL_LABELS[c]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Dari" className="w-40">
                {(id) => <Input id={id} controlSize="sm" type="date" value={filters.from ?? ""} max={filters.to} onChange={(e) => set({ from: e.target.value || undefined })} />}
              </Field>
              <Field label="Sampai" className="w-40">
                {(id) => <Input id={id} controlSize="sm" type="date" value={filters.to ?? ""} min={filters.from} onChange={(e) => set({ to: e.target.value || undefined })} />}
              </Field>
            </>
          }
        />
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" aria-hidden /> Buat QR / VA
        </Button>
      </div>
      <DataTable
        label="Tagihan online"
        columns={columns}
        rows={list.data?.items}
        rowKey={(c) => c.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        empty={
          <EmptyState icon={<QrIcon className="size-8" />} title="Belum ada tagihan online">
            Buat QR/VA dari halaman Kasir atau tombol Buat QR / VA. Pembayaran yang masuk otomatis tercatat di buku kas.
          </EmptyState>
        }
        pagination={
          list.data && list.data.total > list.data.pageSize ? (
            <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPageChange={(page) => set({ page })} />
          ) : undefined
        }
      />
      {detail && <DetailDialog charge={detail} onClose={() => setDetail(null)} />}
      {creating && <NewCheckout onClose={() => setCreating(false)} />}
    </div>
  );
}

export function OnlinePaymentsTab() {
  const { isManager } = useFinanceRole();
  const me = useQuery(meQuery);
  const [tab, setTab] = useState<SubTab>("daftar");
  const summary = useQuery(gatewaySummaryQuery);
  const config = useQuery({ ...gatewayConfigQuery, enabled: isManager });
  const reviewCount = (summary.data?.review ?? 0) + (summary.data?.unknownEvents ?? 0);
  const items: TabItem<SubTab>[] = [
    { key: "daftar", label: "Tagihan online" },
    { key: "tinjauan", label: "Tinjauan", badge: reviewCount || undefined },
    ...(isManager ? [{ key: "rekonsiliasi" as const, label: "Rekonsiliasi" }] : []),
  ];
  const provider = config.data?.settings.provider;
  // Catatan "belum aktif" muncul di atas tab: tunggu pengaturan dulu supaya isi tidak terdorong turun (CLS)
  if (me.isPending || (isManager && config.isPending)) return <LoadingState label="Memuat pembayaran online…" />;
  return (
    <div className="space-y-4">
      {provider === "none" && (
        <GatewayOffNotice>
          Pembayaran online belum aktif. Owner memilih provider dan menyimpan kunci API di Pengaturan › Payment gateway (panduan: docs/payment-gateway.md).
        </GatewayOffNotice>
      )}
      <Tabs idBase="pembayaran-online" label="Pembayaran online" items={items} value={tab} onChange={setTab} />
      <TabPanel idBase="pembayaran-online" tabKey={tab}>
        {tab === "daftar" && <ChargesPanel />}
        {tab === "tinjauan" && <ReviewPanel canAct={isManager} panelId={tabIds("pembayaran-online", "tinjauan").panel} />}
        {tab === "rekonsiliasi" && isManager && <ReconciliationPanel />}
      </TabPanel>
    </div>
  );
}
