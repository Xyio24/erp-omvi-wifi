/** Tab Laporan: arus kas, laba rugi, rekening koran, setoran kasir (+ unduh CSV untuk Excel). */
import { CASH_ACCOUNT_TYPE_LABELS, formatDateId, monthRange, todayLocal, toCsv } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, Input, LoadingBlock, Tabs } from "../../components/ui";
import { api } from "../../lib/api";
import { AccountSelect, DataTable, Money, qs, StatCard, Td, Th, useFinanceRole } from "./shared";
import type { CashFlowReport, CashierDepositReport, ProfitLossReport, StatementReport } from "./types";

type ReportKey = "cashflow" | "pnl" | "statement" | "deposits";

function downloadCsv(filename: string, rows: (string | number | null)[][]) {
  // BOM supaya Excel membaca UTF-8
  const blob = new Blob(["﻿", toCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function ReportShell({ title, actions, children }: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {actions}
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

function CashFlow({ period }: { period: { from: string; to: string } }) {
  const [accountId, setAccountId] = useState("");
  const q = useQuery({ queryKey: ["finance", "report", "cash-flow", period, accountId], queryFn: () => api<CashFlowReport>(`/finance/reports/cash-flow${qs({ ...period, accountId })}`) });
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  return (
    <ReportShell
      title="Arus kas"
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadCsv(`arus-kas-${r.period.from}_${r.period.to}.csv`, [
              ["Kategori", "Masuk", "Keluar", "Bersih"],
              ...r.byCategory.map((c) => [c.categoryName, c.in, c.out, c.net]),
              [],
              ["Akun", "Saldo awal", "Masuk", "Keluar", "Saldo akhir"],
              ...r.byAccount.map((a) => [a.name, a.opening, a.in, a.out, a.closing]),
            ])
          }
        >
          <Download className="size-4" /> CSV
        </Button>
      }
    >
      <div className="w-56">
        <AccountSelect value={accountId} onChange={setAccountId} allLabel="Semua akun" includeInactive />
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="Saldo awal" value={<Money amount={r.totals.opening} />} />
        <StatCard label="Masuk" tone="in" value={<Money amount={r.totals.in} />} />
        <StatCard label="Keluar" tone="out" value={<Money amount={r.totals.out} />} />
        <StatCard label="Saldo akhir" value={<Money amount={r.totals.closing} tone="auto" />} />
      </div>
      <p className="text-xs text-slate-500">Transfer antar akun muncul di kedua sisi (masuk dan keluar) sehingga saling meniadakan pada total semua akun.</p>
      <DataTable
        head={
          <tr>
            <Th>Kategori</Th>
            <Th right>Masuk</Th>
            <Th right>Keluar</Th>
            <Th right>Bersih</Th>
          </tr>
        }
      >
        {r.byCategory.map((c) => (
          <tr key={c.categoryId ?? "none"}>
            <Td>{c.categoryName}</Td>
            <Td right>{c.in ? <Money amount={c.in} tone="in" /> : "–"}</Td>
            <Td right>{c.out ? <Money amount={c.out} tone="out" /> : "–"}</Td>
            <Td right>
              <Money amount={c.net} tone="auto" />
            </Td>
          </tr>
        ))}
      </DataTable>
      <DataTable
        head={
          <tr>
            <Th>Akun</Th>
            <Th right>Saldo awal</Th>
            <Th right>Masuk</Th>
            <Th right>Keluar</Th>
            <Th right>Saldo akhir</Th>
          </tr>
        }
      >
        {r.byAccount.map((a) => (
          <tr key={a.accountId}>
            <Td>
              {a.name} <span className="text-xs text-slate-500">{CASH_ACCOUNT_TYPE_LABELS[a.type]}</span>
            </Td>
            <Td right>
              <Money amount={a.opening} />
            </Td>
            <Td right>
              <Money amount={a.in} tone="in" />
            </Td>
            <Td right>
              <Money amount={a.out} tone="out" />
            </Td>
            <Td right className="font-medium">
              <Money amount={a.closing} tone="auto" />
            </Td>
          </tr>
        ))}
      </DataTable>
    </ReportShell>
  );
}

function ProfitLoss({ period }: { period: { from: string; to: string } }) {
  const q = useQuery({ queryKey: ["finance", "report", "pnl", period], queryFn: () => api<ProfitLossReport>(`/finance/reports/profit-loss${qs(period)}`) });
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const section = (title: string, lines: ProfitLossReport["income"], total: number, tone: "in" | "out") => (
    <div>
      <p className="mb-1.5 text-sm font-semibold text-slate-800">{title}</p>
      <DataTable
        head={
          <tr>
            <Th>Kategori</Th>
            <Th right>Nominal</Th>
          </tr>
        }
      >
        {lines.length === 0 && (
          <tr>
            <Td colSpan={2} className="text-slate-500">
              Tidak ada.
            </Td>
          </tr>
        )}
        {lines.map((l) => (
          <tr key={l.categoryId ?? l.name}>
            <Td>
              {l.name}
              {l.deduction ? <span className="ml-1 text-xs text-slate-500">(termasuk potongan kasbon Rp{new Intl.NumberFormat("id-ID").format(l.deduction)})</span> : null}
            </Td>
            <Td right>
              <Money amount={l.amount} />
            </Td>
          </tr>
        ))}
        <tr className="bg-slate-50 font-semibold">
          <Td>Total {title.toLowerCase()}</Td>
          <Td right>
            <Money amount={total} tone={tone} />
          </Td>
        </tr>
      </DataTable>
    </div>
  );
  return (
    <ReportShell
      title="Laba rugi sederhana (berbasis kas)"
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadCsv(`laba-rugi-${r.period.from}_${r.period.to}.csv`, [
              ["Pendapatan", "Nominal"],
              ...r.income.map((l) => [l.name, l.amount]),
              ["Total pendapatan", r.totalIncome],
              [],
              ["Beban", "Nominal"],
              ...r.expenses.map((l) => [l.name, l.amount]),
              ["Total beban", r.totalExpense],
              [],
              ["Laba bersih", r.netProfit],
            ])
          }
        >
          <Download className="size-4" /> CSV
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="Pendapatan" tone="in" value={<Money amount={r.totalIncome} />} hint={`Pembayaran pelanggan ${new Intl.NumberFormat("id-ID").format(r.customerPayments)}`} />
        <StatCard label="Beban" tone="out" value={<Money amount={r.totalExpense} />} />
        <StatCard label="Laba bersih" value={<Money amount={r.netProfit} tone="auto" />} />
      </div>
      {section("Pendapatan", r.income, r.totalIncome, "in")}
      {section("Beban", r.expenses, r.totalExpense, "out")}
      <p className="text-xs text-slate-500">Transfer antar akun, kasbon, dan kategori bertanda "tidak masuk laba rugi" tidak dihitung.</p>
    </ReportShell>
  );
}

function Statement({ period }: { period: { from: string; to: string } }) {
  const [accountId, setAccountId] = useState("");
  const q = useQuery({
    queryKey: ["finance", "report", "statement", period, accountId],
    queryFn: () => api<StatementReport>(`/finance/reports/statement${qs({ ...period, accountId })}`),
    enabled: Boolean(accountId),
  });
  const r = q.data;
  return (
    <ReportShell
      title="Rekening koran"
      actions={
        r && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadCsv(`rekening-koran-${r.account.name}-${r.period.from}_${r.period.to}.csv`, [
                ["Tanggal", "Keterangan", "Kategori", "Masuk", "Keluar", "Saldo"],
                ["", "Saldo awal", "", "", "", r.openingBalance],
                ...r.rows.map((x) => [x.txDate, x.description, x.categoryName ?? "", x.direction === "in" ? x.amount : "", x.direction === "out" ? x.amount : "", x.runningBalance]),
              ])
            }
          >
            <Download className="size-4" /> CSV
          </Button>
        )
      }
    >
      <div className="w-56">
        <AccountSelect value={accountId} onChange={setAccountId} includeInactive />
      </div>
      {!accountId ? (
        <EmptyState title="Pilih akun kas">Rekening koran menampilkan semua mutasi satu akun beserta saldo berjalan.</EmptyState>
      ) : q.isPending ? (
        <LoadingBlock />
      ) : q.isError ? (
        <ErrorBlock error={q.error} />
      ) : (
        r && (
          <>
            <div className="grid gap-3 sm:grid-cols-4">
              <StatCard label="Saldo awal" value={<Money amount={r.openingBalance} />} />
              <StatCard label="Masuk" tone="in" value={<Money amount={r.totalIn} />} />
              <StatCard label="Keluar" tone="out" value={<Money amount={r.totalOut} />} />
              <StatCard label="Saldo akhir" value={<Money amount={r.closingBalance} tone="auto" />} />
            </div>
            {r.truncated && <p className="text-sm text-amber-700">Mutasi terlalu banyak; hanya sebagian pertama yang ditampilkan. Persempit periode.</p>}
            <DataTable
              head={
                <tr>
                  <Th>Tanggal</Th>
                  <Th>Keterangan</Th>
                  <Th right>Masuk</Th>
                  <Th right>Keluar</Th>
                  <Th right>Saldo</Th>
                </tr>
              }
            >
              {r.rows.map((x) => (
                <tr key={x.id}>
                  <Td className="whitespace-nowrap">{formatDateId(x.txDate)}</Td>
                  <Td>
                    {x.description}
                    {x.reversalOfId && <Badge tone="purple" className="ml-1">koreksi</Badge>}
                  </Td>
                  <Td right>{x.direction === "in" ? <Money amount={x.amount} tone="in" /> : null}</Td>
                  <Td right>{x.direction === "out" ? <Money amount={x.amount} tone="out" /> : null}</Td>
                  <Td right>
                    <Money amount={x.runningBalance} tone="auto" />
                  </Td>
                </tr>
              ))}
            </DataTable>
          </>
        )
      )}
    </ReportShell>
  );
}

