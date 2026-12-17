/**
 * Card dan Panel (lapisan isi, selalu padat, tidak pernah kaca). Card: putih, tepi 1px #E5E7EB, radius 12,
 * tanpa bayangan (R-12: bayangan hanya untuk benda melayang). Jangan menaruh Card di dalam Card; untuk
 * pengelompokan di dalam isi pakai Panel (tonal #F8F9FA tanpa tepi).
 */
import type { ElementType, HTMLAttributes } from "react";
import { cn } from "../../lib/cn";

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-control border border-outline bg-surface", className)} {...props} />;
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-start justify-between gap-3 border-b border-outline px-5 py-4", className)} {...props} />;
}

/** Judul kartu: h2 secara bawaan (di bawah h1 halaman, tanpa melompati tingkat). `as` untuk kartu bersarang di bawah h2 lain. */
export function CardTitle({ className, as: Tag = "h2", ...props }: HTMLAttributes<HTMLHeadingElement> & { as?: "h2" | "h3" | "h4" | "p" }) {
  return <Tag className={cn("text-base font-semibold text-ink", className)} {...props} />;
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 py-4", className)} {...props} />;
}

/** Wilayah tonal di dalam isi (rail fakta, lajur kanban, kelompok): pengganti kartu di dalam kartu. */
export function Panel({ className, as: Tag = "div", ...props }: HTMLAttributes<HTMLElement> & { as?: ElementType }) {
  return <Tag className={cn("rounded-control bg-surface-raised p-4", className)} {...props} />;
}
