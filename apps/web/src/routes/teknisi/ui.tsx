/**
 * Potongan UI khusus layar HP teknisi: tombol besar, kartu bagian, kotak pemberitahuan.
 * Dial PWA: ENERGY 1 / RHYTHM 1 / MOTION 1 (rencana redesain bagian 1). Target sentuh 48px, teks 16px (Q1a).
 * Bentuk pil = bertindak, persegi 18px = membaca (R-11). Hanya token semantik (docs/design-system.md).
 */
import { CircleCheck, Info, RotateCcw, TriangleAlert, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { StatusGlyph } from "../../components/ui";
import { useGlassPref, type GlassRenderer } from "../../lib/glass-pref";
import { cn } from "../../lib/utils";

/**
 * Area sentuh besar (min. 48px) untuk tombol & tautan aksi. Tanpa `pointer-events-none` saat nonaktif supaya
 * kursor not-allowed tetap tampil (R-39); tanpa efek skala saat ditekan (MOTION 1, gerak dikurangi).
 */
export const BIG_BUTTON =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-pill px-5 text-base font-semibold transition-colors select-none disabled:opacity-50 aria-disabled:opacity-50";
/** Satu aksi utama per layar: #0071E3 + putih 4,70:1; hover 5,93:1; ditekan 7,06:1 (owner A1). */
export const BIG_PRIMARY = cn(BIG_BUTTON, "bg-primary-strong text-on-primary not-disabled:hover:bg-primary-hover not-disabled:active:bg-primary-active");
/**
 * Tombol putih (DESIGN button-outline) dengan garis tipis tambahan: di kartu putih di bawah terik matahari
 * bayangan saja tidak cukup menandai batas tombol.
 */
export const BIG_OUTLINE = cn(
  BIG_BUTTON,
  "bg-surface text-ink shadow-raised ring-1 ring-outline not-disabled:hover:bg-surface-raised not-disabled:active:bg-surface-sunken",
);
export const BIG_DANGER = cn(BIG_BUTTON, "bg-danger text-on-primary not-disabled:hover:bg-danger-strong not-disabled:active:bg-danger-deep");
export const BIG_INPUT = "h-12 text-base";

/** Nada pemberitahuan: teks selalu ink di atas tint (≥ 16:1), ikon berwarna hanya penanda. */
const TONES = {
  info: { box: "bg-primary-subtle", icon: Info, iconClass: "text-primary-ink" },
  warn: { box: "bg-warning-tint", icon: TriangleAlert, iconClass: "text-warning-strong" },
  danger: { box: "bg-danger-tint", icon: TriangleAlert, iconClass: "text-danger-strong" },
  ok: { box: "bg-success-tint", icon: CircleCheck, iconClass: "text-success" },
  offline: { box: "bg-surface-sunken", icon: WifiOff, iconClass: "text-ink-soft" },
} as const;

export type NoticeTone = keyof typeof TONES;

export function Notice({ tone = "info", title, children, className }: { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; className?: string }) {
  const { box, icon: Icon, iconClass } = TONES[tone];
  return (
    <div role={tone === "danger" || tone === "warn" ? "alert" : "status"} className={cn("flex gap-3 rounded-control p-3 text-base text-ink", box, className)}>
      <Icon className={cn("mt-0.5 size-5 shrink-0", iconClass)} aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
    </div>
  );
}

/** Kartu bagian PWA: putih padat, tepi 1px, radius 18px, tanpa bayangan (kartu di alur isi). Judul kalimat biasa. */
export function Section({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-sheet border border-outline bg-surface p-4", className)}>
      {title && <h2 className="mb-3 text-base font-semibold text-ink">{title}</h2>}
      {children}
    </section>
  );
}

/**
 * Keadaan galat PWA: tampilan dan peran sama dengan ErrorState kit (role="alert", judul merah tua dengan glyph
 * persegi, tombol "Coba lagi"), tetapi tombolnya 48px karena seluruh PWA memakai target sentuh 48px.
 */
export function PwaError({ title, children, onRetry, retrying, className }: { title: ReactNode; children?: ReactNode; onRetry?: () => void; retrying?: boolean; className?: string }) {
  return (
    <div role="alert" className={cn("rounded-control bg-danger-tint p-4 text-base text-ink", className)}>
      <p className="flex items-center gap-2 font-semibold text-danger-strong">
        <StatusGlyph shape="square" /> {title}
      </p>
      {children && <div className="mt-1 leading-relaxed">{children}</div>}
      {onRetry && (
        <button type="button" onClick={onRetry} aria-disabled={retrying || undefined} className={cn(BIG_OUTLINE, "mt-3 w-full")}>
          <RotateCcw className={cn("size-5", retrying && "animate-spin")} aria-hidden /> Coba lagi
        </button>
      )}
    </div>
  );
}

/**
 * Batas renderer kaca di PWA: tanpa pilihan tersimpan selalu "Ringan" (blur saja), juga bila aplikasi dibuka
 * dari aplikasi lengkap (bawaan lib/glass-pref dihitung dari jalur saat halaman pertama dimuat).
 */
export function usePwaGlassMax(): GlassRenderer | undefined {
  const { stored } = useGlassPref();
  return stored ? undefined : "css";
}

/** Judul halaman PWA: 24px, satu per layar. */
export function PwaTitle({ children, description }: { children: ReactNode; description?: ReactNode }) {
  return (
    <div className="min-w-0">
      <h1 className="text-2xl font-semibold tracking-[-0.01em] text-ink">{children}</h1>
      {description && <p className="mt-1 text-base text-ink-muted">{description}</p>}
    </div>
  );
}
