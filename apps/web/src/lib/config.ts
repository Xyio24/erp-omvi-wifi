import { DEFAULT_REFERENCE, parseCoordinate, type LatLng } from "@omvi/core";

/**
 * Pusat peta & titik referensi Plus Code pendek, diatur per instalasi lewat
 * VITE_MAP_CENTER="lat,lng" di .env (root repo). Tidak ditulis di kode supaya
 * lokasi jaringan tidak ikut ter-publish.
 */
function readMapCenter(): LatLng {
  const parsed = parseCoordinate(import.meta.env.VITE_MAP_CENTER as string | undefined);
  return parsed && parsed.source === "decimal" && parsed.inIndonesia ? { lat: parsed.lat, lng: parsed.lng } : DEFAULT_REFERENCE;
}

export const MAP_CENTER: LatLng = readMapCenter();
