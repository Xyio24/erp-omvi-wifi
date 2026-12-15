/** Riwayat pembayaran (menggantikan sheet "LOG Payment"): filter, total, kuitansi, pembatalan (admin). */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Ban, ChevronLeft, ChevronRight, Printer, Receipt, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import { Button, buttonClass, Card, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Select, Spinner } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { cashAccountsQuery, paymentQuery, paymentsQuery, staffQuery } from "../../lib/queries";
import type { PaymentFilters, PaymentListItem, PaymentMethod } from "../../lib/types";
import { cn, formatDate, formatDateTime, formatNumber } from "../../lib/utils";
import type { PaymentHistorySearch } from "./search";
import { CashierTabs, methodLabel, NoCashierAccess, sourceLabel, useCashierPermissions, VoidBadge, VoidPaymentDialog } from "./shared";

const PAGE_SIZE = 25;

export function PaymentHistoryPage() {
  const search = useSearch({ from: "/app/kasir/riwayat" });
  const navigate = useNavigate({ from: "/kasir/riwayat" });
  const perms = useCashierPermissions();
  const today = todayLocal();
  const accounts = useQuery({ ...cashAccountsQuery, enabled: perms.canUse });
  const staff = useQuery({ ...staffQuery, enabled: perms.canUse });
  const [q, setQ] = useState(search.q ?? "");
  const [voiding, setVoiding] = useState<string | null>(null);

  // Bawaan: hari ini (laporan kasir harian) bila tidak ada tanggal di URL
  const from = search.from ?? (search.to ? undefined : today);
  const to = search.to ?? (search.from ? undefined : today);
  const filters: PaymentFilters = {
    from,
    to,
    method: search.method,
    cashierStaffId: search.cashier,
    cashAccountId: search.account,
    status: search.status ?? "all",
    q: search.q,
    page: search.page ?? 1,
    pageSize: PAGE_SIZE,
  };
  const list = useQuery({ ...paymentsQuery(filters), enabled: perms.canUse });

  function update(patch: Partial<PaymentHistorySearch>) {
    void navigate({ search: (prev) => ({ ...prev, page: undefined, ...patch }), replace: true });
  }

  useEffect(() => {
    const t = setTimeout(() => {
      if ((search.q ?? "") !== q.trim()) update({ q: q.trim() || undefined });
    }, 300);
    return () => clearTimeout(t);
  }, [q]); // hanya bereaksi pada teks pencarian

  if (!perms.loaded) return <Page><LoadingBlock /></Page>;
  if (!perms.canUse) {
    return (
      <Page>
        <PageHeader title="Riwayat pembayaran" />
        <NoCashierAccess />
      </Page>
    );
  }

  const cashiers = (staff.data ?? []).filter((s) => s.roles.some((r) => r === "kasir" || r === "admin" || r === "owner" || r === "super_admin"));
  const data = list.data;
  const page = filters.page!;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <Page>
      <PageHeader title="Kasir" description="Riwayat pembayaran pelanggan dengan filter & total." actions={<HelpLink target="kasirRiwayat" />} />
      <CashierTabs active="riwayat" />

      <Card className="mb-4">
        <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cari nomor kuitansi, ID atau nama pelanggan…"
              className="pl-9"
              aria-label="Cari pembayaran"
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <span className="w-10 shrink-0">Dari</span>
            <Input type="date" value={from ?? ""} max={to} onChange={(e) => update({ from: e.target.value || undefined, to })} />
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <span className="w-10 shrink-0">s.d.</span>
            <Input type="date" value={to ?? ""} min={from} onChange={(e) => update({ to: e.target.value || undefined, from })} />
          </label>
          <Select aria-label="Metode" value={search.method ?? ""} onChange={(e) => update({ method: (e.target.value || undefined) as PaymentMethod | undefined })}>
            <option value="">Semua metode</option>
            <option value="cash">Tunai</option>
            <option value="transfer">Transfer</option>
            <option value="gateway">Payment gateway</option>
          </Select>
          <Select aria-label="Kasir" value={search.cashier ?? ""} onChange={(e) => update({ cashier: e.target.value || undefined })}>
            <option value="">Semua kasir</option>
            {cashiers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
          <Select aria-label="Akun kas" value={search.account ?? ""} onChange={(e) => update({ account: e.target.value || undefined })}>
            <option value="">Semua akun kas</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Status"
            value={search.status ?? ""}
            onChange={(e) => update({ status: e.target.value === "valid" || e.target.value === "void" ? e.target.value : undefined })}
          >
            <option value="">Sah & dibatalkan</option>
            <option value="valid">Hanya sah</option>
            <option value="void">Hanya dibatalkan</option>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-2.5 text-sm">
          <Button size="sm" variant="ghost" onClick={() => update({ from: today, to: today })}>
            Hari ini
          </Button>
          <Button size="sm" variant="ghost" onClick={() => update({ from: `${today.slice(0, 8)}01`, to: today })}>
            Bulan ini
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setQ("");
              void navigate({ search: {}, replace: true });
            }}
          >
            <X className="size-3.5" /> Reset filter
          </Button>
          {list.isFetching && <Spinner className="size-4" />}
        </div>
      </Card>

      {data && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Total sah" value={formatRupiah(data.totals.validAmount)} sub={`${formatNumber(data.totals.validCount)} pembayaran`} />
          {data.totals.byMethod.map((m) => (
            <Stat key={m.method} label={methodLabel(m.method)} value={formatRupiah(m.amount)} sub={`${formatNumber(m.count)} pembayaran`} />
          ))}
          {data.totals.voidCount > 0 && (
            <Stat label="Dibatalkan" value={formatRupiah(data.totals.voidAmount)} sub={`${formatNumber(data.totals.voidCount)} pembayaran`} tone="red" />
          )}
        </div>
      )}

      {list.isPending ? (
        <LoadingBlock />
      ) : list.isError ? (
        <ErrorBlock error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={<Receipt className="size-8" />} title="Tidak ada pembayaran">
          Ubah rentang tanggal atau filter.
        </EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Waktu</th>
                <th className="px-4 py-2.5">Kuitansi</th>
                <th className="px-4 py-2.5">Pelanggan</th>
                <th className="hidden px-4 py-2.5 lg:table-cell">Periode</th>
                <th className="px-4 py-2.5 text-right">Jumlah</th>
                <th className="hidden px-4 py-2.5 md:table-cell">Metode</th>
                <th className="hidden px-4 py-2.5 xl:table-cell">Kasir</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((p) => (
                <Row key={p.id} p={p} canVoid={perms.canVoid} onVoid={() => setVoiding(p.id)} />
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-2.5 text-sm text-slate-600">
              <span>
                Halaman {page} dari {pages} · {formatNumber(list.data.total)} pembayaran
              </span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => update({ page: page - 1 > 1 ? page - 1 : undefined })}>
                  <ChevronLeft className="size-4" /> Sebelumnya
                </Button>
                <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => update({ page: page + 1 })}>
                  Berikutnya <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {voiding && <VoidLoader id={voiding} onClose={() => setVoiding(null)} />}
    </Page>
  );
}

