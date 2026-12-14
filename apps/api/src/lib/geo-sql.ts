/** SQL bantu untuk kolom geometry PostGIS (WGS84 / SRID 4326). */
import type { LatLng } from "@omvi/core";
import { sql } from "@omvi/db";

/**
 * Kolom geometry Point -> JSON { lat, lng } (null bila kosong).
 * `col` hanya boleh berupa nama kolom dari kode (bukan input pengguna) karena disisipkan mentah.
 */
export const LATLNG = (col: string) =>
  sql.raw(`case when ${col} is null then null else json_build_object('lat', ST_Y(${col}), 'lng', ST_X(${col})) end`);

/** Titik { lat, lng } sebagai geometry; koordinat dikirim sebagai parameter query. */
export const pointSql = (p: LatLng) => sql`ST_SetSRID(ST_MakePoint(${p.lng}::float8, ${p.lat}::float8), 4326)`;