function CashierDeposits({ period }: { period: { from: string; to: string } }) {
  const q = useQuery({ queryKey: ["finance", "report", "deposits", period], queryFn: () => api<CashierDepositReport>(`/finance/reports/cashier-deposits${qs(period)}`) });
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  return (
    <ReportShell
      title="Setoran kasir"
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            downloadCsv(`setoran-kasir-${r.period.from}_${r.period.to}.csv`, [
              ["Kasir", "Jumlah pembayaran", "Tunai diterima", "Langsung ke akun", "Disetor", "Belum disetor"],
              ...r.rows.map((x) => [x.name, x.payments, x.collected, x.posted, x.deposited, x.outstanding]),
            ])
          }
        >
          <Download className="size-4" /> CSV
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="Tunai diterima" value={<Money amount={r.totals.collected} />} />
        <StatCard label="Langsung ke akun" value={<Money amount={r.totals.posted} />} />
        <StatCard label="Disetor" tone="in" value={<Money amount={r.totals.deposited} />} />
        <StatCard label="Belum disetor" tone="out" value={<Money amount={r.totals.outstanding} />} />
      </div>
      {r.rows.length === 0 ? (
        <EmptyState title="Tidak ada pembayaran tunai pada periode ini" />
      ) : (
        <DataTable
          head={
            <tr>
              <Th>Kasir</Th>
              <Th right>Pembayaran</Th>
              <Th right>Tunai diterima</Th>
              <Th right>Langsung ke akun</Th>
              <Th right>Disetor</Th>
              <Th right>Belum disetor</Th>
            </tr>
          }
        >
          {r.rows.map((x) => (
            <tr key={x.staffId ?? x.name}>
              <Td className="font-medium">{x.name}</Td>
              <Td right>{x.payments}</Td>
              <Td right>
                <Money amount={x.collected} />
              </Td>
              <Td right>
                <Money amount={x.posted} />
              </Td>
              <Td right>
                <Money amount={x.deposited} />
              </Td>
              <Td right className="font-semibold">
                <Money amount={x.outstanding} tone={x.outstanding > 0 ? "out" : undefined} />
              </Td>
            </tr>
          ))}
        </DataTable>
      )}
    </ReportShell>
  );
}

