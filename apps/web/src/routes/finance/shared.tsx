/** Query, helper & komponen kecil bersama untuk halaman Keuangan. */
import { formatRupiah } from "@omvi/core";
import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Button, Dialog, Field, Input, Pagination, QuerySelect, Spinner, Textarea, type QueryLike } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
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

/**
 * Dialog detail yang dibuka dari baris tabel lalu dilepas (unmount) saat ditutup lewat tombol "Tutup": <dialog> asli
 * tidak sempat close(), jadi browser tidak mengembalikan fokus. Hook ini mengingat pembukanya dan memfokuskannya lagi.
 */
export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember: () => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    restore: () => {
      const el = opener.current;
      opener.current = null;
      requestAnimationFrame(() => {
        if (el?.isConnected && document.activeElement === document.body) el.focus();
      });
    },
  };
}

/** Rupiah dengan tanda arah: "+Rp 120.000" (masuk) dan "−Rp 50.000" (keluar). Murni (diuji). */
export function signedRupiah(amount: number, direction: "in" | "out"): string {
  return `${direction === "in" ? "+" : "−"}${formatRupiah(Math.abs(amount))}`;
}

// ---------------------------------------------------------------------------
// Tampilan
// ---------------------------------------------------------------------------

/**
 * "Rp 120.000". Uang masuk/keluar bukan status (rencana 2.3): teksnya tinta, arah ditandai tanda "+"/"−"
 * (prop `signed`) dan kata Masuk/Keluar di judul kolom, bukan hijau/merah. Hanya saldo negatif (tone "auto")
 * yang ditandai merah tua (#B91C1C, 6,47:1 di putih) karena itu memang peringatan.
 */
export function Money({ amount, tone, signed, className }: { amount: number; tone?: "in" | "out" | "auto"; signed?: boolean; className?: string }) {
  const negative = tone === "auto" && amount < 0;
  const text = signed && (tone === "in" || tone === "out") ? signedRupiah(amount, tone) : formatRupiah(amount);
  return <span className={cn("whitespace-nowrap tabular-nums", negative && "text-danger-strong", className)}>{text}</span>;
}

/**
 * Kartu angka lama. Halaman Keuangan memakai Stat/KeyFigure dari kit; ini dipertahankan (bergaya token) untuk
 * pemanggil di luar Keuangan (online-payments) sampai pemiliknya pindah ke kit.
 */
export function StatCard({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "in" | "out" }) {
  return (
    <div className="rounded-control border border-outline bg-surface px-4 py-3">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold text-ink tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}

/**
 * Tabel lama (kepala + baris). Halaman Keuangan memakai DataTable kit; ini dipertahankan (bergaya token, kepala
 * kalimat biasa, wilayah gulir yang bisa difokus) untuk pemanggil di luar Keuangan (online-payments).
 */
export function DataTable({ head, children, className, label = "Tabel" }: { head: ReactNode; children: ReactNode; className?: string; label?: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={cn("scroll-fade-x overflow-x-auto rounded-control border border-outline bg-surface", className)}>
      <table className="w-full border-collapse text-sm text-ink">
        <thead className="bg-surface-raised text-left text-xs font-semibold text-ink-muted">{head}</thead>
        <tbody className="divide-y divide-outline">{children}</tbody>
      </table>
    </div>
  );
}

export const Th = ({ children, right, className }: { children?: ReactNode; right?: boolean; className?: string }) => (
  <th scope="col" className={cn("h-10 border-b border-outline px-4 whitespace-nowrap", right && "text-right", className)}>
    {children}
  </th>
);
export const Td = ({ children, right, className, colSpan }: { children?: ReactNode; right?: boolean; className?: string; colSpan?: number }) => (
  <td colSpan={colSpan} className={cn("px-4 py-2.5 align-top", right && "text-right tabular-nums", className)}>
    {children}
  </td>
);

/** Paginasi lama: sekarang lewat Pagination kit ("1-50 dari 312", tombol 44px). Tidak tampil bila hanya satu halaman. */
export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  if (total <= pageSize) return null;
  return <Pagination page={page} pageSize={pageSize} total={total} onPageChange={onPage} />;
}

// ---------------------------------------------------------------------------
// Pilihan akun / pegawai / pelanggan (tidak lagi gagal diam-diam: memuat, galat + "Coba lagi", kosong)
// ---------------------------------------------------------------------------

