/**
 * GlassSurface: satu-satunya jalan memakai kaca (2.8, owner A2). Hanya untuk lapisan navigasi dan kontrol
 * (sidebar, top bar, drawer, bilah tab teknisi, bilah aksi/filter lengket, bingkai dialog, menu, jalur tab
 * dan segmen, kontrol peta). Lapisan isi (kartu, tabel, form, grafik, kuitansi) TIDAK dibungkus kaca.
 *
 * Renderer (lib/glass-pref.ts): engine = refraksi dari vendor/liquidglass (Chromium, dimuat malas),
 * css = blur(16px) saturate(1.6), solid = putih padat. Tint teks minimal 80% putih supaya ink 11,05:1 dan
 * ink-soft 4,71:1 bahkan di atas latar hitam. Mesin memasang backdrop-filter pada elemen itu sendiri, jadi
 * tidak ada lapisan efek tambahan yang bisa menangkap klik atau terbaca pembaca layar.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties, type DialogHTMLAttributes, type HTMLAttributes } from "react";
import { cn } from "../../lib/cn";
import { GLASS_TINT } from "../../lib/palette";
import { useGlassPref, type GlassRenderer } from "../../lib/glass-pref";
import type { GlassOptics } from "../../vendor/liquidglass/liquid-glass.js";

export type GlassVariant = "bar" | "panel" | "frame" | "track";

/** Optik per jenis permukaan: tepi tipis supaya teks di bawahnya tetap terbaca; tanpa chroma (tint putih). */
const OPTICS: Record<GlassVariant, GlassOptics> = {
  bar: { refraction: 14, bezel: 0.5, curvature: 4, blur: 2, specular: 0.35, specularWidth: 1.5, chroma: 0 },
  panel: { refraction: 18, bezel: 0.3, curvature: 4, blur: 2, specular: 0.45, specularWidth: 2, chroma: 0 },
  frame: { refraction: 16, bezel: 0.25, curvature: 4, blur: 3, specular: 0.4, specularWidth: 2, chroma: 0 },
  track: { refraction: 8, bezel: 0.6, curvature: 3, blur: 1, specular: 0.5, specularWidth: 1.5, chroma: 0 },
};

const CSS_FALLBACK = "blur(16px) saturate(1.6)";

type GlassTag = "div" | "nav" | "header" | "footer" | "aside" | "section" | "span" | "dialog" | "ul";

export interface GlassSurfaceProps extends HTMLAttributes<HTMLElement>, Pick<DialogHTMLAttributes<HTMLElement>, "onClose" | "onCancel"> {
  as?: GlassTag;
  variant?: GlassVariant;
  /** Opasitas tint putih 0..1. Bawaan 0,80 (berteks); 0,50 hanya untuk tepi tanpa teks. */
  tint?: number;
  /** Batas atas renderer untuk permukaan ini (mis. "solid" untuk popover yang dibuka dari bilah kaca). */
  max?: GlassRenderer;
}

const RANK: Record<GlassRenderer, number> = { solid: 0, css: 1, engine: 2 };

export const GlassSurface = forwardRef<HTMLElement, GlassSurfaceProps>(function GlassSurface(
  { as: Tag = "div", variant = "panel", tint = GLASS_TINT.text, max, className, style, children, ...props },
  ref,
) {
  const el = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => el.current as HTMLElement);
  const { renderer: preferred } = useGlassPref();
  const renderer: GlassRenderer = max && RANK[max] < RANK[preferred] ? max : preferred;

  useEffect(() => {
    const target = el.current;
    if (renderer !== "engine" || !target) return;
    let cancelled = false;
    let controller: { destroy(): void } | null = null;
    // Mesin dimuat malas: paket yang tidak pernah memakai renderer engine (halaman publik) tidak memuatnya
    import("../../vendor/liquidglass/liquid-glass.js")
      .then((lg) => {
        if (cancelled || lg.engine !== "blink") return; // selain Chromium tetap memakai blur CSS
        const radius = Number.parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
        controller = lg.createGlass(target, { ...OPTICS[variant], radius, mode: "backdrop", fit: true, fallback: CSS_FALLBACK });
      })
      .catch(() => {
        // Gagal memuat potongan mesin (mis. rilis baru): blur CSS di kelas .glass tetap berlaku
      });
    return () => {
      cancelled = true;
      controller?.destroy();
    };
  }, [renderer, variant]);

  return (
    <Tag
      ref={el as never}
      data-glass={variant}
      data-renderer={renderer}
      className={cn("glass", className)}
      style={{ ...style, "--glass-tint": tint } as CSSProperties}
      {...props}
    >
      {children}
    </Tag>
  );
});
