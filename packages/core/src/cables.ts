/**
 * Jalur kabel di peta: validasi geometri, panjang, penempelan (snap) ujung kabel ke OLT/RK/ODP,
 * dan operasi edit titik (geser, sisip, hapus). Murni tanpa I/O: dipakai API dan editor peta.
 * Koordinat memakai urutan GeoJSON [lng, lat].
 */
import { distanceMeters, type LatLng } from "./coordinates";
import type { Position } from "./geo";

export const CABLE_MIN_POINTS = 2;
export const CABLE_MAX_POINTS = 500;
/** Ujung kabel otomatis menempel ke OLT/RK/ODP dalam radius ini (meter). */
export const CABLE_SNAP_RADIUS_M = 15;

/** Jenis titik jaringan yang bisa menjadi ujung kabel. */
export const CABLE_NODE_TYPES = ["olt", "rk", "odp"] as const;
export type CableNodeType = (typeof CABLE_NODE_TYPES)[number];

/** Role yang boleh menggambar/mengubah/menghapus jalur kabel (owner & super_admin selalu boleh). */
export const CABLE_EDIT_ROLES = ["admin", "noc"] as const;

export function canEditCables(roles: readonly string[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || (CABLE_EDIT_ROLES as readonly string[]).includes(r));
}

/** Dua titik dianggap sama bila selisihnya < 1e-7 derajat (~1 cm, presisi 7 desimal). */
const SAME_EPS = 1e-7;

export function samePosition(a: Position, b: Position): boolean {
  return Math.abs(a[0] - b[0]) < SAME_EPS && Math.abs(a[1] - b[1]) < SAME_EPS;
}

const toLatLng = (p: Position): LatLng => ({ lat: p[1], lng: p[0] });
const toPosition = (p: LatLng): Position => [p.lng, p.lat];

/**
 * Validasi titik-titik jalur kabel. Mengembalikan pesan error (bahasa Indonesia) atau null bila valid:
 * jumlah titik 2..500, lat/lng angka dalam batas, dan tidak ada titik berurutan yang kembar.
 */
export function validateCablePath(coords: readonly Position[]): string | null {
  if (coords.length < CABLE_MIN_POINTS) return `Jalur kabel minimal ${CABLE_MIN_POINTS} titik`;
  if (coords.length > CABLE_MAX_POINTS) return `Jalur kabel maksimal ${CABLE_MAX_POINTS} titik`;
  for (let i = 0; i < coords.length; i++) {
    const p = coords[i]!;
    const [lng, lat] = p;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return `Titik ${i + 1}: koordinat bukan angka`;
    if (lat < -90 || lat > 90) return `Titik ${i + 1}: latitude harus -90..90`;
    if (lng < -180 || lng > 180) return `Titik ${i + 1}: longitude harus -180..180`;
    if (i > 0 && samePosition(coords[i - 1]!, p)) return `Titik ${i + 1} sama dengan titik sebelumnya`;
  }
  return null;
}

/** Buang titik berurutan yang kembar (mis. dari klik ganda saat menggambar). */
export function dropConsecutiveDuplicates(coords: readonly Position[]): Position[] {
  const out: Position[] = [];
  for (const p of coords) {
    if (!out.length || !samePosition(out[out.length - 1]!, p)) out.push([p[0], p[1]]);
  }
  return out;
}