/** Ganti data query dengan daftar turunan (filter) tanpa kehilangan status memuat/galat. */
function derived<T>(q: QueryLike<T[]>, items: T[] | undefined): QueryLike<T[]> {
  return { data: items, error: q.error, isPending: q.isPending, isError: q.isError, refetch: q.refetch };
}

export function AccountSelect({
  id,
  value,
  onChange,
  includeInactive,
  allLabel,
  exclude,
  describedBy,
  className,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  includeInactive?: boolean;
  /** Bila diisi, tampilkan opsi "semua" dengan label ini (nilai kosong). */
  allLabel?: string;
  exclude?: string;
  describedBy?: string;
  className?: string;
}) {
  const accounts = useQuery(accountsQuery);
  const list = accounts.data?.filter((a) => (includeInactive || a.active || a.id === value) && a.id !== exclude);
  return (
    <QuerySelect
      id={id}
      className={className}
      aria-label={id ? undefined : (allLabel ?? "Akun kas")}
      aria-describedby={describedBy}
      query={derived(accounts, list)}
      placeholder={allLabel ?? "Pilih akun"}
      emptyLabel="Belum ada akun kas"
      optionValue={(a) => a.id}
      optionLabel={(a) => `${a.name}${a.active ? "" : " (nonaktif)"}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function StaffSelect({ id, value, onChange, placeholder = "Pilih pegawai", className }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  const staff = useQuery(staffQuery);
  const list = staff.data?.filter((s) => s.active !== false || s.id === value);
  return (
    <QuerySelect
      id={id}
      className={className}
      aria-label={id ? undefined : placeholder}
      query={derived(staff, list)}
      placeholder={placeholder}
      emptyLabel="Belum ada pegawai"
      optionValue={(s) => s.id}
      optionLabel={(s) => s.name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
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
  const searching = debounced.length >= 2;
  return (
    <div className="space-y-1.5">
      {value ? (
        <div className="flex items-center justify-between gap-2 rounded-control border border-outline-strong bg-surface-raised py-1 pr-1 pl-3 text-sm text-ink">
          <span className="min-w-0 truncate">{label ?? value}</span>
          <Button size="sm" variant="ghost" onClick={() => onChange("", "")}>
            Ganti
          </Button>
        </div>
      ) : (
        <>
          <Input id={id} placeholder="Cari kode atau nama pelanggan…" value={q} onChange={(e) => setQ(e.target.value)} />
          {searching && result.isPending && (
            <p role="status" className="flex items-center gap-2 text-xs text-ink-muted">
              <Spinner decorative className="size-4" /> Mencari pelanggan…
            </p>
          )}
          {searching && result.isError && (
            <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
              {errorMessage(result.error)}
              <button
                type="button"
                className="font-semibold text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11"
                onClick={() => void result.refetch()}
              >
                Coba lagi
              </button>
            </p>
          )}
          {result.data && result.data.items.length > 0 && (
            <ul aria-label="Hasil pencarian pelanggan" className="max-h-48 overflow-y-auto rounded-control border border-outline bg-surface text-sm">
              {result.data.items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="block min-h-10 w-full px-3 py-2 text-left text-ink hover:bg-surface-raised active:bg-surface-sunken pointer-coarse:min-h-11"
                    onClick={() => {
                      onChange(c.id, `${c.code} · ${c.name}`);
                      setQ("");
                    }}
                  >
                    <span className="font-mono font-medium">{c.code}</span> · {c.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {result.data && result.data.items.length === 0 && <p className="text-xs text-ink-muted">Pelanggan tidak ditemukan.</p>}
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
          {(fid, describedBy) => <Textarea id={fid} aria-describedby={describedBy} rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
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
export function AmountInput({ id, value, onChange, placeholder = "0", describedBy }: { id?: string; value: number; onChange: (n: number) => void; placeholder?: string; describedBy?: string }) {
  return (
    <div className="relative">
      <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-ink-muted">
        Rp
      </span>
      <Input
        id={id}
        inputMode="numeric"
        aria-describedby={describedBy}
        className="pl-9 text-right tabular-nums"
        placeholder={placeholder}
        value={value ? new Intl.NumberFormat("id-ID").format(value) : ""}
        onChange={(e) => onChange(parseAmount(e.target.value))}
      />
    </div>
  );
}
