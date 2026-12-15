/** Tab "Pembayaran Online" di Keuangan: daftar tagihan QRIS/VA, antrean tinjauan, dan rekonsiliasi harian. */
import { CHARGE_STATUSES, CHARGE_STATUS_LABELS, formatRupiah, GATEWAY_CHANNELS, GATEWAY_CHANNEL_LABELS, GATEWAY_PROVIDER_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Eye, Plus, QrCode as QrIcon } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, EmptyState, ErrorBlock, Field, Input, LoadingBlock, Select, Tabs, type TabItem } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { CustomerPicker, DataTable, Pager, StatCard, Td, Th, useFinanceRole } from "../finance/shared";
import { CheckoutDialog } from "./checkout-dialog";
import { channelText, ChargePayload, ChargeStatusBadge } from "./charge-view";
import { chargesQuery, GATEWAY_KEYS, gatewayConfigQuery, gatewaySummaryQuery, type ChargeFilters } from "./queries";
import { ReconciliationPanel } from "./reconciliation";
import { ReviewPanel } from "./review";
import type { OnlineCharge } from "./types";
import { cashierCustomerQuery } from "../../lib/queries";

type SubTab = "daftar" | "tinjauan" | "rekonsiliasi";

function DetailDialog({ charge, onClose }: { charge: OnlineCharge; onClose: () => void }) {
  const { isManager } = useFinanceRole();
  const simulate = useApiMutation({
    fn: () => api(`/payment-gateway/charges/${charge.id}/simulate`, { method: "POST", body: {} }),
    invalidate: GATEWAY_KEYS,
    success: "Pembayaran simulasi diproses",
    onSuccess: onClose,
  });
  return (
    <Dialog open onClose={onClose} title={`Tagihan online · ${charge.customerCode}`} description={charge.customerName} footer={<Button onClick={onClose}>Tutup</Button>}>
      <div className="space-y-4">
        <ChargePayload charge={charge} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">Provider</dt>
          <dd>
            {GATEWAY_PROVIDER_LABELS[charge.provider]} · {charge.environment === "production" ? "Produksi" : "Sandbox"}
          </dd>
          <dt className="text-slate-500">Dibuat</dt>
          <dd>
            {formatDateTime(charge.createdAt)} ({charge.requestSource === "staff" ? "staf" : charge.requestSource === "portal" ? "portal pelanggan" : "sistem"})
          </dd>
          {charge.paidAt && (
            <>
              <dt className="text-slate-500">Dibayar</dt>
              <dd>{formatDateTime(charge.paidAt)}</dd>
            </>
          )}
          {charge.paymentCode && (
            <>
              <dt className="text-slate-500">Pembayaran</dt>
              <dd>
                <a href={`/kuitansi/${charge.paymentId}`} target="_blank" rel="noreferrer" className="font-mono text-brand-700 hover:underline">
                  {charge.paymentCode}
                </a>
              </dd>
            </>
          )}
          {charge.failureReason && (
            <>
              <dt className="text-slate-500">Catatan</dt>
              <dd>{charge.failureReason}</dd>
            </>
          )}
          {charge.resolutionNote && (
            <>
              <dt className="text-slate-500">Penyelesaian</dt>
              <dd>{charge.resolutionNote}</dd>
            </>
          )}
        </dl>
        <Link to="/customers/$customerId" params={{ customerId: charge.customerId }} className="inline-block text-sm text-brand-700 hover:underline">
          Buka profil pelanggan
        </Link>
        {isManager && charge.provider === "simulator" && charge.status === "pending" && (
          <div className="rounded-md border border-dashed border-slate-300 p-3">
            <p className="text-xs text-slate-600">Provider simulator: bayar tagihan ini tanpa uang sungguhan (lewat jalur webhook yang sama).</p>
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
        <Field label="Pelanggan">{(id) => <CustomerPicker id={id} value={customerId} label={label} onChange={(cid, l) => { setCustomerId(cid); setLabel(l); setSubscriptionId(""); }} />}</Field>
        {customerId && customer.isPending && <LoadingBlock />}
        {customerId && customer.isSuccess && subs.length === 0 && <p className="text-sm text-slate-600">Pelanggan ini tidak punya layanan yang bisa dibayar.</p>}
        {sub && (
          <Field label="Layanan">
            {(id) => (
              <Select id={id} value={sub.id} onChange={(e) => setSubscriptionId(e.target.value)}>
                {subs.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.pppoeUsername} · {s.package?.name ?? "–"}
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
        <QrIcon className="size-4" /> Lanjut pilih cara bayar
      </Button>
      {open && <CheckoutDialog subscriptionId={subscriptionId} unitPrice={unitPrice} packageLabel={packageLabel} onClose={onClose} />}
    </>
  );
}

function ChargesPanel() {
  const [filters, setFilters] = useState<ChargeFilters>({ page: 1, pageSize: 25 });
  const [q, setQ] = useState("");
  const list = useQuery(chargesQuery(filters));
  const [detail, setDetail] = useState<OnlineCharge | null>(null);
  const [creating, setCreating] = useState(false);
  const set = (patch: Partial<ChargeFilters>) => setFilters((f) => ({ ...f, ...patch, page: patch.page ?? 1 }));
  const totals = Object.fromEntries((list.data?.byStatus ?? []).map((s) => [s.status, s]));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="Menunggu bayar" value={totals.pending?.count ?? 0} hint={formatRupiah(totals.pending?.amount ?? 0)} />
        <StatCard label="Lunas" value={totals.paid?.count ?? 0} hint={formatRupiah(totals.paid?.amount ?? 0)} tone="in" />
        <StatCard label="Perlu ditinjau" value={totals.review?.count ?? 0} hint={formatRupiah(totals.review?.amount ?? 0)} />
        <StatCard label="Kedaluwarsa / gagal" value={(totals.expired?.count ?? 0) + (totals.failed?.count ?? 0)} />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Status" className="w-40">
          {(id) => (
            <Select id={id} value={filters.status ?? ""} onChange={(e) => set({ status: e.target.value || undefined })}>
              <option value="">Semua</option>
              {CHARGE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {CHARGE_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Cara bayar" className="w-40">
          {(id) => (
            <Select id={id} value={filters.channel ?? ""} onChange={(e) => set({ channel: e.target.value || undefined })}>
              <option value="">Semua</option>
              {GATEWAY_CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {GATEWAY_CHANNEL_LABELS[c]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Dari" className="w-40">{(id) => <Input id={id} type="date" value={filters.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />}</Field>
        <Field label="Sampai" className="w-40">{(id) => <Input id={id} type="date" value={filters.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />}</Field>
        <Field label="Cari" className="min-w-48 flex-1">
          {(id) => (
            <Input
              id={id}
              placeholder="Kode/nama pelanggan, referensi, nomor VA"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") set({ q: q.trim() || undefined });
              }}
              onBlur={() => set({ q: q.trim() || undefined })}
            />
          )}
        </Field>
        <Button onClick={() => setCreating(true)}>
          <Plus className="size-4" /> Buat QR / VA
        </Button>
      </div>
      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<QrIcon className="size-8" />} title="Belum ada tagihan online">
          Buat QR/VA dari halaman Kasir atau tombol di atas. Pembayaran yang masuk otomatis tercatat di buku kas.
        </EmptyState>
      ) : (
        <>
          <DataTable
            head={
              <tr>
                <Th>Dibuat</Th>
                <Th>Pelanggan</Th>
                <Th>Cara bayar</Th>
                <Th right>Nominal</Th>
                <Th>Status</Th>
                <Th>Pembayaran</Th>
                <Th />
              </tr>
            }
          >
            {list.data.items.map((c) => (
              <tr key={c.id}>
                <Td className="whitespace-nowrap">{formatDateTime(c.createdAt)}</Td>
                <Td>
                  <Link to="/customers/$customerId" params={{ customerId: c.customerId }} className="text-brand-700 hover:underline">
                    <span className="font-mono">{c.customerCode}</span> · {c.customerName}
                  </Link>
                </Td>
                <Td>
                  {channelText(c)} {c.provider === "simulator" && <Badge tone="slate">simulator</Badge>}
                </Td>
                <Td right>{formatRupiah(c.amount)}</Td>
                <Td>
                  <ChargeStatusBadge charge={c} />
                </Td>
                <Td>
                  {c.paymentCode && c.paymentId ? (
                    <a href={`/kuitansi/${c.paymentId}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-brand-700 hover:underline">
                      {c.paymentCode}
                    </a>
                  ) : (
                    "–"
                  )}
                </Td>
                <Td right>
                  <Button size="sm" variant="ghost" onClick={() => setDetail(c)} aria-label="Detail">
                    <Eye className="size-4" />
                  </Button>
                </Td>
              </tr>
            ))}
          </DataTable>
          <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(page) => set({ page })} />
        </>
      )}
      {detail && <DetailDialog charge={detail} onClose={() => setDetail(null)} />}
      {creating && <NewCheckout onClose={() => setCreating(false)} />}
    </div>
  );
}

export function OnlinePaymentsTab() {
  const { isManager } = useFinanceRole();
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
  return (
    <div className="space-y-4">
      {provider === "none" && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Pembayaran online belum aktif. Owner memilih provider dan menyimpan kunci API di Pengaturan › Payment gateway (panduan: docs/payment-gateway.md).
        </p>
      )}
      <Tabs items={items} value={tab} onChange={setTab} />
      {tab === "daftar" && <ChargesPanel />}
      {tab === "tinjauan" && <ReviewPanel canAct={isManager} />}
      {tab === "rekonsiliasi" && isManager && <ReconciliationPanel />}
    </div>
  );
}
