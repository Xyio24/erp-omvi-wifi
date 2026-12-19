/**
 * Rekap setoran kasir harian: total per kasir, per metode & akun kas; uang tunai yang harus disetor.
 * Titik fokus: "Tunai yang harus disetor" (angka yang dicocokkan dengan laci di akhir shift). Rincian per kasir
 * sebagai tabel dengan total di <tfoot>; ramah cetak (navigasi dan kontrol tanggal disembunyikan saat cetak).
 */
import { addDays, formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Printer } from "lucide-react";
import { useRef } from "react";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  DataTable,
  EmptyState,
  ErrorBlock,
  Field,
  focusWhenLost,
  Input,
  KeyFigure,
  LoadingState,
  PageHeader,
  Spinner,
  Stat,
  StatRow,
  type Column,
} from "../../components/ui";
import { paymentRecapQuery } from "../../lib/queries";
import type { PaymentRecap, PaymentRecapLine } from "../../lib/types";
import { formatDate, formatNumber } from "../../lib/utils";
import { CashierForbidden, CashierTabs, methodLabel, SummaryRow, useCashierPermissions } from "./shared";

type Cashier = PaymentRecap["cashiers"][number];
type MethodTotal = PaymentRecap["totals"]["byMethod"][number];
type AccountTotal = PaymentRecap["totals"]["byAccount"][number];

const LINE_COLUMNS: Column<PaymentRecapLine>[] = [
  { key: "metode", header: "Metode", mobile: "title", cell: (l) => methodLabel(l.method) },
  { key: "akun", header: "Akun kas", mobile: "meta", cell: (l) => l.cashAccountName ?? "Tanpa akun kas" },
  { key: "jumlah", header: "Jumlah", numeric: true, mobile: "meta", cell: (l) => `${formatNumber(l.count)} pembayaran` },
  { key: "nominal", header: "Nominal", numeric: true, mobile: "title", cell: (l) => formatRupiah(l.amount) },
];

const METHOD_COLUMNS: Column<MethodTotal>[] = [
  { key: "metode", header: "Metode", mobile: "title", cell: (m) => methodLabel(m.method) },
  { key: "jumlah", header: "Jumlah", numeric: true, mobile: "meta", cell: (m) => `${formatNumber(m.count)} pembayaran` },
  { key: "nominal", header: "Nominal", numeric: true, mobile: "title", cell: (m) => formatRupiah(m.amount) },
];

const ACCOUNT_COLUMNS: Column<AccountTotal>[] = [
  { key: "akun", header: "Akun kas", mobile: "title", cell: (a) => a.cashAccountName ?? "Tanpa akun kas" },
  { key: "jumlah", header: "Jumlah", numeric: true, mobile: "meta", cell: (a) => `${formatNumber(a.count)} pembayaran` },
  { key: "nominal", header: "Nominal", numeric: true, mobile: "title", cell: (a) => formatRupiah(a.amount) },
];

export function PaymentRecapPage() {
  const search = useSearch({ from: "/app/kasir/setoran" });
  const navigate = useNavigate({ from: "/kasir/setoran" });
  const perms = useCashierPermissions();
  const today = todayLocal();
  const date = search.date ?? today;
  const recap = useQuery({ ...paymentRecapQuery(date), enabled: perms.canUse });
  const dateRef = useRef<HTMLInputElement>(null);

  const setDate = (d: string) => void navigate({ search: d === today ? {} : { date: d }, replace: true });
  // Sampai di hari ini, "Kembali ke hari ini" hilang dan "Hari berikutnya" nonaktif: fokus ke kolom tanggal
  const setDateKeepFocus = (d: string) => {
    setDate(d);
    if (d === today) focusWhenLost(() => dateRef.current);
  };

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
        <PageHeader title="Setoran kasir" />
        <CashierForbidden />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Setoran kasir"
        description="Rekap pembayaran sah per hari. Pembayaran yang dibatalkan tidak ikut disetor."
        actions={
          <>
            <HelpLink target="kasirSetoran" className="print:hidden" />
            <Button variant="outline" onClick={() => window.print()} className="print:hidden">
              {/* Printer pada aksi cetak (rencana 7.4) */}
              <Printer className="size-4" aria-hidden /> Cetak rekap
            </Button>
          </>
        }
      />
      <div className="print:hidden">
        <CashierTabs active="setoran" />
      </div>

      <div className="mb-6 flex flex-wrap items-end gap-3 print:hidden">
        <Field label="Tanggal rekap">
          {(id) => (
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" onClick={() => setDate(addDays(date, -1))} aria-label="Hari sebelumnya">
                <ChevronLeft className="size-4" aria-hidden />
              </Button>
              <Input ref={dateRef} id={id} type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-auto" />
              <Button variant="outline" size="icon" disabled={date >= today} onClick={() => setDateKeepFocus(addDays(date, 1))} aria-label="Hari berikutnya">
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>
          )}
        </Field>
        {date !== today && (
          <Button variant="ghost" onClick={() => setDateKeepFocus(today)}>
            Kembali ke hari ini
          </Button>
        )}
        {recap.isFetching && !recap.isPending && <Spinner className="mb-3 size-4" label="Memperbarui rekap" />}
      </div>
      <h2 className="mb-3 hidden text-lg font-semibold print:block">Setoran kasir {formatDate(date)}</h2>

      {recap.isPending ? (
        <LoadingState label="Memuat rekap setoran…" rows={3} />
      ) : recap.isError ? (
        <ErrorBlock error={recap.error} onRetry={() => void recap.refetch()} />
      ) : (
        <RecapBody data={recap.data} date={date} />
      )}
    </Page>
  );
}

