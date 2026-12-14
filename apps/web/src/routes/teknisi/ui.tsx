/** Potongan UI khusus layar HP teknisi: tombol besar, kartu, kotak peringatan. */
import { AlertTriangle, CircleCheck, Info, WifiOff } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

/** Area sentuh besar (min. 48 px) untuk tombol & tautan aksi. */
export const BIG_BUTTON = "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-4 text-base font-semibold transition-colors active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50";
export const BIG_PRIMARY = cn(BIG_BUTTON, "bg-brand-700 text-white shadow-sm hover:bg-brand-800");
export const BIG_OUTLINE = cn(BIG_BUTTON, "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50");
export const BIG_DANGER = cn(BIG_BUTTON, "bg-red-600 text-white hover:bg-red-700");
export const BIG_INPUT = "h-12 text-base";

const TONES = {
  info: { box: "border-blue-200 bg-blue-50 text-blue-900", icon: Info },
  warn: { box: "border-amber-200 bg-amber-50 text-amber-900", icon: AlertTriangle },
  danger: { box: "border-red-200 bg-red-50 text-red-900", icon: AlertTriangle },
  ok: { box: "border-green-200 bg-green-50 text-green-900", icon: CircleCheck },
  offline: { box: "border-slate-300 bg-slate-100 text-slate-800", icon: WifiOff },
} as const;

export function Notice({ tone = "info", title, children, className }: { tone?: keyof typeof TONES; title?: ReactNode; children?: ReactNode; className?: string }) {
  const { box, icon: Icon } = TONES[tone];
  return (
    <div role={tone === "danger" || tone === "warn" ? "alert" : "status"} className={cn("flex gap-3 rounded-xl border p-3 text-sm", box, className)}>
      <Icon className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed">{children}</div>}
      </div>
    </div>
  );
}

export function Section({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-slate-200 bg-white p-4 shadow-xs", className)}>
      {title && <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>}
      {children}
    </section>
  );
}
