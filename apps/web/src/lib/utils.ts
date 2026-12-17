import { BUSINESS_TIMEZONE, formatDateId, isLocalDate } from "@omvi/core";
import { MAP_PAINT } from "./palette";
import { FASUM_TAG, SERVICE_STATUS } from "./status";

export { cn } from "./cn";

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

/**
 * Adapter tipis untuk kode lama (peta, grid topologi): label dari lib/status.ts dan warna tanda peta dari
 * lib/palette.ts (MAP_PAINT). Kode baru memakai SERVICE_STATUS + StatusTag; warna jangan berdiri sendiri.
 */
export const STATUS_META: Record<string, { label: string; color: string }> = {
  active: { label: SERVICE_STATUS.active!.label, color: MAP_PAINT.customerActive },
  isolated: { label: SERVICE_STATUS.isolated!.label, color: MAP_PAINT.customerIsolated },
  pending_install: { label: SERVICE_STATUS.pending_install!.label, color: MAP_PAINT.customerPending },
  suspended: { label: SERVICE_STATUS.suspended!.label, color: MAP_PAINT.customerSuspended },
  terminated: { label: SERVICE_STATUS.terminated!.label, color: MAP_PAINT.customerTerminated },
  fasum: { label: FASUM_TAG.label, color: MAP_PAINT.customerActive },
  none: { label: SERVICE_STATUS.none!.label, color: MAP_PAINT.customerTerminated },
};

export function subscriptionColor(status: string, isFasum: boolean): string {
  if (isFasum && status !== "terminated") return STATUS_META.fasum!.color;
  return (STATUS_META[status] ?? STATUS_META.none!).color;
}
