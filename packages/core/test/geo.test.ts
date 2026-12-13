import { describe, expect, it } from "vitest";
import { distanceMeters } from "../src/coordinates";
import { circlePolygon, latLngToPoint, parseEwkb, pointToLatLng } from "../src/geo";

// Sampel hex dari PostGIS 3.7 (SRID 4326), koordinat sintetis di sekitar Monas, Jakarta
const POINT = "0101000020E610000073F22213F0B45A408EEBDFF599B318C0";
const LINE =
  "0102000020E61000000300000062A1D634EFB45A40A4DFBE0E9CB318C0DB8AFD65F7B45A40F9A067B3EAB318C005A3923A01B55A404E62105839B418C0";
const POLYGON =
  "0103000020E6100000010000000500000014AE47E17AB45A40B81E85EB51B818C085EB51B81EB55A40B81E85EB51B818C085EB51B81EB55A40AE47E17A14AE18C014AE47E17AB45A40AE47E17A14AE18C014AE47E17AB45A40B81E85EB51B818C0";
const POINT_Z = "0101000080000000000000F03F00000000000000400000000000000840";

describe("parseEwkb", () => {
  it("point dengan SRID", () => {
    const g = parseEwkb(POINT);
    expect(g.type).toBe("Point");
    if (g.type !== "Point") return;
    expect(g.coordinates[0]).toBeCloseTo(106.827153, 8);
    expect(g.coordinates[1]).toBeCloseTo(-6.175392, 8);
    expect(pointToLatLng(g)).toEqual({ lat: g.coordinates[1], lng: g.coordinates[0] });
  });

  it("linestring", () => {
    const g = parseEwkb(LINE);
    expect(g.type).toBe("LineString");
    if (g.type !== "LineString") return;
    expect(g.coordinates).toHaveLength(3);
    expect(g.coordinates[2]?.[0]).toBeCloseTo(106.8282, 9);
    expect(g.coordinates[2]?.[1]).toBeCloseTo(-6.176, 9);
  });

  it("polygon (ring tertutup)", () => {
    const g = parseEwkb(POLYGON);
    expect(g.type).toBe("Polygon");
    if (g.type !== "Polygon") return;
    expect(g.coordinates).toHaveLength(1);
    expect(g.coordinates[0]).toHaveLength(5);
    expect(g.coordinates[0]?.[0]).toEqual(g.coordinates[0]?.[4]);
  });

  it("point Z: koordinat ketiga diabaikan", () => {
    expect(parseEwkb(POINT_Z)).toEqual({ type: "Point", coordinates: [1, 2] });
  });

  it("menolak hex rusak", () => {
    expect(() => parseEwkb("01zz")).toThrow();
  });

  it("latLngToPoint memakai urutan GeoJSON [lng, lat]", () => {
    expect(latLngToPoint({ lat: -6.2, lng: 106.8 })).toEqual({ type: "Point", coordinates: [106.8, -6.2] });
  });
});

describe("circlePolygon (radius coverage di peta)", () => {
  const center = { lat: -6.1712, lng: 106.8213 };

  it("ring tertutup dengan jumlah titik sesuai, semua titik berjarak = radius", () => {
    const g = circlePolygon(center, 250, 32);
    expect(g.type).toBe("Polygon");
    const ring = g.coordinates[0]!;
    expect(ring).toHaveLength(33);
    expect(ring[0]).toEqual(ring[32]);
    for (const [lng, lat] of ring) {
      expect(distanceMeters(center, { lat, lng })).toBeCloseTo(250, 6);
    }
  });

  it("titik pertama tepat di utara pusat (bearing 0)", () => {
    const [lng, lat] = circlePolygon(center, 100).coordinates[0]![0]!;
    expect(lng).toBeCloseTo(center.lng, 9);
    expect(lat).toBeGreaterThan(center.lat);
  });

  it("menolak radius/jumlah titik tidak masuk akal", () => {
    expect(() => circlePolygon(center, 0)).toThrow(/Radius/);
    expect(() => circlePolygon(center, Number.NaN)).toThrow(/Radius/);
    expect(() => circlePolygon(center, 100, 4)).toThrow(/minimal 8/);
  });
});
