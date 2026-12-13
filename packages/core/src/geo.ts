/**
 * Geometri GeoJSON minimal + parser (E)WKB dari PostGIS.
 * PostGIS mengirim kolom geometry sebagai hex EWKB; parser ini mengubahnya ke GeoJSON
 * tanpa dependensi (Point, LineString, Polygon 2D).
 */
import type { LatLng } from "./coordinates";

export type Position = [lng: number, lat: number];
export interface GeoPoint {
  type: "Point";
  coordinates: Position;
}
export interface GeoLineString {
  type: "LineString";
  coordinates: Position[];
}
export interface GeoPolygon {
  type: "Polygon";
  coordinates: Position[][];
}
export type GeoGeometry = GeoPoint | GeoLineString | GeoPolygon;

const WKB_POINT = 1;
const WKB_LINESTRING = 2;
const WKB_POLYGON = 3;
const EWKB_SRID_FLAG = 0x20000000;
const EWKB_Z_FLAG = 0x80000000;
const EWKB_M_FLAG = 0x40000000;

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error("EWKB hex tidak valid");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Parse hex EWKB/WKB (2D; koordinat Z/M dibaca lalu dibuang). */
export function parseEwkb(hex: string): GeoGeometry {
  const bytes = hexToBytes(hex);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const little = view.getUint8(offset) === 1;
  offset += 1;
  const rawType = view.getUint32(offset, little);
  offset += 4;
  if (rawType & EWKB_SRID_FLAG) offset += 4;
  const dims = 2 + (rawType & EWKB_Z_FLAG ? 1 : 0) + (rawType & EWKB_M_FLAG ? 1 : 0);
  // Tipe ISO WKB bisa ditambah 1000/2000/3000 untuk Z/M
  const isoType = rawType & 0x0fffffff;
  const baseType = isoType % 1000;
  const isoDims = isoType >= 3000 ? 4 : isoType >= 1000 ? 3 : 2;
  const stride = Math.max(dims, isoDims);

  const readPos = (): Position => {
    const x = view.getFloat64(offset, little);
    const y = view.getFloat64(offset + 8, little);
    offset += 8 * stride;
    return [x, y];
  };
  const readCount = (): number => {
    const n = view.getUint32(offset, little);
    offset += 4;
    return n;
  };
  const readLine = (): Position[] => Array.from({ length: readCount() }, readPos);

  switch (baseType) {
    case WKB_POINT:
      return { type: "Point", coordinates: readPos() };
    case WKB_LINESTRING:
      return { type: "LineString", coordinates: readLine() };
    case WKB_POLYGON:
      return { type: "Polygon", coordinates: Array.from({ length: readCount() }, readLine) };
    default:
      throw new Error(`Tipe geometri WKB ${baseType} belum didukung`);
  }
}

export function pointToLatLng(p: GeoPoint): LatLng {
  return { lat: p.coordinates[1], lng: p.coordinates[0] };
}

export function latLngToPoint(p: LatLng): GeoPoint {
  return { type: "Point", coordinates: [p.lng, p.lat] };
}

const EARTH_RADIUS_M = 6_371_008.8;

/**
 * Lingkaran berjari-jari `radiusM` meter sebagai Polygon GeoJSON (mis. radius coverage di peta).
 * Memakai model bola; selisihnya dengan jarak PostGIS (spheroid) < 1% untuk radius ratusan meter.
 */
export function circlePolygon(center: LatLng, radiusM: number, steps = 64): GeoPolygon {
  if (!(radiusM > 0) || !Number.isFinite(radiusM)) throw new Error(`Radius harus lebih dari 0 meter, didapat: ${radiusM}`);
  if (!Number.isInteger(steps) || steps < 8) throw new Error(`Jumlah titik lingkaran minimal 8, didapat: ${steps}`);
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const lat1 = toRad(center.lat);
  const lng1 = toRad(center.lng);
  const angular = radiusM / EARTH_RADIUS_M;
  const ring: Position[] = [];
  for (let i = 0; i < steps; i++) {
    const bearing = (2 * Math.PI * i) / steps;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(angular) + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing));
    const lng2 =
      lng1 + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1), Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2));
    ring.push([toDeg(lng2), toDeg(lat2)]);
  }
  ring.push(ring[0]!);
  return { type: "Polygon", coordinates: [ring] };
}
