/** Rekap setoran kasir harian: total per kasir, per metode & akun kas; uang tunai yang harus disetor. */
import { addDays, formatRupiah, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Printer, Wallet } from "lucide-react";
import { HelpLink } from "../../components/help-link";
import { Page } from "../../components/layout/app-shell";
import { Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Spinner } from "../../components/ui";
import { paymentRecapQuery } from "../../lib/queries";
import { formatDate, formatNumber } from "../../lib/utils";
import { CashierTabs, methodLabel, NoCashierAccess, SummaryRow, useCashierPermissions } from "./shared";

export function PaymentRecapPage() {
  const search = useSearch({ from: "/app/kasir/setoran" });
  const navigate = useNavigate({ from: "/kasir/setoran" });
  const perms = useCashierPermissions();
  const today = todayLocal();
  const date = search.date ?? today;
  const recap = useQuery({ ...paymentRecapQuery(date), enabled: perms.canUse });

  const setDate = (d: string) => void navigate({ search: d === today ? {} : { date: d }, replace: true });

  if (!perms.loaded) return <Page><LoadingBlock /></Page>;
  if (!perms.canUse) {
    return (
      <Page>
        <PageHeader title="Setoran kasir" />
        <NoCashierAccess />
      </Page>
    );
  }

  return (
    <Page className="max-w-5xl">
      <PageHeader
        title="Kasir"
        description="Rekap setoran kasir per hari (pembayaran sah). Pembayaran yang dibatalkan tidak ikut disetor."
        actions={
          <>
            <HelpLink target="kasirSetoran" className="print:hidden" />
            <Button variant="outline" onClick={() => window.print()} className="print:hidden">
              <Printer className="size-4" /> Cetak rekap
            </Button>
          </>
        }
      />
      <div className="print:hidden">
        <CashierTabs active="setoran" />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Button variant="outline" size="icon" onClick={() => setDate(addDays(date, -1))} aria-label="Hari sebelumnya">
          <ChevronLeft className="size-4" />
        </Button>
        <Input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-auto" aria-label="Tanggal rekap" />
        <Button variant="outline" size="icon" disabled={date >= today} onClick={() => setDate(addDays(date, 1))} aria-label="Hari berikutnya">
          <ChevronRight className="size-4" />
        </Button>
        {date !== today && (
          <Button variant="ghost" size="sm" onClick={() => setDate(today)}>
            Hari ini
          </Button>
        )}
        {recap.isFetching && <Spinner className="size-4" />}
      </div>
      <h2 className="mb-3 hidden text-lg font-semibold print:block">Setoran kasir {formatDate(date)}</h2>

      {recap.isPending ? (
        <LoadingBlock />
      ) : recap.isError ? (
        <ErrorBlock error={recap.error} onRetry={() => void recap.refetch()} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Total diterima" value={formatRupiah(recap.data.totals.amount)} sub={`${formatNumber(recap.data.totals.count)} pembayaran`} />
            <Stat label="Tunai (harus disetor)" value={formatRupiah(recap.data.totals.cashAmount)} />
            <Stat
              label="Dibatalkan"
              value={formatRupiah(recap.data.voided.amount)}
              sub={`${formatNumber(recap.data.voided.count)} pembayaran`}
            />
          </div>

          {recap.data.cashiers.length === 0 ? (
            <EmptyState icon={<Wallet className="size-8" />} title={`Belum ada pembayaran ${formatDate(date)}`} />
          ) : (
            <>
              {recap.data.cashiers.map((k) => (
                <Card key={k.cashierStaffId ?? k.cashierName} className="break-inside-avoid">
                  <CardHeader>
                    <CardTitle>{k.cashierName}</CardTitle>
                    <Link
                      to="/kasir/riwayat"
                      search={{ from: date, to: date, ...(k.cashierStaffId ? { cashier: k.cashierStaffId } : {}) }}
                      className="text-xs text-brand-700 hover:underline print:hidden"
                    >
                      Rincian
                    </Link>
                  </CardHeader>
                  <CardContent>
                    <table className="w-full text-sm">
                      <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="py-1.5">Metode</th>
                          <th className="py-1.5">Akun kas</th>
                          <th className="py-1.5 text-right">Jumlah</th>
                          <th className="py-1.5 text-right">Nominal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {k.lines.map((l) => (
                          <tr key={`${l.method}:${l.cashAccountId ?? "-"}`}>
                            <td className="py-1.5">{methodLabel(l.method)}</td>
                            <td className="py-1.5">{l.cashAccountName ?? "–"}</td>
                            <td className="py-1.5 text-right tabular-nums">{formatNumber(l.count)}</td>
                            <td className="py-1.5 text-right tabular-nums">{formatRupiah(l.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <dl className="mt-2 border-t border-slate-200 pt-2">
                      <SummaryRow label="Total">{formatRupiah(k.amount)}</SummaryRow>
                      <SummaryRow label="Tunai yang disetor" strong>
                        {formatRupiah(k.cashAmount)}
                      </SummaryRow>
                    </dl>
                  </CardContent>
                </Card>
              ))}

              <Card className="break-inside-avoid">
                <CardHeader>
                  <CardTitle>Per metode & akun kas</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-6 sm:grid-cols-2">
                  <dl>
                    {recap.data.totals.byMethod.map((m) => (
                      <SummaryRow key={m.method} label={`${methodLabel(m.method)} (${formatNumber(m.count)})`}>
                        {formatRupiah(m.amount)}
                      </SummaryRow>
                    ))}
                  </dl>
                  <dl>
                    {recap.data.totals.byAccount.map((a) => (
                      <SummaryRow key={a.cashAccountId ?? "-"} label={`${a.cashAccountName ?? "Tanpa akun"} (${formatNumber(a.count)})`}>
                        {formatRupiah(a.amount)}
                      </SummaryRow>
                    ))}
                  </dl>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}
    </Page>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{value}</p>
      {sub && <p className="text-xs text-slate-500">{sub}</p>}
    </Card>
  );
}
