/**
 * SegmentedControl: pilihan tunggal sebagai deretan TOMBOL dengan aria-pressed (bukan radio): E2E kasir
 * mengklik tombol "Tunai" (spec 03). Jalur kaca berbentuk pill; segmen terpilih putih buram, ink 600,
 * bayangan terangkat. Terpilih ditandai bentuk + ketebalan + aria-pressed, bukan warna saja.
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { GlassSurface } from "./glass";

export interface SegmentOption<V extends string> {
  value: V;
  label: ReactNode;
  disabled?: boolean;
}

export function SegmentedControl<V extends string>({
  options,
  value,
  onChange,
  label,
  className,
  size = "md",
}: {
  options: readonly SegmentOption<V>[];
  value: V | null;
  onChange: (value: V) => void;
  /** Nama kelompok untuk pembaca layar (mis. "Metode pembayaran"). */
  label: string;
  className?: string;
  size?: "sm" | "md";
}) {
  return (
    <GlassSurface variant="track" role="group" aria-label={label} className={cn("inline-flex max-w-full flex-wrap gap-1 rounded-pill border border-outline p-1", className)}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={selected}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              // min-w-11: label satu angka (periode 1, 2, 3, 6) tetap 44x44 di layar sentuh (R-03)
              "inline-flex items-center justify-center gap-1.5 rounded-pill px-4 whitespace-nowrap transition-colors disabled:opacity-50 pointer-coarse:min-w-11",
              size === "md" ? "h-10 text-sm pointer-coarse:h-11 pointer-coarse:text-base" : "h-8 text-sm pointer-coarse:h-11",
              selected ? "bg-surface font-semibold text-ink shadow-raised" : "font-medium text-ink-soft not-disabled:hover:bg-surface/70 not-disabled:hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </GlassSurface>
  );
}
