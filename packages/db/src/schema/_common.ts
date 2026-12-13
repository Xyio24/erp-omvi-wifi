import { parseEwkb, pointToLatLng, type GeoGeometry, type GeoLineString, type GeoPolygon, type LatLng } from "@omvi/core";
import { sql } from "drizzle-orm";
import { customType, timestamp, uuid } from "drizzle-orm/pg-core";

export const id = () => uuid().primaryKey().defaultRandom();

export const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

// ---------------------------------------------------------------------------
// PostGIS (WGS84 / SRID 4326). Pakai customType karena geometry bawaan drizzle-kit
// tidak menulis SRID dan hanya mengenal point. PostGIS mengirim hex EWKB saat dibaca.
// ---------------------------------------------------------------------------

function fromEwkb<T extends GeoGeometry["type"]>(expected: T) {
  return (hex: string) => {
    const geom = parseEwkb(hex);
    if (geom.type !== expected) throw new Error(`Geometri ${geom.type}, seharusnya ${expected}`);
    return geom as Extract<GeoGeometry, { type: T }>;
  };
}

const geoJsonToDriver = (g: GeoGeometry) => sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(g)}::text), 4326)`;

/** Titik lokasi (RK, ODP, rumah pelanggan). Di aplikasi berbentuk { lat, lng }. */
export const point = customType<{ data: LatLng; driverData: string }>({
  dataType: () => "geometry(Point,4326)",
  toDriver: (p) => sql`ST_SetSRID(ST_MakePoint(${p.lng}::float8, ${p.lat}::float8), 4326)`,
  fromDriver: (hex) => pointToLatLng(fromEwkb("Point")(hex)),
});

/** Polygon cakupan area (GeoJSON). */
export const polygon = customType<{ data: GeoPolygon; driverData: string }>({
  dataType: () => "geometry(Polygon,4326)",
  toDriver: geoJsonToDriver,
  fromDriver: fromEwkb("Polygon"),
});

/** Jalur kabel (GeoJSON). */
export const lineString = customType<{ data: GeoLineString; driverData: string }>({
  dataType: () => "geometry(LineString,4326)",
  toDriver: geoJsonToDriver,
  fromDriver: fromEwkb("LineString"),
});
