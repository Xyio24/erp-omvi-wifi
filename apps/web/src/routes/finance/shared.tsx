/** Query, helper & komponen kecil bersama untuk halaman Keuangan. */
import { formatRupiah } from "@omvi/core";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Button, Dialog, Field, Input, Select, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { meQuery, staffQuery } from "../../lib/queries";
import type { CustomerListResponse } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn } from "../../lib/utils";
import type {
  AdvanceDetail,
  AdvanceList,
  AdvanceOutstanding,
  CashAccount,
  CashCategory,
  CommissionDue,
  CommissionList,
  FinanceSummary,
  LedgerDetail,
  LedgerFilters,
  LedgerList,
  TransferList,
} from "./types";

/** Query string dari objek (nilai kosong dilewati). */
export function qs(params: object): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Semua query keuangan memakai prefix ["finance"] supaya mudah disegarkan setelah mutasi. */
export const FINANCE_KEYS = [["finance"]];

export const summaryQuery = queryOptions({ queryKey: ["finance", "summary"], queryFn: () => api<FinanceSummary>("/finance/summary") });
export const accountsQuery = queryOptions({ queryKey: ["finance", "accounts"], queryFn: () => api<CashAccount[]>("/finance/accounts") });
export const categoriesQuery = queryOptions({ queryKey: ["finance", "categories"], queryFn: () => api<CashCategory[]>("/finance/categories") });
export const ledgerQuery = (f: LedgerFilters) =>
  queryOptions({
    queryKey: ["finance", "ledger", f],
    queryFn: () => api<LedgerList>(`/finance/transactions${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const ledgerDetailQuery = (id: string) =>
  queryOptions({ queryKey: ["finance", "ledger", "detail", id], queryFn: () => api<LedgerDetail>(`/finance/transactions/${id}`) });
export const transfersQuery = (f: { from?: string; to?: string; page?: number }) =>
  queryOptions({
    queryKey: ["finance", "transfers", f],
    queryFn: () => api<TransferList>(`/finance/transfers${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const commissionsQuery = (f: object) =>
  queryOptions({
    queryKey: ["finance", "commissions", f],
    queryFn: () => api<CommissionList>(`/finance/commissions${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const commissionsDueQuery = queryOptions({
  queryKey: ["finance", "commissions", "due"],
  queryFn: () => api<CommissionDue[]>("/finance/commissions/due"),
});
export const advancesQuery = (f: object) =>
  queryOptions({
    queryKey: ["finance", "advances", f],
    queryFn: () => api<AdvanceList>(`/finance/advances${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const advancesOutstandingQuery = queryOptions({
  queryKey: ["finance", "advances", "outstanding"],
  queryFn: () => api<AdvanceOutstanding[]>("/finance/advances/outstanding"),
});
export const advanceDetailQuery = (id: string) =>
  queryOptions({ queryKey: ["finance", "advances", "detail", id], queryFn: () => api<AdvanceDetail>(`/finance/advances/${id}`) });

/** Hak akses UI (mengikuti API: admin penuh, kasir terbatas; owner & super_admin selalu penuh). */
export function useFinanceRole() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  const isManager = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin");
  const canEnter = isManager || roles.includes("kasir");
  const isOwner = roles.some((r) => r === "owner" || r === "super_admin");
  return { isManager, canEnter, isOwner, ready: me.isSuccess };
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------

/** "Rp 120.000" dengan warna opsional untuk masuk/keluar. */
export function Money({ amount, tone, className }: { amount: number; tone?: "in" | "out" | "auto"; className?: string }) {
  const color =
    tone === "in" ? "text-green-700" : tone === "out" ? "text-red-700" : tone === "auto" ? (amount < 0 ? "text-red-700" : "text-slate-900") : undefined;
  return <span className={cn("whitespace-nowrap tabular-nums", color, className)}>{formatRupiah(amount)}</span>;
}

export function StatCard({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "in" | "out" }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-xs">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={cn("mt-1 text-xl font-semibold tabular-nums", tone === "in" && "text-green-700", tone === "out" && "text-red-700")}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** Tabel responsif dengan kepala abu-abu (gaya sama dengan halaman Pegawai). */
export function DataTable({ head, children, className }: { head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs", className)}>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">{head}</thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

export const Th = ({ children, right, className }: { children?: ReactNode; right?: boolean; className?: string }) => (
  <th className={cn("px-4 py-2.5", right && "text-right", className)}>{children}</th>
);
export const Td = ({ children, right, className, colSpan }: { children?: ReactNode; right?: boolean; className?: string; colSpan?: number }) => (
  <td colSpan={colSpan} className={cn("px-4 py-2.5 align-top", right && "text-right", className)}>
    {children}
  </td>
);

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
      <span>
        Halaman {page} dari {pages} ({total} data)
      </span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Sebelumnya
        </Button>
        <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Berikutnya
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pilihan akun / pegawai / pelanggan
// ---------------------------------------------------------------------------

export function AccountSelect({
  id,
  value,
  onChange,
  includeInactive,
  allLabel,
  exclude,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  includeInactive?: boolean;
  /** Bila diisi, tampilkan opsi "semua" dengan label ini (nilai kosong). */
  allLabel?: string;
  exclude?: string;
}) {
  const accounts = useQuery(accountsQuery);
  const list = (accounts.data ?? []).filter((a) => (includeInactive || a.active || a.id === value) && a.id !== exclude);
  return (
    <Select id={id} aria-label={id ? undefined : (allLabel ?? "Akun kas")} value={value} onChange={(e) => onChange(e.target.value)}>
      {allLabel !== undefined ? <option value="">{allLabel}</option> : <option value="">Pilih akun…</option>}
      {list.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
          {!a.active ? " (nonaktif)" : ""}
        </option>
      ))}
    </Select>
  );
}

export function StaffSelect({ id, value, onChange, placeholder = "Pilih pegawai…" }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const staff = useQuery(staffQuery);
  return (
    <Select id={id} aria-label={id ? undefined : placeholder} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {(staff.data ?? [])
        .filter((s) => s.active !== false || s.id === value)
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
    </Select>
  );
}

/** Cari pelanggan (kode/nama) lalu pilih. Nilai = id pelanggan atau "". */
export function CustomerPicker({ id, value, label, onChange }: { id?: string; value: string; label?: string; onChange: (id: string, label: string) => void }) {
  const [q, setQ] = useState("");
  const debounced = useDebounced(q.trim(), 300);
  const result = useQuery({
    queryKey: ["customers", "picker", debounced],
    queryFn: () => api<CustomerListResponse>(`/customers${qs({ q: debounced, pageSize: 8 })}`),
    enabled: debounced.length >= 2,
  });
  return (
    <div className="space-y-1.5">
      {value ? (
        <div className="flex items-center justify-between rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm">
          <span className="truncate">{label ?? value}</span>
          <button type="button" className="text-xs text-brand-700 hover:underline" onClick={() => onChange("", "")}>
            Ganti
          </button>
        </div>
      ) : (
        <>
          <Input id={id} placeholder="Cari kode atau nama pelanggan…" value={q} onChange={(e) => setQ(e.target.value)} />
          {result.data && result.data.items.length > 0 && (
            <ul className="max-h-40 overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-xs">
              {result.data.items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left hover:bg-slate-50"
                    onClick={() => {
                      onChange(c.id, `${c.code} · ${c.name}`);
                      setQ("");
                    }}
                  >
                    <span className="font-medium">{c.code}</span> · {c.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {result.data && result.data.items.length === 0 && <p className="text-xs text-slate-500">Pelanggan tidak ditemukan.</p>}
        </>
      )}
    </div>
  );
}

/** Dialog konfirmasi dengan alasan wajib (koreksi, pembatalan). */
export function ReasonDialog({
  title,
  description,
  confirmLabel,
  loading,
  onClose,
  onConfirm,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  loading?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState("");
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant="danger" loading={loading} disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {children}
        <Field label="Alasan" hint="Dicatat di riwayat audit.">
          {(fid) => <Textarea id={fid} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

/** Angka rupiah dari input teks ("1.500.000" -> 1500000); kosong/tidak valid -> 0. */
export function parseAmount(s: string): number {
  const digits = s.replace(/[^\d]/g, "");
  return digits ? Number(digits) : 0;
}

/** Input nominal rupiah dengan pemisah ribuan. */
export function AmountInput({ id, value, onChange, placeholder = "0" }: { id?: string; value: number; onChange: (n: number) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">Rp</span>
      <Input
        id={id}
        inputMode="numeric"
        className="pl-9 text-right tabular-nums"
        placeholder={placeholder}
        value={value ? new Intl.NumberFormat("id-ID").format(value) : ""}
        onChange={(e) => onChange(parseAmount(e.target.value))}
      />
    </div>
  );
}
