import { normalizeMsisdn, waMeLink } from "@omvi/core";

/** Tujuan navigasi lapangan sebuah WO (murni). */

export interface Point {
  lat: number;
  lng: number;
}

const isPoint = (v: unknown): v is Point =>
  typeof v === "object" && v !== null && typeof (v as Point).lat === "number" && typeof (v as Point).lng === "number" && Number.isFinite((v as Point).lat) && Number.isFinite((v as Point).lng);

/**
 * Titik tujuan: lokasi pelanggan, lalu lokasi rencana di payload (RK/ODP: plannedLocation; buka area: location;
 * pindah alamat: newLocation, lebih diutamakan daripada lokasi lama pelanggan).
 */
export function navigationTarget(wo: { type: string; payload: Record<string, unknown>; customer: { location: Point | null } | null }): Point | null {
  const p = wo.payload;
  if (wo.type === "relocate" && isPoint(p.newLocation)) return p.newLocation;
  if (wo.customer && isPoint(wo.customer.location)) return wo.customer.location;
  for (const k of ["plannedLocation", "location", "newLocation"]) if (isPoint(p[k])) return p[k];
  return null;
}

/** Link Google Maps mode navigasi (aplikasi peta di HP menanganinya). */
export function mapsNavigationUrl(p: Point): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${p.lat.toFixed(7)},${p.lng.toFixed(7)}&travelmode=driving`;
}

/** Link panggilan telepon (tel:) dari nomor pelanggan; null bila nomor tidak valid. */
export function telUrl(phone: string | null | undefined): string | null {
  const n = normalizeMsisdn(phone);
  return n ? `tel:+${n}` : null;
}

/** Link WhatsApp (wa.me) ke pelanggan; null bila nomor tidak valid. */
export function whatsappUrl(phone: string | null | undefined): string | null {
  const n = normalizeMsisdn(phone);
  return n ? waMeLink(n) : null;
}