export function ReportsTab() {
  const { isManager } = useFinanceRole();
  const month = monthRange(todayLocal());
  const [period, setPeriod] = useState({ from: month.from, to: month.to });
  const [report, setReport] = useState<ReportKey>(isManager ? "cashflow" : "statement");
  const items = [
    ...(isManager ? [{ key: "cashflow" as const, label: "Arus kas" }, { key: "pnl" as const, label: "Laba rugi" }] : []),
    { key: "statement" as const, label: "Rekening koran" },
    { key: "deposits" as const, label: "Setoran kasir" },
  ];
  const valid = period.from && period.to && period.from <= period.to;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Tabs items={items} value={report} onChange={setReport} className="flex-1" />
        <div className="flex items-center gap-2 text-sm">
          <Input type="date" className="w-40" aria-label="Dari tanggal" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />
          <span className="text-slate-400">–</span>
          <Input type="date" className="w-40" aria-label="Sampai tanggal" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />
        </div>
      </div>
      {!valid ? (
        <EmptyState title="Periode tidak valid">Tanggal awal harus sebelum atau sama dengan tanggal akhir.</EmptyState>
      ) : report === "cashflow" && isManager ? (
        <CashFlow period={period} />
      ) : report === "pnl" && isManager ? (
        <ProfitLoss period={period} />
      ) : report === "statement" ? (
        <Statement period={period} />
      ) : (
        <CashierDeposits period={period} />
      )}
    </div>
  );
}
