/**
 * Keadaan tampilan data (R-27): kosong, memuat, galat, tanpa akses. Setiap tampilan data memakai salah satunya.
 * Aturan: ErrorState (role="alert") hanya di dalam isi halaman; elemen kerangka aplikasi tidak pernah
 * memakai role="alert" (spec 12 menghitung 0). Teks memuat memakai role="status".
 */
import { type ReactNode, type SelectHTMLAttributes } from "react";
import { errorMessage, isForbidden } from "../../lib/api";
import { cn } from "../../lib/cn";
import { usePageTitle } from "../../lib/page-title";
import { Button, Spinner } from "./button";
import { Select } from "./form";
import { StatusGlyph } from "./status-tag";

// ---------------------------------------------------------------------------
// Kosong
// ---------------------------------------------------------------------------

export interface EmptyStateProps {
  /** Ikon hanya bila membantu mengenali isi (R-04); bawaan tanpa ikon. */
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  /** Satu aksi nyata, mis. tombol "Tambah pelanggan" (keadaan pertama kali). */
  action?: ReactNode;
  /** Keadaan hasil filter: tampilkan tombol "Hapus filter". */
  onClearFilter?: () => void;
  className?: string;
  /**
   * Dipakai sebagai isi satu halaman penuh tanpa PageHeader (mis. "Lead tidak ditemukan"): judulnya menjadi h1
   * halaman dan judul tab, bukan judul daftar induknya (R-39: satu h1 dan judul unik per dokumen).
   */
  page?: boolean;
}

export function EmptyState({ icon, title, children, action, onClearFilter, className, page }: EmptyStateProps) {
  usePageTitle(page && typeof title === "string" ? title : undefined);
  const Title = page ? "h1" : "p";
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 rounded-control border border-dashed border-outline-strong bg-surface px-6 py-12 text-center", className)}>
      {icon && (
        <div className="text-ink-muted" aria-hidden>
          {icon}
        </div>
      )}
      <Title className="text-base font-semibold text-ink">{title}</Title>
      {children && <div className="max-w-md text-sm text-ink-muted">{children}</div>}
      {(action || onClearFilter) && (
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {onClearFilter && (
            <Button size="sm" variant="outline" onClick={onClearFilter}>
              Hapus filter
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}

/** Keadaan kosong karena filter: judul baku "Tidak ada hasil untuk filter ini". */
export function FilteredEmptyState({ onClearFilter, className }: { onClearFilter: () => void; className?: string }) {
  return <EmptyState title="Tidak ada hasil untuk filter ini" onClearFilter={onClearFilter} className={className} />;
}

// ---------------------------------------------------------------------------
// Memuat
// ---------------------------------------------------------------------------

export function LoadingState({ label = "Memuat data…", rows = 0, className }: { label?: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cn("py-10", rows > 0 && "py-4", className)}>
      <p className="flex items-center justify-center gap-2 text-sm text-ink-muted">
        <Spinner decorative /> {label}
      </p>
      {rows > 0 && (
        <div className="mt-4 space-y-2" aria-hidden>
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="h-11 animate-pulse rounded-chip bg-surface-sunken" />
          ))}
        </div>
      )}
    </div>
  );
}

/** Nama lama: tetap dipakai di banyak halaman. */
export function LoadingBlock({ label = "Memuat data…" }: { label?: string }) {
  return <LoadingState label={label} className="py-16" />;
}

// ---------------------------------------------------------------------------
// Galat dan tanpa akses
// ---------------------------------------------------------------------------

export function ErrorState({
  title = "Gagal memuat data",
  error,
  message,
  onRetry,
  className,
}: {
  title?: ReactNode;
  error?: unknown;
  message?: ReactNode;
  onRetry?: () => void;
  className?: string;
}) {
  const text = message ?? (error instanceof Error ? errorMessage(error) : error === undefined ? null : "Terjadi kesalahan");
  return (
    <div role="alert" className={cn("rounded-control bg-danger-tint px-5 py-4 text-sm text-ink", className)}>
      <p className="flex items-center gap-2 font-semibold text-danger-strong">
        <StatusGlyph shape="square" className="text-danger-strong" /> {title}
      </p>
      {text && <p className="mt-1">{text}</p>}
      {onRetry && (
        <Button size="sm" variant="outline" className="mt-3" onClick={onRetry}>
          Coba lagi
        </Button>
      )}
    </div>
  );
}

