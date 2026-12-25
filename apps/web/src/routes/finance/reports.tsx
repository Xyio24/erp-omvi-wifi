/** Tab Laporan: arus kas, laba rugi, rekening koran, setoran kasir (+ unduh CSV untuk Excel). */
import { CASH_ACCOUNT_TYPE_LABELS, formatDateId, monthRange, todayLocal, toCsv } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  ErrorBlock,
  Field,
  Input,
  KeyFigure,
  LoadingState,
  SegmentedControl,
  Stat,
  StatRow,
  StatusGlyph,
  StatusTag,
  Td,
  type Column,
} from "../../components/ui";
import { api } from "../../lib/api";
import { LEDGER_FLAG } from "../../lib/status";
import { AccountSelect, Money, qs, useFinanceRole } from "./shared";
import type { CashFlowReport, CashierDepositReport, LedgerRow, PnlLine, ProfitLossReport, StatementReport } from "./types";

type ReportKey = "cashflow" | "pnl" | "statement" | "deposits";
type Period = { from: string; to: string };

const NUMBER = new Intl.NumberFormat("id-ID");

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

function CsvButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button size="sm" variant="outline" aria-label={`Unduh CSV ${label}`} onClick={onClick}>
      <Download className="size-4" aria-hidden /> Unduh CSV
    </Button>
  );
}

function ReportShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <CardTitle>{title}</CardTitle>
        {actions}
      </CardHeader>
      <CardContent className="space-y-5">{children}</CardContent>
    </Card>
  );
}

function ReportLoading({ title }: { title: string }) {
  return (
    <ReportShell title={title}>
      <LoadingState label={`Memuat laporan ${title.toLowerCase()}…`} rows={4} />
    </ReportShell>
  );
}

function ReportError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <ReportShell title={title}>
      <ErrorBlock error={error} onRetry={onRetry} />
    </ReportShell>
  );
}

/** Sel kosong di kolom angka: tanda pisah netral, dibaca "tidak ada" oleh pembaca layar. */
function Nil() {
  return (
    <>
      <span aria-hidden>–</span>
      <span className="sr-only">tidak ada</span>
    </>
  );
}

