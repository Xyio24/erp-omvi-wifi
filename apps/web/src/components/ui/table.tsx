/**
 * Tabel kit. Kepala #F8F9FA 12/600 ink-muted (4,59:1) kalimat biasa; baris 44px (padat 40px untuk buku kas),
 * angka rata kanan tabular. Navigasi baris HANYA lewat <a>/<button> asli di sel utama yang direntangkan
 * (STRETCHED_LINK), tidak pernah <tr onClick> (tidak bisa dipakai dengan papan ketik).
 * Gulir horizontal: wadah region berlabel yang bisa difokus, dengan bayangan tepi.
 * Di bawah 768px, DataTable dengan kolom mobile:"title" berubah menjadi daftar 2 baris (hanya satu versi dirender).
 */
import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cn } from "../../lib/cn";
import { BELOW_MD_QUERY, useMediaQuery } from "../../lib/use-media-query";
import { EmptyState, ErrorBlock, LoadingState } from "./states";

/** Kelas untuk tautan/tombol di sel utama yang membuat seluruh baris bisa diklik (baris perlu `relative`). */
export const STRETCHED_LINK = "after:absolute after:inset-0 after:content-['']";

export function TableScroll({ label, className, maxHeight, children }: { label: string; className?: string; maxHeight?: string; children: ReactNode }) {
  return (
    // tabIndex=0: wadah gulir bisa digeser dengan panah papan ketik (WCAG 2.1.1)
    <div role="region" aria-label={label} tabIndex={0} className={cn("scroll-fade-x overflow-x-auto rounded-control border border-outline", maxHeight && "overflow-y-auto", className)} style={maxHeight ? { maxHeight } : undefined}>
      {children}
    </div>
  );
}

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return <table className={cn("w-full border-collapse text-sm text-ink", className)} {...props} />;
}

export function THead({ className, sticky, ...props }: HTMLAttributes<HTMLTableSectionElement> & { sticky?: boolean }) {
  return <thead className={cn("bg-surface-raised", sticky && "sticky top-0 z-10", className)} {...props} />;
}

export function Th({ className, numeric, ...props }: ThHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean }) {
  return (
    <th
      scope="col"
      className={cn("h-10 border-b border-outline px-3 text-left text-xs font-semibold whitespace-nowrap text-ink-muted", numeric && "text-right", className)}
      {...props}
    />
  );
}

export function Tr({ className, selected, interactive, ...props }: HTMLAttributes<HTMLTableRowElement> & { selected?: boolean; interactive?: boolean }) {
  return (
    <tr
      aria-selected={selected || undefined}
      className={cn(
        "border-b border-outline last:border-b-0",
        interactive && "relative hover:bg-surface-raised",
        selected && "bg-primary-subtle hover:bg-primary-subtle [&_.text-ink-muted]:text-ink-soft",
        className,
      )}
      {...props}
    />
  );
}

export function Td({ className, numeric, compact, ...props }: TdHTMLAttributes<HTMLTableCellElement> & { numeric?: boolean; compact?: boolean }) {
  return <td className={cn("px-3 align-middle", compact ? "h-10 py-1.5" : "h-11 py-2", numeric && "text-right tabular-nums", className)} {...props} />;
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Angka/uang: rata kanan dan tabular. */
  numeric?: boolean;
  /** Tampilan di bawah 768px: title = baris pertama, meta (bawaan) = baris kedua, hidden = tidak tampil. */
  mobile?: "title" | "meta" | "hidden";
  /** Kelas tambahan untuk sel di daftar kartu HP (mis. "basis-full" supaya kolom selalu di barisnya sendiri). */
  mobileClassName?: string;
  className?: string;
  headerClassName?: string;
}

export interface DataTableProps<T> {
  /** Nama tabel untuk pembaca layar dan wadah gulir (mis. "Daftar pelanggan"). */
  label: string;
  columns: readonly Column<T>[];
  rows: readonly T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Keadaan kosong (pertama kali atau hasil filter). */
  empty?: ReactNode;
  density?: "default" | "compact";
  /** Baris bisa diklik lewat STRETCHED_LINK di salah satu sel. */
  interactiveRows?: boolean;
  isSelected?: (row: T) => boolean;
  rowClassName?: (row: T) => string | undefined;
  /** Isi <tfoot> (total). */
  footer?: ReactNode;
  /** Mis. <Pagination />. */
  pagination?: ReactNode;
  maxHeight?: string;
  className?: string;
}

export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  loading,
  error,
  onRetry,
  empty,
  density = "default",
  interactiveRows,
  isSelected,
  rowClassName,
  footer,
  pagination,
  maxHeight,
  className,
}: DataTableProps<T>) {
  const narrow = useMediaQuery(BELOW_MD_QUERY);
  const stackable = columns.some((c) => c.mobile === "title");

  if (error) return <ErrorBlock error={error} onRetry={onRetry} />;
  if (loading || rows === undefined)
    return (
      <div className={className}>
        <LoadingState label={`Memuat ${label.toLowerCase()}…`} rows={5} />
      </div>
    );
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Belum ada data" />}</>;

  if (narrow && stackable) {
    const title = columns.filter((c) => c.mobile === "title");
    // Kolom tanpa setelan mobile ikut di baris kedua: data tidak boleh hilang diam-diam di HP
    const meta = columns.filter((c) => c.mobile === "meta" || c.mobile === undefined);
    return (
      <div className={className}>
        <ul aria-label={label} className="divide-y divide-outline rounded-control border border-outline bg-surface">
          {rows.map((row) => (
            <li
              key={rowKey(row)}
              className={cn("relative px-4 py-3", interactiveRows && "hover:bg-surface-raised", isSelected?.(row) && "bg-primary-subtle [&_.text-ink-muted]:text-ink-soft", rowClassName?.(row))}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm font-medium text-ink">
                {title.map((c) => (
                  <div key={c.key} className={cn("min-w-0", c.numeric && "tabular-nums", c.mobileClassName)}>
                    {c.cell(row)}
                  </div>
                ))}
              </div>
              {meta.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
                  {meta.map((c) => (
                    <span key={c.key} className={cn("min-w-0", c.numeric && "tabular-nums", c.mobileClassName)}>
                      {c.cell(row)}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {pagination}
      </div>
    );
  }

  const compact = density === "compact";
  return (
    <div className={className}>
      <TableScroll label={label} maxHeight={maxHeight}>
        <Table>
          <THead sticky={Boolean(maxHeight)}>
            <tr>
              {columns.map((c) => (
                <Th key={c.key} numeric={c.numeric} className={c.headerClassName}>
                  {c.header}
                </Th>
              ))}
            </tr>
          </THead>
          <tbody>
            {rows.map((row) => (
              <Tr key={rowKey(row)} interactive={interactiveRows} selected={isSelected?.(row)} className={rowClassName?.(row)}>
                {columns.map((c) => (
                  <Td key={c.key} numeric={c.numeric} compact={compact} className={c.className}>
                    {c.cell(row)}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
          {footer && <tfoot className="border-t border-outline bg-surface-raised font-semibold">{footer}</tfoot>}
        </Table>
      </TableScroll>
      {pagination}
    </div>
  );
}
