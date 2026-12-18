/**
 * Tag status (glyph + teks + warna), Badge lama, dan CountBadge. Glyph adalah SVG inline aria-hidden, bukan
 * karakter teks, supaya pencocokan teks persis di E2E (mis. getByText("Aktif", { exact: true })) tetap utuh.
 * Tag selalu buram (tint padat), jadi sah di atas kaca.
 */
import type { HTMLAttributes } from "react";
import { cn } from "../../lib/cn";
import { FAMILY_CLASSES, glyphOf, resolveStatus, type StatusFamily, type StatusGlyph as GlyphShape, type StatusMeta } from "../../lib/status";

export function StatusGlyph({ shape, className }: { shape: GlyphShape; className?: string }) {
  const common = { "aria-hidden": true, focusable: false, viewBox: "0 0 12 12", className: cn("size-2.5 shrink-0", className) } as const;
  switch (shape) {
    case "dot":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4.5" fill="currentColor" />
        </svg>
      );
    case "triangle":
      return (
        <svg {...common}>
          <path d="M6 1 11.5 11H.5Z" fill="currentColor" />
        </svg>
      );
    case "square":
      return (
        <svg {...common}>
          <rect x="1.5" y="1.5" width="9" height="9" rx="1" fill="currentColor" />
        </svg>
      );
    case "ring":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="1.5" y="5" width="9" height="6.5" rx="1.25" fill="currentColor" />
          <path d="M3.75 5V3.75a2.25 2.25 0 0 1 4.5 0V5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6 3.25V6l1.9 1.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case "info":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="5.5" fill="currentColor" />
          <path d="M6 5.25v3.5M6 3.3v.01" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
  }
}

export interface StatusTagProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  /** Status langsung... */
  meta?: StatusMeta;
  /** ...atau peta domain + kunci (mis. map={WO_STATUS} value={wo.status}). */
  map?: Readonly<Record<string, StatusMeta>>;
  value?: string | null;
  /** Ganti label tanpa mengganti keluarga (mis. "Lewat jatuh tempo 3 hari"). */
  label?: string;
  size?: "sm" | "md";
  /** Isian padat: hanya untuk alarm kritis dan penghitung peringatan. */
  solid?: boolean;
}

export function StatusTag({ meta, map, value, label, size = "sm", solid, className, ...props }: StatusTagProps) {
  const m = meta ?? resolveStatus(map ?? {}, value);
  const fam = FAMILY_CLASSES[m.family];
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-chip font-medium whitespace-nowrap",
        size === "sm" ? "px-2 py-0.5 text-xs" : "px-2.5 py-1 text-sm",
        solid ? fam.solid : fam.tag,
        className,
      )}
      {...props}
    >
      <StatusGlyph shape={glyphOf(m)} />
      <span className="truncate">{label ?? m.label}</span>
    </span>
  );
}

/** Teks status di atas putih (tanpa tint), tetap dengan glyph. */
export function StatusText({ meta, className }: { meta: StatusMeta; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm font-medium", FAMILY_CLASSES[meta.family].text, className)}>
      <StatusGlyph shape={glyphOf(meta)} />
      {meta.label}
    </span>
  );
}

/**
 * Label pendek tanpa glyph untuk hal yang bukan status (Bawaan, Internal, Opsional). Status selalu lewat StatusTag
 * (glyph + teks + warna). Nada lama dipetakan ke keluarga: slate = netral, green = sukses, red = bahaya,
 * amber = peringatan, blue = info. Nada purple dan brand dihapus di 7b Finalize (ungu dan biru bukan status).
 */
export type BadgeTone = "slate" | "green" | "red" | "amber" | "blue";
const BADGE_FAMILY: Record<BadgeTone, StatusFamily> = {
  slate: "neutral",
  green: "success",
  red: "danger",
  amber: "warning",
  blue: "info",
};

export function Badge({ tone = "slate", className, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-chip px-2 py-0.5 text-xs font-medium", FAMILY_CLASSES[BADGE_FAMILY[tone]].tag, className)}
      {...props}
    />
  );
}

/**
 * Penghitung (menu samping, tab). Netral: ink di atas #F3F4F6 (16,12:1); peringatan: putih di atas #B91C1C (6,47:1).
 * Angkanya bagian dari nama aksesibel ("Tiket 3"); arti tambahan lewat aria-describedby di pemanggil.
 */
export function CountBadge({ count, tone = "neutral", max = 99, className, ...props }: Omit<HTMLAttributes<HTMLSpanElement>, "children"> & { count: number; tone?: "neutral" | "alert"; max?: number }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-chip px-1.5 text-xs font-semibold tabular-nums",
        tone === "alert" ? "bg-danger-strong text-on-primary" : "bg-surface-sunken text-ink",
        className,
      )}
      {...props}
    >
      {count > max ? `${max}+` : count}
    </span>
  );
}
