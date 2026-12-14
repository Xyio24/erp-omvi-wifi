/**
 * Parameter URL halaman peta:
 * - /map?lat=..&lng=..&radius=..&odp=.. : fokus ke sebuah titik (mis. rumah calon pelanggan dari
 *   menu Lead), gambar lingkaran radius coverage, dan sorot ODP;
 * - /map?customer=<uuid> : fokus ke rumah pelanggan (tombol "Lihat di peta jaringan" di profil).
 * Dipisah dari routes/map.tsx supaya router tidak ikut memuat MapLibre.
 */
import { isInIndonesia } from "@omvi/core";

export interface MapSearch {
  lat?: number;
  lng?: number;
  /** Radius lingkaran coverage (meter). */
  radius?: number;
  /** ID ODP yang ikut ditampilkan dalam bingkai peta. */
  odp?: string;
  /** ID pelanggan yang rumahnya difokuskan (popup terbuka). */
  customer?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validasi search param peta; nilai tidak sah dibuang (titik wajib lengkap & di Indonesia). */
export function parseMapSearch(s: Record<string, unknown>): MapSearch {
  const customer = typeof s.customer === "string" && UUID.test(s.customer) ? { customer: s.customer } : {};
  const lat = Number(s.lat);
  const lng = Number(s.lng);
  if (s.lat === undefined || s.lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng) || !isInIndonesia({ lat, lng })) {
    return customer;
  }
  const out: MapSearch = { ...customer, lat, lng };
  const radius = Number(s.radius);
  if (Number.isFinite(radius) && radius >= 1 && radius <= 50_000) out.radius = Math.round(radius);
  if (typeof s.odp === "string" && UUID.test(s.odp)) out.odp = s.odp;
  return out;
}
