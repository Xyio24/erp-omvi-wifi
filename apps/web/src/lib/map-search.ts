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

// ---------------------------------------------------------------------------
// Pencarian titik di peta ("Cari kode ODP/pelanggan"): jalan papan ketik menuju fitur di kanvas.
// Murni dan tanpa MapLibre (modul ini juga dimuat router).
// ---------------------------------------------------------------------------

export type MapHitKind = "customer" | "odp" | "rk" | "olt";

export interface MapSearchHit {
  id: string;
  kind: MapHitKind;
  /** Teks utama, mis. "ODP TSTM 1.1.1.1.3" atau kode pelanggan. */
  label: string;
  /** Teks kedua (nama pelanggan), bila ada. */
  detail: string | null;
  /** [lng, lat] */
  center: [number, number];
}

const KIND_PREFIX: Record<MapHitKind, string> = { customer: "", odp: "ODP ", rk: "RK ", olt: "OLT " };
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Cari OLT, RK, ODP dan rumah pelanggan berdasarkan kode atau nama (tanpa beda huruf besar/kecil). Urutan: kode
 * persis, awalan kode, lalu memuat teks; di dalamnya infrastruktur lebih dulu. Hanya titik (Point) yang punya
 * koordinat. Pelanggan tanpa identitas (role tanpa hak baca pelanggan) tidak bisa dicari.
 */
export function searchMapFeatures(
  fc: { features: readonly { geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> }[] } | undefined,
  query: string,
  limit = 8,
): MapSearchHit[] {
  const q = norm(query);
  if (q.length < 2 || !fc) return [];
  const order: Record<MapHitKind, number> = { olt: 0, rk: 1, odp: 2, customer: 3 };
  const scored: { hit: MapSearchHit; score: number }[] = [];
  for (const f of fc.features) {
    const kind = f.properties.kind;
    if ((kind !== "customer" && kind !== "odp" && kind !== "rk" && kind !== "olt") || f.geometry.type !== "Point") continue;
    const coords = f.geometry.coordinates;
    if (!Array.isArray(coords) || typeof coords[0] !== "number" || typeof coords[1] !== "number") continue;
    const code = typeof f.properties.code === "string" ? f.properties.code : "";
    const name = typeof f.properties.name === "string" ? f.properties.name : "";
    const key = kind === "olt" ? name : code;
    if (!key) continue;
    const k = norm(key);
    const n = kind === "customer" ? norm(name) : "";
    let score: number;
    if (k === q) score = 0;
    else if (k.startsWith(q)) score = 1;
    else if (k.includes(q)) score = 2;
    else if (n && n.includes(q)) score = 3;
    else continue;
    scored.push({
      score: score * 10 + order[kind],
      hit: {
        id: String(f.properties.id),
        kind,
        label: `${KIND_PREFIX[kind]}${key}`,
        detail: kind === "customer" && name ? name : null,
        center: [coords[0], coords[1]],
      },
    });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.hit.label.localeCompare(b.hit.label, "id"))
    .slice(0, limit)
    .map((s) => s.hit);
}