/** Panjang jalur (meter, haversine) — perkiraan di browser; server memakai PostGIS ST_Length(geography). */
export function pathLengthMeters(coords: readonly Position[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += distanceMeters(toLatLng(coords[i - 1]!), toLatLng(coords[i]!));
  return total;
}

/** Titik jaringan (OLT/RK/ODP) yang bisa menjadi ujung kabel. */
export interface SnapNode {
  type: CableNodeType;
  id: string;
  /** Kode RK/ODP atau nama OLT (untuk ditampilkan). */
  label: string;
  location: LatLng;
}

export interface NearestNode {
  node: SnapNode;
  distanceM: number;
}

/** Titik jaringan terdekat dari `point` dalam radius `maxM` (bawaan: tanpa batas). */
export function findNearestNode(point: LatLng, nodes: readonly SnapNode[], maxM = Number.POSITIVE_INFINITY): NearestNode | null {
  let best: NearestNode | null = null;
  for (const node of nodes) {
    const d = distanceMeters(point, node.location);
    if (d <= maxM && (!best || d < best.distanceM)) best = { node, distanceM: d };
  }
  return best;
}

export interface SnappedPath {
  coordinates: Position[];
  from: SnapNode | null;
  to: SnapNode | null;
}

/**
 * Tempelkan ujung awal/akhir jalur ke OLT/RK/ODP terdekat dalam `radiusM`: koordinat ujung dipindah tepat
 * ke titik node dan node dicatat sebagai from/to. Ujung yang tidak dekat node mana pun dibiarkan (from/to = null).
 * Bila kedua ujung menempel ke node yang sama, hanya ujung awal yang ditempelkan.
 */
export function snapCableEnds(coords: readonly Position[], nodes: readonly SnapNode[], radiusM = CABLE_SNAP_RADIUS_M): SnappedPath {
  const out = coords.map((p): Position => [p[0], p[1]]);
  if (out.length === 0) return { coordinates: out, from: null, to: null };
  const start = findNearestNode(toLatLng(out[0]!), nodes, radiusM)?.node ?? null;
  let end = out.length > 1 ? (findNearestNode(toLatLng(out[out.length - 1]!), nodes, radiusM)?.node ?? null) : null;
  if (start && end && start.type === end.type && start.id === end.id) end = null;
  if (start) out[0] = toPosition(start.location);
  if (end) out[out.length - 1] = toPosition(end.location);
  return { coordinates: dropConsecutiveDuplicates(out), from: start, to: end };
}

/** Geser titik ke-`index` (salinan baru; indeks di luar batas = tidak berubah). */
export function moveVertex(coords: readonly Position[], index: number, to: Position): Position[] {
  if (index < 0 || index >= coords.length) return coords.slice();
  return coords.map((p, i): Position => (i === index ? [to[0], to[1]] : p));
}

/** Sisipkan titik baru sehingga berada di posisi `index` (0..length). */
export function insertVertex(coords: readonly Position[], index: number, p: Position): Position[] {
  const i = Math.max(0, Math.min(coords.length, index));
  return [...coords.slice(0, i), [p[0], p[1]], ...coords.slice(i)];
}

/** Hapus titik ke-`index`; jalur minimal tetap 2 titik (tidak berubah bila sudah 2). */
export function removeVertex(coords: readonly Position[], index: number): Position[] {
  if (coords.length <= CABLE_MIN_POINTS || index < 0 || index >= coords.length) return coords.slice();
  return coords.filter((_, i) => i !== index);
}

/** Titik tengah tiap ruas (pegangan untuk menyisipkan titik baru di editor). */
export function segmentMidpoints(coords: readonly Position[]): Position[] {
  const out: Position[] = [];
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]!;
    const b = coords[i]!;
    out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  return out;
}

/** Golongan kabel untuk gaya garis di peta. */
export type CableClass = "feeder" | "distribution" | "drop" | "unknown";

/**
 * Tebak golongan kabel dari tipe (teks bebas, mis. "ADSS 24 core", "Drop core") dan jumlah core:
 * drop (≤ 2 core / "drop"), feeder (≥ 24 core / "feeder"), distribusi (sisanya yang punya keterangan).
 */
export function cableClass(input: { cableType?: string | null; coreCount?: number | null }): CableClass {
  const type = (input.cableType ?? "").toLowerCase();
  const cores = input.coreCount ?? null;
  if (type.includes("drop") || (cores !== null && cores > 0 && cores <= 2)) return "drop";
  if (type.includes("feeder") || (cores !== null && cores >= 24)) return "feeder";
  if ((cores !== null && cores > 2) || type.trim() !== "") return "distribution";
  return "unknown";
}