function Row({ p, canVoid, onVoid }: { p: PaymentListItem; canVoid: boolean; onVoid: () => void }) {
  const voided = Boolean(p.voidedAt);
  return (
    <tr className={cn(voided && "text-slate-400")}>
      <td className="whitespace-nowrap px-4 py-2.5 align-top">{formatDateTime(p.paidAt)}</td>
      <td className="whitespace-nowrap px-4 py-2.5 align-top">
        <span className={cn("font-mono text-xs", voided && "line-through")}>{p.code}</span>
        <span className="ml-2">
          <VoidBadge voidedAt={p.voidedAt} reason={p.voidReason} />
        </span>
        {p.source !== "cashier" && <span className="block text-xs text-slate-500">{sourceLabel(p.source)}</span>}
      </td>
      <td className="max-w-xs px-4 py-2.5 align-top">
        <Link to="/customers/$customerId" params={{ customerId: p.customerId }} search={{ tab: "tagihan" }} className="hover:underline">
          <span className="font-mono text-xs font-semibold text-brand-700">{p.customerCode}</span> {p.customerName}
        </Link>
        {p.packageName && <span className="block text-xs text-slate-500">{p.packageName}</span>}
      </td>
      <td className="hidden whitespace-nowrap px-4 py-2.5 align-top lg:table-cell">
        {p.periodStart ? `${formatDate(p.periodStart)} – ${formatDate(p.periodEnd)}` : "–"}
        <span className="block text-xs text-slate-500">{p.periods} bulan</span>
      </td>
      <td className={cn("whitespace-nowrap px-4 py-2.5 text-right align-top font-medium tabular-nums", voided && "line-through")}>
        {formatRupiah(p.amount)}
        {p.normalAmount !== null && <span className="block text-xs font-normal text-amber-700" title={p.amountOverrideReason ?? undefined}>nominal manual</span>}
      </td>
      <td className="hidden whitespace-nowrap px-4 py-2.5 align-top md:table-cell">
        {methodLabel(p.method)}
        <span className="block text-xs text-slate-500">{p.cashAccountName ?? "–"}</span>
      </td>
      <td className="hidden px-4 py-2.5 align-top xl:table-cell">{p.cashierName ?? "–"}</td>
      <td className="whitespace-nowrap px-4 py-2.5 text-right align-top">
        <div className="flex justify-end gap-1">
          <a href={`/kuitansi/${p.id}`} target="_blank" rel="noopener" className={buttonClass("ghost", "icon")} title="Kuitansi" aria-label={`Kuitansi ${p.code}`}>
            <Printer className="size-4" />
          </a>
          {canVoid && !voided && (
            <Button variant="ghost" size="icon" onClick={onVoid} title="Batalkan" aria-label={`Batalkan ${p.code}`}>
              <Ban className="size-4 text-red-600" />
            </Button>
          )}
        </div>
      </td>
    </tr>
  );
}

/** Muat detail (alasan tidak bisa dibatalkan) sebelum membuka dialog batal. */
function VoidLoader({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery(paymentQuery(id));
  const blocked = detail.isError ? errorMessage(detail.error) : (detail.data?.voidBlockedReason ?? null);
  useEffect(() => {
    if (!blocked) return;
    toast.error(`Tidak bisa dibatalkan: ${blocked}`);
    onClose();
  }, [blocked]); // sekali per alasan
  if (!detail.data || blocked) return null;
  return <VoidPaymentDialog payment={detail.data} onClose={onClose} />;
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "red" }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={cn("mt-0.5 text-lg font-semibold tabular-nums text-slate-900", tone === "red" && "text-red-700")}>{value}</p>
      {sub && <p className="text-xs text-slate-500">{sub}</p>}
    </Card>
  );
}
