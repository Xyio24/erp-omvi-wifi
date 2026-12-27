/** Titik pusat peta dari teks "lat,lng" (VITE_MAP_CENTER). Hanya koordinat desimal di Indonesia yang dipakai. */
import { parseCoordinate, type LatLng } from "@omvi/core";

export function mapCenterFromString(value: string | null | undefined): LatLng | null {
  const p = parseCoordinate(value ?? undefined);
  return p && p.source === "decimal" && p.inIndonesia ? { lat: p.lat, lng: p.lng } : null;
}