export const FORBIDDEN_TITLE = "Anda tidak punya akses ke halaman ini";

/** `page`: dipakai sebagai isi satu halaman penuh (tanpa PageHeader), jadi judulnya menjadi h1 halaman (R-39). */
export function ForbiddenState({ message, className, page }: { message?: ReactNode; className?: string; page?: boolean }) {
  const Title = page ? "h1" : "p";
  return (
    <div className={cn("rounded-control bg-surface-raised px-5 py-4 text-sm text-ink", className)}>
      <Title className="flex items-center gap-2 font-semibold">
        <StatusGlyph shape="lock" className="text-mark-neutral" /> {FORBIDDEN_TITLE}
      </Title>
      {message && <p className="mt-1 text-ink-soft">{message}</p>}
      <p className="mt-1 text-ink-soft">Minta pemilik atau super admin menambahkan peran yang sesuai bila Anda memerlukannya.</p>
    </div>
  );
}

/** Nama lama: galat umum dengan "Coba lagi", atau ForbiddenState bila 403 (mengulang tidak akan berubah). */
export function ErrorBlock({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (isForbidden(error)) return <ForbiddenState message={errorMessage(error)} />;
  return <ErrorState error={error instanceof Error ? error : undefined} message={error instanceof Error ? undefined : "Gagal memuat data"} onRetry={onRetry} />;
}

// ---------------------------------------------------------------------------
// QueryState: memuat, galat (dengan ulang), kosong, lalu isi
// ---------------------------------------------------------------------------

/** Bentuk minimal hasil useQuery (TanStack Query) yang dibutuhkan; tanpa impor supaya paket publik tetap kecil. */
export interface QueryLike<T> {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  isError: boolean;
  refetch: () => unknown;
}

export function QueryState<T>({
  query,
  isEmpty,
  empty,
  loading,
  children,
}: {
  query: QueryLike<T>;
  /** Bawaan: array kosong dianggap kosong. */
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <>{loading ?? <LoadingState />}</>;
  if (query.isError || query.data === undefined) return <ErrorBlock error={query.error} onRetry={() => void query.refetch()} />;
  const blank = isEmpty ? isEmpty(query.data) : Array.isArray(query.data) && query.data.length === 0;
  if (blank && empty !== undefined) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

// ---------------------------------------------------------------------------
// QuerySelect: <select> yang pilihannya dari query (tidak lagi gagal diam-diam)
// ---------------------------------------------------------------------------

export interface QuerySelectProps<T> extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "children"> {
  query: QueryLike<T[]>;
  /** Pilihan kosong pertama, mis. "Pilih area". */
  placeholder: string;
  optionValue: (item: T) => string;
  optionLabel: (item: T) => string;
  /** Teks bila data kosong, mis. "Belum ada area". */
  emptyLabel?: string;
  controlSize?: "sm" | "md";
}

export function QuerySelect<T>({ query, placeholder, optionValue, optionLabel, emptyLabel = "Belum ada pilihan", controlSize, disabled, className, ...props }: QuerySelectProps<T>) {
  const items = query.data ?? [];
  const loading = query.isPending;
  const failed = query.isError;
  return (
    <div className={cn("space-y-1", className)}>
      <Select {...props} controlSize={controlSize} disabled={disabled || loading || failed || items.length === 0} aria-busy={loading || undefined}>
        <option value="">{loading ? "Memuat pilihan…" : failed ? "Pilihan gagal dimuat" : items.length === 0 ? emptyLabel : placeholder}</option>
        {items.map((item) => (
          <option key={optionValue(item)} value={optionValue(item)}>
            {optionLabel(item)}
          </option>
        ))}
      </Select>
      {failed && (
        // contain inline-size: teks galat tidak ikut menentukan lebar kolom (kolom filter bergaya auto-width melebar dan
        // baris filter membungkus ulang, CLS lab 0.047 sampai 0.294 di /customers saat galat; gerbang v2a V2A-CLS-03)
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger [contain:inline-size]">
          <StatusGlyph shape="square" /> {errorMessage(query.error)}
          <button
            type="button"
            className="font-semibold text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11"
            onClick={() => void query.refetch()}
          >
            Coba lagi
          </button>
        </p>
      )}
    </div>
  );
}
