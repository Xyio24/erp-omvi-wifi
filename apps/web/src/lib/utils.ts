import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDbm(v: number | null | undefined): string {
  return v === null || v === undefined ? "–" : `${v.toFixed(2)} dBm`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("id-ID").format(n);
}

/** Warna & label status layanan (sama dengan legenda peta). */
export const STATUS_META: Record<string, { label: string; color: string }> = {
  active: { label: "Aktif", color: "#16a34a" },
  isolated: { label: "Isolir", color: "#dc2626" },
  pending_install: { label: "Menunggu pasang", color: "#d97706" },
  suspended: { label: "Ditangguhkan", color: "#9333ea" },
  terminated: { label: "Berhenti", color: "#64748b" },
  fasum: { label: "Fasum", color: "#2563eb" },
  none: { label: "Tanpa layanan", color: "#64748b" },
};

export function subscriptionColor(status: string, isFasum: boolean): string {
  if (isFasum && status !== "terminated") return STATUS_META.fasum!.color;
  return (STATUS_META[status] ?? STATUS_META.none!).color;
}
