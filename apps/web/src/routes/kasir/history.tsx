/**
 * Riwayat pembayaran (menggantikan sheet "LOG Payment"): filter, total, kuitansi, pembatalan (admin).
 * Tata letak "daftar" (rencana bagian 6): judul ringkas, bilah filter kaca, satu angka kunci (Total sah) dengan
 * rincian per metode sebagai baris <dl>, lalu tabel hasil selebar halaman. Pembayaran yang dibatalkan ditandai
 * tag "Dibatalkan" dan coretan pada kode dan nominal, tidak dengan warna abu-abu saja.
 */
import { formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Ban, Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  DataTable,
  Dialog,
  EmptyState,
  ErrorBlock,
  Field,
  FilterBar,
  Input,
  KeyFigure,
  LoadingState,
  PageHeader,
  Pagination,
  QuerySelect,
  Select,
  Stat,
  StatRow,
  type Column,
} from "../../components/ui";
import { cn } from "../../lib/cn";
import { cashAccountsQuery, paymentQuery, paymentsQuery, staffQuery } from "../../lib/queries";
import type { CashAccountOption, PaymentFilters, PaymentListItem, PaymentMethod, StaffMember } from "../../lib/types";
import { formatDate, formatDateTime, formatNumber } from "../../lib/utils";
import type { PaymentHistorySearch } from "./search";
import { CashierForbidden, CashierTabs, methodLabel, sourceLabel, useCashierPermissions, VoidBadge, VoidPaymentDialog } from "./shared";

const PAGE_SIZE = 25;
const CASHIER_ROLES = new Set(["kasir", "admin", "owner", "super_admin"]);

/** Tautan kode pelanggan di sel tabel: 44px di layar sentuh, kepadatan desktop tetap. */
const CELL_LINK = "inline-flex items-baseline gap-1.5 text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11 pointer-coarse:items-center";

