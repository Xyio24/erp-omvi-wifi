/**
 * Bilah kaca lengket: StickyActionBar (aksi form/kasir di bawah, isi bergulir di belakangnya) dan FilterBar
 * (pencarian berlabel 44px, chip filter dengan aria-pressed, jumlah hasil, "Hapus filter"). Di HP filter
 * diringkas menjadi tombol "Filter (n)" yang membuka lembar bawah; hanya satu versi yang dirender.
 */
import { Search, SlidersHorizontal } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { MOBILE_QUERY, useMediaQuery } from "../../lib/use-media-query";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { Input } from "./form";
import { GlassSurface } from "./glass";

export function StickyActionBar({
  children,
  summary,
  position = "bottom",
  className,
}: {
  children: ReactNode;
  /** Ringkasan di kiri (mis. "Total Rp 120.000"). */
  summary?: ReactNode;
  position?: "bottom" | "top";
  className?: string;
}) {
  return (
    <GlassSurface
      variant="bar"
      className={cn(
        "sticky z-20 flex flex-wrap items-center justify-between gap-3 border-outline px-4 py-3",
        position === "bottom" ? "bottom-0 border-t pb-[max(0.75rem,env(safe-area-inset-bottom))]" : "top-14 border-b",
        className,
      )}
    >
      {summary !== undefined && <div className="min-w-0 text-sm text-ink">{summary}</div>}
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:w-full max-sm:[&>*]:flex-1">{children}</div>
    </GlassSurface>
  );
}

export interface FilterChip {
  key: string;
  label: string;
  pressed: boolean;
  onToggle: () => void;
}

export interface FilterBarProps {
  search?: { label: string; value: string; onChange: (value: string) => void; placeholder?: string };
  chips?: readonly FilterChip[];
  /** Kontrol filter lain (Select berlabel, dsb.). */
  filters?: ReactNode;
  /** Jumlah filter aktif (untuk tombol "Filter (n)" di HP). */
  activeCount?: number;
  /** Mis. "312 pelanggan". */
  resultCount?: ReactNode;
  onClear?: () => void;
  sticky?: boolean;
  className?: string;
}

function ChipRow({ chips }: { chips: readonly FilterChip[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          aria-pressed={c.pressed}
          onClick={c.onToggle}
          className={cn(
            "inline-flex h-9 items-center rounded-pill px-3.5 text-sm transition-colors pointer-coarse:h-11",
            c.pressed ? "bg-surface font-semibold text-ink shadow-raised ring-1 ring-primary" : "bg-surface-sunken font-medium text-ink hover:bg-outline",
          )}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

export function FilterBar({ search, chips, filters, activeCount = 0, resultCount, onClear, sticky, className }: FilterBarProps) {
  const mobile = useMediaQuery(MOBILE_QUERY);
  const [sheet, setSheet] = useState(false);
  const searchId = useId();
  const hasFilters = Boolean(filters) || Boolean(chips?.length);

  // Label terlihat (R-39: placeholder bukan pengganti label) di atas kolom, gaya sama dengan Field. Lebar minimum 14rem:
  // baris membungkus lebih dulu, kolom cari tidak pernah mengecil sampai placeholder terpotong atau menimpa filter.
  const searchField = search && (
    <div className="min-w-[min(100%,14rem)] flex-1 space-y-1.5 sm:max-w-sm">
      <label htmlFor={searchId} className="block text-sm font-medium text-ink">
        {search.label}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-soft" aria-hidden />
        <Input id={searchId} type="search" value={search.value} placeholder={search.placeholder} onChange={(e) => search.onChange(e.target.value)} className="pl-9" />
      </div>
    </div>
  );

  return (
    <GlassSurface variant="bar" className={cn("mb-4 rounded-control border border-outline p-3", sticky && "sticky top-14 z-20", className)}>
      <div className="flex flex-wrap items-end gap-3">
        {searchField}
        {hasFilters &&
          (mobile ? (
            <Button variant="outline" size="sm" onClick={() => setSheet(true)}>
              <SlidersHorizontal className="size-4" aria-hidden /> {activeCount > 0 ? `Filter (${activeCount})` : "Filter"}
            </Button>
          ) : (
            filters && <div className="flex flex-wrap items-end gap-3">{filters}</div>
          ))}
        {(resultCount !== undefined || (onClear && activeCount > 0)) && (
          <div className="ml-auto flex min-h-11 items-center gap-3 text-sm text-ink-soft">
            {resultCount !== undefined && <span className="tabular-nums">{resultCount}</span>}
            {onClear && activeCount > 0 && (
              <Button variant="ghost" size="sm" onClick={onClear} className="text-ink-soft">
                Hapus filter
              </Button>
            )}
          </div>
        )}
      </div>
      {!mobile && chips && chips.length > 0 && (
        <div className="mt-3">
          <ChipRow chips={chips} />
        </div>
      )}
      {mobile && hasFilters && (
        <Dialog
          open={sheet}
          onClose={() => setSheet(false)}
          title="Filter"
          dismissOnBackdrop
          footer={
            <>
              {onClear && (
                <Button variant="outline" onClick={onClear}>
                  Hapus filter
                </Button>
              )}
              <Button onClick={() => setSheet(false)}>Tampilkan hasil</Button>
            </>
          }
        >
          <div className="space-y-4">
            {chips && chips.length > 0 && <ChipRow chips={chips} />}
            {filters}
          </div>
        </Dialog>
      )}
    </GlassSurface>
  );
}