function RecapBody({ data, date }: { data: PaymentRecap; date: string }) {
  return (
    <div className="space-y-8">
      <section aria-label="Ringkasan setoran" className="flex flex-wrap items-end gap-x-12 gap-y-4">
        <KeyFigure label="Tunai yang harus disetor" value={formatRupiah(data.totals.cashAmount)} sub={`Semua kasir, ${formatDate(date)}`} />
        <StatRow>
          <Stat label="Total diterima" value={formatRupiah(data.totals.amount)} hint={`${formatNumber(data.totals.count)} pembayaran`} />
          <Stat label="Dibatalkan (tidak disetor)" value={formatRupiah(data.voided.amount)} hint={`${formatNumber(data.voided.count)} pembayaran`} />
        </StatRow>
      </section>

      {data.cashiers.length === 0 ? (
        <EmptyState title={`Belum ada pembayaran pada ${formatDate(date)}`}>Pembayaran sah yang dicatat di Kasir pada tanggal ini muncul di sini.</EmptyState>
      ) : (
        <>
          {data.cashiers.map((k) => (
            <CashierSection key={k.cashierStaffId ?? k.cashierName} cashier={k} date={date} />
          ))}

          <section aria-labelledby="recap-per-metode" className="break-inside-avoid space-y-3">
            <h2 id="recap-per-metode" className="text-base font-semibold text-ink">
              Per metode dan akun kas
            </h2>
            <div className="grid gap-6 lg:grid-cols-2">
              <DataTable label="Total per metode" columns={METHOD_COLUMNS} rows={data.totals.byMethod} rowKey={(m) => m.method} />
              <DataTable label="Total per akun kas" columns={ACCOUNT_COLUMNS} rows={data.totals.byAccount} rowKey={(a) => a.cashAccountId ?? "-"} />
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function CashierSection({ cashier: k, date }: { cashier: Cashier; date: string }) {
  const headingId = `recap-kasir-${k.cashierStaffId ?? "tanpa"}`;
  return (
    <section aria-labelledby={headingId} className="break-inside-avoid space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id={headingId} className="text-base font-semibold text-ink">
          {k.cashierName}
        </h2>
        <Link
          to="/kasir/riwayat"
          search={{ from: date, to: date, ...(k.cashierStaffId ? { cashier: k.cashierStaffId } : {}) }}
          className="inline-flex items-center text-sm font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11 print:hidden"
        >
          Rincian pembayaran {k.cashierName}
        </Link>
      </div>
      <DataTable
        label={`Setoran ${k.cashierName}`}
        columns={LINE_COLUMNS}
        rows={k.lines}
        rowKey={(l) => `${l.method}:${l.cashAccountId ?? "-"}`}
      />
      {/* Total di luar tabel: tampilan daftar di HP tidak punya <tfoot>, jadi total tidak boleh hilang di sana */}
      <dl className="ml-auto max-w-sm divide-y divide-outline">
        <SummaryRow label="Total">{formatRupiah(k.amount)}</SummaryRow>
        <SummaryRow label="Tunai yang disetor" strong>
          {formatRupiah(k.cashAmount)}
        </SummaryRow>
      </dl>
    </section>
  );
}