/** Setelah dibatalkan tombol "Batalkan" baris itu hilang: fokus ke tautan kuitansi di baris yang sama. */
const receiptLink = (paymentId: string) => () => document.querySelector<HTMLElement>(`a[href="/kuitansi/${paymentId}"]`);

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

  if (!perms.loaded) {
    return (
      <Page>
        {perms.error ? <ErrorBlock error={perms.error} onRetry={perms.retry} /> : <LoadingState />}
      </Page>
    );
  }
  if (!perms.canUse) {
    return (
      <Page>
        <PageHeader title="Riwayat pembayaran" />
        <CashierForbidden />
      </Page>
    );
  }

  const monthStart = `${today.slice(0, 8)}01`;
  const activeCount = [search.from, search.to, search.method, search.cashier, search.account, search.status, search.q].filter(Boolean).length;
  const clearFilters = () => {
    setQ("");
    void navigate({ search: {}, replace: true });
  };
  const staffQueryLike = { ...staff, data: staff.data?.filter((s) => s.roles.some((r) => CASHIER_ROLES.has(r))) };
  const data = list.data;
  const page = filters.page!;

  const columns: Column<PaymentListItem>[] = [
    { key: "waktu", header: "Waktu", mobile: "meta", className: "whitespace-nowrap", cell: (p) => formatDateTime(p.paidAt) },
    {
      key: "kuitansi",
      header: "Kuitansi",
      mobile: "title",
      className: "whitespace-nowrap",
      cell: (p) => (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span className={cn("font-mono text-xs tabular-nums", p.voidedAt && "line-through")}>{p.code}</span>
          <VoidBadge voidedAt={p.voidedAt} reason={p.voidReason} />
          {p.source !== "cashier" && <span className="block w-full text-xs text-ink-muted">{sourceLabel(p.source)}</span>}
        </span>
      ),
    },
    {
      key: "pelanggan",
      header: "Pelanggan",
      mobile: "title",
      className: "max-w-xs",
      cell: (p) => (
        <span className="block min-w-0">
          <Link to="/customers/$customerId" params={{ customerId: p.customerId }} search={{ tab: "tagihan" }} className={CELL_LINK}>
            <span className="font-mono text-xs font-semibold tabular-nums">{p.customerCode}</span> {p.customerName}
          </Link>
          {p.packageName && <span className="block text-xs text-ink-muted">{p.packageName}</span>}
        </span>
      ),
    },
    {
      key: "periode",
      header: "Periode",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (p) => (
        <span>
          {p.periodStart ? `${formatDate(p.periodStart)} sampai ${formatDate(p.periodEnd)}` : "–"}
          <span className="block text-xs text-ink-muted">{p.periods} periode</span>
        </span>
      ),
    },
    {
      key: "jumlah",
      header: "Jumlah",
      numeric: true,
      mobile: "title",
      className: "whitespace-nowrap font-medium",
      cell: (p) => (
        <span>
          <span className={cn(p.voidedAt && "line-through")}>{formatRupiah(p.amount)}</span>
          {p.normalAmount !== null && (
            <span className="block text-xs font-normal text-warning-ink" title={p.amountOverrideReason ?? undefined}>
              nominal manual
            </span>
          )}
        </span>
      ),
    },
    {
      key: "metode",
      header: "Metode",
      mobile: "meta",
      className: "whitespace-nowrap",
      cell: (p) => (
        <span>
          {methodLabel(p.method)}
          <span className="block text-xs text-ink-muted">{p.cashAccountName ?? "Tanpa akun kas"}</span>
        </span>
      ),
    },
    { key: "kasir", header: "Kasir", mobile: "meta", cell: (p) => p.cashierName ?? "–" },
    {
      key: "aksi",
      header: <span className="sr-only">Aksi</span>,
      // sr-only berposisi absolut: Th relatif supaya tidak melebarkan dokumen di dalam tabel yang menggulir
      headerClassName: "relative",
      mobile: "meta",
      className: "text-right",
      cell: (p) => (
        <span className="inline-flex justify-end gap-1">
          {/* Printer: membuka ulang kuitansi untuk dicetak */}
          <a href={`/kuitansi/${p.id}`} target="_blank" rel="noopener" className={buttonClass("ghost", "icon")} aria-label={`Kuitansi ${p.code}`} title="Kuitansi">
            <Printer className="size-4" aria-hidden />
          </a>
          {perms.canVoid && !p.voidedAt && (
            // Ban: membatalkan pembayaran (aksi merusak; dialog alasan wajib)
            <Button variant="ghost" size="icon" onClick={() => setVoiding(p.id)} aria-label={`Batalkan ${p.code}`} title="Batalkan">
              <Ban className="size-4 text-danger" aria-hidden />
            </Button>
          )}
        </span>
      ),
    },
  ];

  return (
    <Page>
      <PageHeader title="Riwayat pembayaran" description="Semua pembayaran pelanggan dengan filter dan total." actions={<HelpLink target="kasirRiwayat" />} />
      <CashierTabs active="riwayat" />

      <FilterBar
        search={{ label: "Cari pembayaran", value: q, onChange: setQ, placeholder: "Nomor kuitansi, ID, atau nama pelanggan" }}
        chips={[
          { key: "hari", label: "Hari ini", pressed: from === today && to === today, onToggle: () => update({ from: today, to: today }) },
          { key: "bulan", label: "Bulan ini", pressed: from === monthStart && to === today, onToggle: () => update({ from: monthStart, to: today }) },
        ]}
        activeCount={activeCount}
        resultCount={data ? `${formatNumber(data.total)} pembayaran` : undefined}
        onClear={clearFilters}
        filters={
          <>
            <Field label="Dari" className="w-40">
              {(id) => <Input id={id} controlSize="sm" type="date" value={from ?? ""} max={to} onChange={(e) => update({ from: e.target.value || undefined, to })} />}
            </Field>
            <Field label="Sampai" className="w-40">
              {(id) => <Input id={id} controlSize="sm" type="date" value={to ?? ""} min={from} onChange={(e) => update({ to: e.target.value || undefined, from })} />}
            </Field>
            <Field label="Metode" className="w-44">
              {(id) => (
                <Select id={id} controlSize="sm" value={search.method ?? ""} onChange={(e) => update({ method: (e.target.value || undefined) as PaymentMethod | undefined })}>
                  <option value="">Semua metode</option>
                  <option value="cash">Tunai</option>
                  <option value="transfer">Transfer</option>
                  <option value="gateway">Payment gateway</option>
                </Select>
              )}
            </Field>
            <Field label="Kasir" className="w-44">
              {(id) => (
                <QuerySelect<StaffMember>
                  id={id}
                  controlSize="sm"
                  query={staffQueryLike}
                  value={search.cashier ?? ""}
                  onChange={(e) => update({ cashier: e.target.value || undefined })}
                  placeholder="Semua kasir"
                  emptyLabel="Belum ada kasir"
                  optionValue={(s) => s.id}
                  optionLabel={(s) => s.name}
                />
              )}
            </Field>
            <Field label="Akun kas" className="w-44">
              {(id) => (
                <QuerySelect<CashAccountOption>
                  id={id}
                  controlSize="sm"
                  query={accounts}
                  value={search.account ?? ""}
                  onChange={(e) => update({ account: e.target.value || undefined })}
                  placeholder="Semua akun kas"
                  emptyLabel="Belum ada akun kas"
                  optionValue={(a) => a.id}
                  optionLabel={(a) => a.name}
                />
              )}
            </Field>
            <Field label="Status" className="w-48">
              {(id) => (
                <Select
                  id={id}
                  controlSize="sm"
                  value={search.status ?? ""}
                  onChange={(e) => update({ status: e.target.value === "valid" || e.target.value === "void" ? e.target.value : undefined })}
                >
                  <option value="">Sah dan dibatalkan</option>
                  <option value="valid">Hanya sah</option>
                  <option value="void">Hanya dibatalkan</option>
                </Select>
              )}
            </Field>
          </>
        }
      />

      {data && (
        <section aria-label="Total pembayaran" className="mb-6 flex flex-wrap items-end gap-x-12 gap-y-4">
          <KeyFigure label="Total sah" value={formatRupiah(data.totals.validAmount)} sub={`${formatNumber(data.totals.validCount)} pembayaran`} />
          {(data.totals.byMethod.length > 0 || data.totals.voidCount > 0) && (
            <StatRow>
              {data.totals.byMethod.map((m) => (
                <Stat key={m.method} label={methodLabel(m.method)} value={formatRupiah(m.amount)} hint={`${formatNumber(m.count)} pembayaran`} />
              ))}
              {data.totals.voidCount > 0 && (
                <Stat label="Dibatalkan (tidak dihitung)" value={formatRupiah(data.totals.voidAmount)} hint={`${formatNumber(data.totals.voidCount)} pembayaran`} />
              )}
            </StatRow>
          )}
        </section>
      )}

      <DataTable
        label="Daftar pembayaran"
        columns={columns}
        rows={list.data?.items}
        rowKey={(p) => p.id}
        loading={list.isPending}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        empty={
          <EmptyState title="Tidak ada pembayaran" onClearFilter={activeCount > 0 ? clearFilters : undefined}>
            Ubah rentang tanggal atau filter.
          </EmptyState>
        }
        pagination={
          data && data.total > PAGE_SIZE ? (
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPageChange={(n) => update({ page: n > 1 ? n : undefined })} />
          ) : undefined
        }
      />

      {voiding && <VoidLoader id={voiding} onClose={() => setVoiding(null)} returnFocus={receiptLink(voiding)} />}
    </Page>
  );
}

/**
 * Muat detail (alasan tidak bisa dibatalkan) sebelum membuka dialog batal. Selama memuat dan bila gagal, dialog
 * yang sama tampil dengan keadaan memuat atau galat + "Coba lagi" (dulu tidak tampil apa-apa).
 */
function VoidLoader({ id, onClose, returnFocus }: { id: string; onClose: () => void; returnFocus: () => HTMLElement | null }) {
  const detail = useQuery(paymentQuery(id));
  const blocked = detail.data?.voidBlockedReason ?? null;
  useEffect(() => {
    if (!blocked) return;
    toast.error(`Tidak bisa dibatalkan: ${blocked}`);
    onClose();
  }, [blocked]); // sekali per alasan
  if (detail.data && !blocked) return <VoidPaymentDialog payment={detail.data} onClose={onClose} returnFocus={returnFocus} />;
  if (blocked) return null;
  return (
    <Dialog open onClose={onClose} title="Batalkan pembayaran" dismissOnBackdrop returnFocus={returnFocus}>
      {detail.isError ? (
        <ErrorBlock error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <LoadingState label="Memuat detail pembayaran…" className="py-6" />
      )}
    </Dialog>
  );
}
