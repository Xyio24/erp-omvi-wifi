/**
 * Parser koordinat untuk data lapangan. Variasi format yang ditangani (contoh sintetis):
 *   "-6.175392,106.827153"       "-6.175392, 106.827153"
 *   "-6.1753920. 106.8271530"    (titik dipakai sebagai pemisah)
 *   "-6.1753920. 106,8271530"    (koma sebagai desimal)
 *   "106.827153, -6.175392"      (urutan terbalik)
 *   "RRFG+RV Gambir, Jakarta"    (Plus Code pendek dari Google Maps, butuh titik referensi)
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ParsedCoordinate extends LatLng {
  source: "decimal" | "pluscode";
  /** true kalau berada di dalam kotak wilayah Indonesia (sanity check). */
  inIndonesia: boolean;
}

/**
 * Titik referensi bawaan (Jakarta) untuk memulihkan Plus Code pendek & pusat peta.
 * Instalasi sebenarnya memakai titik area layanan dari konfigurasi (VITE_MAP_CENTER),
 * jadi lokasi jaringan tidak perlu ditulis di kode.
 */
export const DEFAULT_REFERENCE: LatLng = { lat: -6.175392, lng: 106.827153 };

const INDONESIA_BOUNDS = { minLat: -11.5, maxLat: 6.5, minLng: 94, maxLng: 141.5 };

export function isInIndonesia(p: LatLng): boolean {
  return (
    p.lat >= INDONESIA_BOUNDS.minLat &&
    p.lat <= INDONESIA_BOUNDS.maxLat &&
    p.lng >= INDONESIA_BOUNDS.minLng &&
    p.lng <= INDONESIA_BOUNDS.maxLng
  );
}

export function parseCoordinate(input: string | null | undefined, reference: LatLng = DEFAULT_REFERENCE): ParsedCoordinate | null {
  if (!input) return null;
  const s = String(input).trim();
  if (!s) return null;

  const plus = findPlusCode(s);
  if (plus) {
    const p = isFullPlusCode(plus) ? decodePlusCode(plus) : recoverNearestPlusCode(plus, reference);
    return { lat: round(p.lat), lng: round(p.lng), source: "pluscode", inIndonesia: isInIndonesia(p) };
  }

  const tokens = s.match(/-?\d+(?:[.,]\d+)?/g);
  if (!tokens || tokens.length < 2) return null;
  let a = Number(tokens[0]!.replace(",", "."));
  let b = Number(tokens[1]!.replace(",", "."));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  // Urutan terbalik (lng, lat)?
  if (Math.abs(a) > 90 && Math.abs(b) <= 90) [a, b] = [b, a];
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  const p = { lat: a, lng: b };
  return { ...p, source: "decimal", inIndonesia: isInIndonesia(p) };
}

export function formatCoordinate(p: LatLng, decimals = 7): string {
  return `${p.lat.toFixed(decimals)},${p.lng.toFixed(decimals)}`;
}

export function googleMapsLink(p: LatLng): string {
  return `https://maps.google.com/?q=${p.lat},${p.lng}`;
}

/** Jarak haversine dalam meter. */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_008.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function round(n: number): number {
  return Math.round(n * 1e8) / 1e8;
}

// ---------------------------------------------------------------------------
// Open Location Code (Plus Code) - implementasi minimal sesuai spesifikasi Google.
// ---------------------------------------------------------------------------

const ALPHABET = "23456789CFGHJMPQRVWX";
const SEPARATOR = "+";
const SEPARATOR_POSITION = 8;
const PADDING = "0";
const PAIR_RESOLUTIONS = [20, 1, 0.05, 0.0025, 0.000125] as const;
const PAIR_CODE_LENGTH = 10;
const GRID_ROWS = 5;
const GRID_COLS = 4;

const PLUS_CODE_IN_TEXT = new RegExp(`(?:^|[^A-Za-z0-9])([${ALPHABET}]{2,8}\\+[${ALPHABET}]{0,7})(?![A-Za-z0-9])`, "i");

function findPlusCode(text: string): string | null {
  const m = PLUS_CODE_IN_TEXT.exec(text);
  return m ? m[1]!.toUpperCase() : null;
}

export function isFullPlusCode(code: string): boolean {
  return code.toUpperCase().indexOf(SEPARATOR) === SEPARATOR_POSITION;
}