// ---------------------------------------------------------------------------
// Arus kas
// ---------------------------------------------------------------------------
function CashFlow({ period }: { period: Period }) {
  const [accountId, setAccountId] = useState("");
  const q = useQuery({ queryKey: ["finance", "report", "cash-flow", period, accountId], queryFn: () => api<CashFlowReport>(`/finance/reports/cash-flow${qs({ ...period, accountId })}`) });
  const title = "Arus kas";
  if (q.isPending) return <ReportLoading title={title} />;
  if (q.isError) return <ReportError title={title} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;

  const categoryCols: Column<CashFlowReport["byCategory"][number]>[] = [
    { key: "name", header: "Kategori", mobile: "title", cell: (c) => c.categoryName },
    { key: "in", header: "Masuk", numeric: true, mobile: "meta", cell: (c) => (c.in ? <Money amount={c.in} /> : <Nil />) },
    { key: "out", header: "Keluar", numeric: true, mobile: "meta", cell: (c) => (c.out ? <Money amount={c.out} /> : <Nil />) },
    { key: "net", header: "Bersih", numeric: true, mobile: "title", cell: (c) => <Money amount={c.net} tone="auto" /> },
  ];
  const accountCols: Column<CashFlowReport["byAccount"][number]>[] = [
    {
      key: "name",
      header: "Akun",
      mobile: "title",
      cell: (a) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-ink">{a.name}</span>
          <span className="text-xs text-ink-muted">{CASH_ACCOUNT_TYPE_LABELS[a.type]}</span>
          {!a.active && <StatusTag meta={LEDGER_FLAG.inactive} />}
        </span>
      ),
    },
    { key: "opening", header: "Saldo awal", numeric: true, mobile: "meta", cell: (a) => <Money amount={a.opening} /> },
    { key: "in", header: "Masuk", numeric: true, mobile: "meta", cell: (a) => <Money amount={a.in} /> },
    { key: "out", header: "Keluar", numeric: true, mobile: "meta", cell: (a) => <Money amount={a.out} /> },
    { key: "closing", header: "Saldo akhir", numeric: true, mobile: "title", className: "font-medium", cell: (a) => <Money amount={a.closing} tone="auto" /> },
  ];

  return (
    <ReportShell
      title={title}
      actions={
        <CsvButton
          label="arus kas"
          onClick={() =>
            downloadCsv(`arus-kas-${r.period.from}_${r.period.to}.csv`, [
              ["Kategori", "Masuk", "Keluar", "Bersih"],
              ...r.byCategory.map((c) => [c.categoryName, c.in, c.out, c.net]),
              [],
              ["Akun", "Saldo awal", "Masuk", "Keluar", "Saldo akhir"],
              ...r.byAccount.map((a) => [a.name, a.opening, a.in, a.out, a.closing]),
            ])
          }
        />
      }
    >
      <Field label="Akun" className="w-full sm:w-56">
        {(id) => <AccountSelect id={id} value={accountId} onChange={setAccountId} allLabel="Semua akun" includeInactive />}
      </Field>
      <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
        <KeyFigure label="Saldo akhir" value={<Money amount={r.totals.closing} tone="auto" />} sub={`${formatDateId(r.period.to)}`} />
        <StatRow>
          <Stat label="Saldo awal" value={<Money amount={r.totals.opening} tone="auto" />} />
          <Stat label="Masuk" value={<Money amount={r.totals.in} />} />
          <Stat label="Keluar" value={<Money amount={r.totals.out} />} />
        </StatRow>
      </div>
      <p className="text-xs text-ink-muted">Transfer antar akun muncul di kedua sisi (masuk dan keluar) sehingga saling meniadakan pada total semua akun.</p>
      <section aria-labelledby="arus-kategori" className="space-y-2">
        <h3 id="arus-kategori" className="text-sm font-semibold text-ink">
          Per kategori
        </h3>
        <DataTable
          label="Arus kas per kategori"
          columns={categoryCols}
          rows={r.byCategory}
          rowKey={(c) => c.categoryId ?? "none"}
          density="compact"
          empty={<EmptyState title="Tidak ada mutasi pada periode ini" />}
          footer={
            <tr>
              <Td compact>Total</Td>
              <Td compact numeric>
                <Money amount={r.totals.in} />
              </Td>
              <Td compact numeric>
                <Money amount={r.totals.out} />
              </Td>
              <Td compact numeric>
                <Money amount={r.totals.in - r.totals.out} tone="auto" />
              </Td>
            </tr>
          }
        />
      </section>
      <section aria-labelledby="arus-akun" className="space-y-2">
        <h3 id="arus-akun" className="text-sm font-semibold text-ink">
          Per akun
        </h3>
        <DataTable
          label="Arus kas per akun"
          columns={accountCols}
          rows={r.byAccount}
          rowKey={(a) => a.accountId}
          density="compact"
          empty={<EmptyState title="Belum ada akun kas" />}
          footer={
            <tr>
              <Td compact>Total</Td>
              <Td compact numeric>
                <Money amount={r.totals.opening} tone="auto" />
              </Td>
              <Td compact numeric>
                <Money amount={r.totals.in} />
              </Td>
              <Td compact numeric>
                <Money amount={r.totals.out} />
              </Td>
              <Td compact numeric>
                <Money amount={r.totals.closing} tone="auto" />
              </Td>
            </tr>
          }
        />
      </section>
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Laba rugi
// ---------------------------------------------------------------------------
const PNL_COLUMNS: Column<PnlLine>[] = [
  {
    key: "name",
    header: "Kategori",
    mobile: "title",
    cell: (l) => (
      <>
        {l.name}
        {l.deduction ? <span className="ml-1 text-xs text-ink-muted">(termasuk potongan kasbon Rp {NUMBER.format(l.deduction)})</span> : null}
      </>
    ),
  },
  { key: "amount", header: "Nominal", numeric: true, mobile: "title", cell: (l) => <Money amount={l.amount} /> },
];

function PnlSection({ title, lines, total }: { title: string; lines: PnlLine[]; total: number }) {
  const id = `pnl-${title.toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="text-sm font-semibold text-ink">
        {title}
      </h3>
      <DataTable
        label={`Rincian ${title.toLowerCase()}`}
        columns={PNL_COLUMNS}
        rows={lines}
        rowKey={(l) => l.categoryId ?? l.name}
        density="compact"
        empty={<p className="rounded-control border border-outline bg-surface px-4 py-3 text-sm text-ink-muted">Tidak ada {title.toLowerCase()} pada periode ini.</p>}
        footer={
          <tr>
            <Td compact>Total {title.toLowerCase()}</Td>
            <Td compact numeric>
              <Money amount={total} />
            </Td>
          </tr>
        }
      />
    </section>
  );
}

function ProfitLoss({ period }: { period: Period }) {
  const q = useQuery({ queryKey: ["finance", "report", "pnl", period], queryFn: () => api<ProfitLossReport>(`/finance/reports/profit-loss${qs(period)}`) });
  const title = "Laba rugi sederhana (berbasis kas)";
  if (q.isPending) return <ReportLoading title={title} />;
  if (q.isError) return <ReportError title={title} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  return (
    <ReportShell
      title={title}
      actions={
        <CsvButton
          label="laba rugi"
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
        />
      }
    >
      <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
        <KeyFigure label="Laba bersih" value={<Money amount={r.netProfit} tone="auto" />} />
        <StatRow>
          <Stat label="Pendapatan" value={<Money amount={r.totalIncome} />} hint={<>Pembayaran pelanggan <Money amount={r.customerPayments} /></>} />
          <Stat label="Beban" value={<Money amount={r.totalExpense} />} />
        </StatRow>
      </div>
      <PnlSection title="Pendapatan" lines={r.income} total={r.totalIncome} />
      <PnlSection title="Beban" lines={r.expenses} total={r.totalExpense} />
      <p className="text-xs text-ink-muted">Transfer antar akun, kasbon, dan kategori bertanda "tidak masuk laba rugi" tidak dihitung.</p>
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Rekening koran
// ---------------------------------------------------------------------------
const STATEMENT_COLUMNS: Column<LedgerRow>[] = [
  { key: "date", header: "Tanggal", mobile: "meta", className: "whitespace-nowrap", cell: (x) => formatDateId(x.txDate) },
  {
    key: "desc",
    header: "Keterangan",
    mobile: "title",
    cell: (x) => (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className={x.reversedById ? "line-through" : undefined}>{x.description}</span>
        {x.reversalOfId && <StatusTag meta={LEDGER_FLAG.correction} />}
        {x.reversedById && <StatusTag meta={LEDGER_FLAG.corrected} />}
      </span>
    ),
  },
  { key: "in", header: "Masuk", numeric: true, mobile: "title", cell: (x) => (x.direction === "in" ? <Money amount={x.amount} tone="in" signed /> : null) },
  { key: "out", header: "Keluar", numeric: true, mobile: "title", cell: (x) => (x.direction === "out" ? <Money amount={x.amount} tone="out" signed /> : null) },
  {
    key: "balance",
    header: "Saldo",
    numeric: true,
    mobile: "meta",
    cell: (x) => (
      <>
        <span className="md:hidden">Saldo </span>
        <Money amount={x.runningBalance} tone="auto" />
      </>
    ),
  },
];

function Statement({ period }: { period: Period }) {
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
          <CsvButton
            label="rekening koran"
            onClick={() =>
              downloadCsv(`rekening-koran-${r.account.name}-${r.period.from}_${r.period.to}.csv`, [
                ["Tanggal", "Keterangan", "Kategori", "Masuk", "Keluar", "Saldo"],
                ["", "Saldo awal", "", "", "", r.openingBalance],
                ...r.rows.map((x) => [x.txDate, x.description, x.categoryName ?? "", x.direction === "in" ? x.amount : "", x.direction === "out" ? x.amount : "", x.runningBalance]),
              ])
            }
          />
        )
      }
    >
      <Field label="Akun kas" className="w-full sm:w-56">
        {(id) => <AccountSelect id={id} value={accountId} onChange={setAccountId} includeInactive />}
      </Field>
      {!accountId ? (
        <EmptyState title="Pilih akun kas">Rekening koran menampilkan semua mutasi satu akun beserta saldo berjalan.</EmptyState>
      ) : q.isPending ? (
        <LoadingState label="Memuat rekening koran…" rows={4} />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        r && (
          <>
            <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
              <KeyFigure label="Saldo akhir" value={<Money amount={r.closingBalance} tone="auto" />} sub={r.account.name} />
              <StatRow>
                <Stat label="Saldo awal" value={<Money amount={r.openingBalance} tone="auto" />} />
                <Stat label="Masuk" value={<Money amount={r.totalIn} />} />
                <Stat label="Keluar" value={<Money amount={r.totalOut} />} />
              </StatRow>
            </div>
            {r.truncated && (
              <p className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-ink">
                <StatusGlyph shape="triangle" className="mt-1 size-3 text-warning-ink" />
                Mutasi terlalu banyak; hanya sebagian pertama yang ditampilkan. Persempit periode.
              </p>
            )}
            <DataTable
              label={`Mutasi ${r.account.name}`}
              columns={STATEMENT_COLUMNS}
              rows={r.rows}
              rowKey={(x) => x.id}
              density="compact"
              maxHeight="70vh"
              empty={<EmptyState title="Tidak ada mutasi pada periode ini" />}
            />
          </>
        )
      )}
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Setoran kasir
// ---------------------------------------------------------------------------
const DEPOSIT_COLUMNS: Column<CashierDepositReport["rows"][number]>[] = [
  { key: "name", header: "Kasir", mobile: "title", className: "font-medium", cell: (x) => x.name },
  { key: "payments", header: "Pembayaran", numeric: true, mobile: "meta", cell: (x) => `${NUMBER.format(x.payments)}` },
  { key: "collected", header: "Tunai diterima", numeric: true, mobile: "meta", cell: (x) => <Money amount={x.collected} /> },
  { key: "posted", header: "Langsung ke akun", numeric: true, mobile: "meta", cell: (x) => <Money amount={x.posted} /> },
  { key: "deposited", header: "Disetor", numeric: true, mobile: "meta", cell: (x) => <Money amount={x.deposited} /> },
  {
    key: "outstanding",
    header: "Belum disetor",
    numeric: true,
    mobile: "title",
    className: "font-semibold",
    cell: (x) => (
      <>
        <span className="font-normal md:hidden">Belum disetor </span>
        <Money amount={x.outstanding} />
      </>
    ),
  },
];

function CashierDeposits({ period }: { period: Period }) {
  const q = useQuery({ queryKey: ["finance", "report", "deposits", period], queryFn: () => api<CashierDepositReport>(`/finance/reports/cashier-deposits${qs(period)}`) });
  const title = "Setoran kasir";
  if (q.isPending) return <ReportLoading title={title} />;
  if (q.isError) return <ReportError title={title} error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  return (
    <ReportShell
      title={title}
      actions={
        <CsvButton
          label="setoran kasir"
          onClick={() =>
            downloadCsv(`setoran-kasir-${r.period.from}_${r.period.to}.csv`, [
              ["Kasir", "Jumlah pembayaran", "Tunai diterima", "Langsung ke akun", "Disetor", "Belum disetor"],
              ...r.rows.map((x) => [x.name, x.payments, x.collected, x.posted, x.deposited, x.outstanding]),
            ])
          }
        />
      }
    >
      <div className="flex flex-wrap items-end gap-x-12 gap-y-4">
        <KeyFigure label="Belum disetor" value={<Money amount={r.totals.outstanding} />} />
        <StatRow>
          <Stat label="Tunai diterima" value={<Money amount={r.totals.collected} />} />
          <Stat label="Langsung ke akun" value={<Money amount={r.totals.posted} />} />
          <Stat label="Disetor" value={<Money amount={r.totals.deposited} />} />
        </StatRow>
      </div>
      <DataTable
        label="Setoran per kasir"
        columns={DEPOSIT_COLUMNS}
        rows={r.rows}
        rowKey={(x) => x.staffId ?? x.name}
        density="compact"
        empty={<EmptyState title="Tidak ada pembayaran tunai pada periode ini" />}
        footer={
          <tr>
            <Td compact>Total</Td>
            <Td compact numeric>
              {NUMBER.format(r.rows.reduce((s, x) => s + x.payments, 0))}
            </Td>
            <Td compact numeric>
              <Money amount={r.totals.collected} />
            </Td>
            <Td compact numeric>
              <Money amount={r.totals.posted} />
            </Td>
            <Td compact numeric>
              <Money amount={r.totals.deposited} />
            </Td>
            <Td compact numeric>
              <Money amount={r.totals.outstanding} />
            </Td>
          </tr>
        }
      />
    </ReportShell>
  );
}

// ---------------------------------------------------------------------------
// Tab
// ---------------------------------------------------------------------------
export function ReportsTab() {
  const { isManager } = useFinanceRole();
  const month = monthRange(todayLocal());
  const [period, setPeriod] = useState<Period>({ from: month.from, to: month.to });
  const [report, setReport] = useState<ReportKey>(isManager ? "cashflow" : "statement");
  const options = [
    ...(isManager ? [{ value: "cashflow" as const, label: "Arus kas" }, { value: "pnl" as const, label: "Laba rugi" }] : []),
    { value: "statement" as const, label: "Rekening koran" },
    { value: "deposits" as const, label: "Setoran kasir" },
  ];
  const valid = period.from && period.to && period.from <= period.to;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SegmentedControl label="Jenis laporan" options={options} value={report} onChange={setReport} />
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Dari tanggal" className="w-full sm:w-40">
            {(id) => <Input id={id} type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />}
          </Field>
          <Field label="Sampai tanggal" className="w-full sm:w-40">
            {(id) => <Input id={id} type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />}
          </Field>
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
