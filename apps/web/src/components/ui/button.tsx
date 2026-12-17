/**
 * Tombol kit. Bentuk pill = bertindak (R-11): primary, outline, secondary, danger berbentuk pill;
 * ghost dan ikon memakai persegi 8px. Tinggi 44px; "sm" 36px di pointer halus dan 44px di layar sentuh (R-03).
 */
import { Loader2 } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type MouseEvent } from "react";
import { cn } from "../../lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "sm" | "md" | "icon";

const BASE =
  "relative inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap font-semibold transition-colors select-none disabled:opacity-50 aria-disabled:opacity-50";

const VARIANTS: Record<ButtonVariant, string> = {
  // #0071E3 + putih 4,70:1; hover #0062C4 5,93:1; ditekan #0057AE 7,06:1 (A1)
  primary: "bg-primary-strong text-on-primary not-disabled:hover:bg-primary-hover not-disabled:active:bg-primary-active",
  // DESIGN button-outline: putih + bayangan terangkat, tanpa garis tepi
  outline: "bg-surface text-ink shadow-raised not-disabled:hover:bg-surface-raised not-disabled:active:bg-surface-sunken",
  secondary: "bg-surface-sunken text-ink not-disabled:hover:bg-outline not-disabled:active:bg-surface-pressed",
  // Teks redup di atas isian hover hanya 4,39:1, jadi saat hover teks berubah menjadi ink
  ghost: "text-ink-muted not-disabled:hover:bg-surface-sunken not-disabled:hover:text-ink not-disabled:active:bg-outline",
  danger: "bg-danger text-on-primary not-disabled:hover:bg-danger-strong not-disabled:active:bg-danger-deep",
};

const SIZES: Record<ButtonSize, string> = {
  md: "h-11 rounded-pill px-6 text-base tracking-[-0.01em]",
  sm: "h-9 rounded-pill px-4 text-sm font-medium pointer-coarse:h-11",
  icon: "size-9 rounded-chip p-0 pointer-coarse:size-11",
};

/** Ghost selalu persegi 8px dan 14/500 (DESIGN button-ghost), apa pun ukurannya. */
const GHOST_SHAPE: Partial<Record<ButtonSize, string>> = {
  md: "rounded-chip px-3 text-sm font-medium tracking-normal",
  sm: "rounded-chip px-3",
};

/** Kelas tombol, juga untuk <Link>/<a> yang tampil seperti tombol (jangan menaruh <button> di dalam <a>). */
export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md", className?: string): string {
  return cn(BASE, VARIANTS[variant], SIZES[size], variant === "ghost" && GHOST_SHAPE[size], className);
}

interface BaseButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** Sedang memproses: pemutar tampil, lebar tetap, tombol tetap bisa difokus (aria-disabled) tetapi tidak bisa ditekan. */
  loading?: boolean;
}

/** Tombol ikon wajib punya nama yang bisa dibaca (aria-label); ikon di dalamnya aria-hidden. */
export type ButtonProps = BaseButtonProps & ({ size?: "sm" | "md" } | { size: "icon"; "aria-label": string });

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", loading, disabled, className, children, type = "button", onClick, ...props },
  ref,
) {
  function handleClick(e: MouseEvent<HTMLButtonElement>) {
    // Saat memuat, klik (termasuk Enter yang mengirim form) diabaikan supaya tidak terkirim dua kali
    if (loading) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  }
  return (
    <button
      ref={ref}
      type={type}
      {...props}
      disabled={disabled}
      aria-disabled={loading ? true : props["aria-disabled"]}
      aria-busy={loading || undefined}
      className={buttonClass(variant, size, className)}
      onClick={handleClick}
    >
      {loading ? (
        <>
          <span className="inline-flex items-center gap-[inherit] opacity-0">{children}</span>
          <span className="absolute inset-0 inline-flex items-center justify-center">
            <Loader2 className="size-4 animate-spin" aria-hidden />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
});

/** Pemutar memuat. Bawaan berperan role="status" bernama "Memuat"; `decorative` bila induknya sudah mengumumkan. */
export function Spinner({ className, label = "Memuat", decorative }: { className?: string; label?: string; decorative?: boolean }) {
  return decorative ? (
    <Loader2 className={cn("size-5 animate-spin text-ink-muted", className)} aria-hidden />
  ) : (
    <Loader2 role="status" className={cn("size-5 animate-spin text-ink-muted", className)} aria-label={label} />
  );
}