export interface PlusCodeArea extends LatLng {
  latLo: number;
  lngLo: number;
  latSize: number;
  lngSize: number;
}

export function decodePlusCode(fullCode: string): PlusCodeArea {
  const code = fullCode.toUpperCase();
  if (!isFullPlusCode(code)) throw new Error(`Bukan Plus Code lengkap: ${fullCode}`);
  const digits = code.replace(SEPARATOR, "").replace(new RegExp(`${PADDING}+`, "g"), "");
  if (digits.length < 2) throw new Error(`Plus Code terlalu pendek: ${fullCode}`);

  let lat = -90;
  let lng = -180;
  const pairLen = Math.min(digits.length, PAIR_CODE_LENGTH);
  for (let i = 0; i < pairLen; i += 2) {
    const pv = PAIR_RESOLUTIONS[i / 2]!;
    lat += digitValue(digits[i]!) * pv;
    lng += digitValue(digits[i + 1] ?? "2") * pv;
  }
  let latSize: number = PAIR_RESOLUTIONS[pairLen / 2 - 1]!;
  let lngSize: number = latSize;
  for (let i = PAIR_CODE_LENGTH; i < digits.length; i++) {
    latSize /= GRID_ROWS;
    lngSize /= GRID_COLS;
    const v = digitValue(digits[i]!);
    lat += Math.floor(v / GRID_COLS) * latSize;
    lng += (v % GRID_COLS) * lngSize;
  }
  return { latLo: lat, lngLo: lng, latSize, lngSize, lat: lat + latSize / 2, lng: lng + lngSize / 2 };
}

/** Encode bagian pasangan (maks 10 digit) - cukup untuk membuat prefix referensi. */
export function encodePlusCode(p: LatLng, length = PAIR_CODE_LENGTH): string {
  if (length % 2 !== 0 || length < 2 || length > PAIR_CODE_LENGTH) throw new Error(`Panjang tidak didukung: ${length}`);
  let latVal = Math.min(Math.max(p.lat, -90), 90 - 1e-10) + 90;
  let lngVal = ((((p.lng + 180) % 360) + 360) % 360);
  let code = "";
  for (let i = 0; i < length / 2; i++) {
    const pv = PAIR_RESOLUTIONS[i]!;
    const dLat = Math.min(Math.floor(latVal / pv), 19);
    latVal -= dLat * pv;
    const dLng = Math.min(Math.floor(lngVal / pv), 19);
    lngVal -= dLng * pv;
    code += ALPHABET[dLat]! + ALPHABET[dLng]!;
    if (code.length === SEPARATOR_POSITION) code += SEPARATOR;
  }
  if (code.length < SEPARATOR_POSITION) code = code.padEnd(SEPARATOR_POSITION, PADDING) + SEPARATOR;
  return code;
}

/** Pulihkan Plus Code pendek ("RRFG+RV") memakai titik referensi terdekat. */
export function recoverNearestPlusCode(shortCode: string, reference: LatLng): PlusCodeArea {
  const code = shortCode.toUpperCase();
  const sep = code.indexOf(SEPARATOR);
  if (sep < 0 || sep > SEPARATOR_POSITION || sep % 2 !== 0) throw new Error(`Plus Code tidak valid: ${shortCode}`);
  if (sep === SEPARATOR_POSITION) return decodePlusCode(code);

  const paddingLength = SEPARATOR_POSITION - sep;
  const resolution = 20 ** (2 - paddingLength / 2);
  const half = resolution / 2;
  const prefix = encodePlusCode(reference).slice(0, paddingLength);
  const area = decodePlusCode(prefix + code);

  let { lat, lng } = area;
  if (reference.lat + half < lat && lat - resolution >= -90) lat -= resolution;
  else if (reference.lat - half > lat && lat + resolution <= 90) lat += resolution;
  if (reference.lng + half < lng) lng -= resolution;
  else if (reference.lng - half > lng) lng += resolution;

  return { ...area, lat, lng, latLo: area.latLo + (lat - area.lat), lngLo: area.lngLo + (lng - area.lng) };
}

function digitValue(ch: string): number {
  const v = ALPHABET.indexOf(ch.toUpperCase());
  if (v < 0) throw new Error(`Karakter Plus Code tidak valid: ${ch}`);
  return v;
}
