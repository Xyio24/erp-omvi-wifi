import { BUSINESS_TIMEZONE, formatDateId, isLocalDate } from "@omvi/core";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Tanggal tanpa jam ("2026-12-07") -> "07 Des 2026". */
export function formatDate(d: string | null | undefined): string {
  return d && isLocalDate(d) ? formatDateId(d) : "–";
}

const DATE_TIME = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: BUSINESS_TIMEZONE });

/** Timestamp ISO -> "14 Des 2026, 10.30" (WIB). */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "–" : DATE_TIME.format(d);
}

/** "6281200000001" -> "0812-0000-0001" (format tampilan nomor Indonesia). */
export function formatPhone(msisdn: string | null | undefined): string {
  if (!msisdn) return "–";
  const local = msisdn.startsWith("62") ? `0${msisdn.slice(2)}` : msisdn;
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, "$1-$2-$3");
}

export function formatDbm(v: number | null | undefined): string {
  return v === null || v === undefined ? "–" : `${v.toFixed(2)} dBm`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("id-ID").format(n);
}

const KM = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 });

/** Panjang/jarak: "850 m", "1,25 km". */
export function formatMeters(m: number | null | undefined): string {
  if (m === null || m === undefined || !Number.isFinite(m)) return "–";
  return m < 1000 ? `${formatNumber(Math.round(m))} m` : `${KM.format(m / 1000)} km`;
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
