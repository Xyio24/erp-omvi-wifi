/**
 * Angka dan fakta: Stat (angka di baris KPI, tanpa kotak ikon), KeyFigure (SATU angka kunci per layar:
 * Total bayar, saldo akhir, jumlah tagihan), FactList (pasangan label-nilai), Pagination.
 * Angka selalu dari data nyata (R-17); tabular-nums supaya kolom angka rata.
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Button } from "./button";

export function Stat({ label, value, hint, className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-xs font-medium text-ink-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-ink tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-ink-muted">{hint}</dd>}
    </div>
  );
}

/** Baris Stat sebagai <dl> (satu daftar definisi, bukan kartu-kartu identik). */
export function StatRow({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn("flex flex-wrap gap-x-10 gap-y-4", className)}>{children}</dl>;
}

export function KeyFigure({ label, value, sub, className }: { label: ReactNode; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <p className="text-sm font-medium text-ink-muted">{label}</p>
      <p className="mt-1 text-display text-ink tabular-nums [overflow-wrap:anywhere]">{value}</p>
      {sub && <p className="mt-1 text-sm text-ink-muted">{sub}</p>}
    </div>
  );
}

export interface Fact {
  label: ReactNode;
  value: ReactNode;
  /** Nilai pengenal (SN, IP, kode): huruf mono. */
  mono?: boolean;
}

/**
 * Daftar fakta. layout "rows": label kiri, nilai kanan (rail fakta, ringkasan); "stack": label di atas nilai
 * (kolom sempit, HP). Nilai kosong ditulis "–".
 */
export function FactList({ facts, layout = "rows", className }: { facts: readonly Fact[]; layout?: "rows" | "stack"; className?: string }) {
  return (
    <dl className={cn(layout === "rows" ? "divide-y divide-outline" : "grid gap-3 sm:grid-cols-2", className)}>
      {facts.map((f, i) => (
        <div key={i} className={cn(layout === "rows" ? "flex items-baseline justify-between gap-4 py-2" : "min-w-0")}>
          <dt className="shrink-0 text-sm text-ink-muted">{f.label}</dt>
          <dd className={cn("min-w-0 text-sm text-ink [overflow-wrap:anywhere]", layout === "rows" && "text-right", f.mono && "font-mono tabular-nums")}>
            {f.value === null || f.value === undefined || f.value === "" ? "–" : f.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const NUMBER = new Intl.NumberFormat("id-ID");

/** "1-50 dari 312". Murni (diuji). */
export function paginationRange(page: number, pageSize: number, total: number): string {
  if (total <= 0) return "0 dari 0";
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return `${NUMBER.format(Math.min(from, total))}-${NUMBER.format(to)} dari ${NUMBER.format(total)}`;
}

export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
  className,
}: {
  /** Halaman saat ini, mulai 1. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <nav aria-label="Halaman tabel" className={cn("flex flex-wrap items-center justify-between gap-3 py-3", className)}>
      <p className="text-sm text-ink-muted tabular-nums">{paginationRange(page, pageSize, total)}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="h-11" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Sebelumnya
        </Button>
        <Button variant="outline" size="sm" className="h-11" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>
          Berikutnya
        </Button>
      </div>
    </nav>
  );
}
