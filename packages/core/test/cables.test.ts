import { describe, expect, it } from "vitest";
import {
  CABLE_MAX_POINTS,
  CABLE_SNAP_RADIUS_M,
  cableClass,
  canEditCables,
  dropConsecutiveDuplicates,
  findNearestNode,
  insertVertex,
  moveVertex,
  pathLengthMeters,
  removeVertex,
  samePosition,
  segmentMidpoints,
  snapCableEnds,
  validateCablePath,
  type SnapNode,
} from "../src/cables";
import { distanceMeters } from "../src/coordinates";
import type { Position } from "../src/geo";

// Koordinat sintetis di sekitar Monas, Jakarta. 0.0001° lintang ≈ 11.1 m.
const RK: SnapNode = { type: "rk", id: "rk-1", label: "TSTM 1.1.1.1", location: { lat: -6.1752, lng: 106.8272 } };
const ODP: SnapNode = { type: "odp", id: "odp-1", label: "TSTM 1.1.1.1.3", location: { lat: -6.1762, lng: 106.8282 } };
const OLT: SnapNode = { type: "olt", id: "olt-1", label: "OLT Contoh", location: { lat: -6.1702, lng: 106.8222 } };
const NODES = [RK, ODP, OLT];

describe("validateCablePath", () => {
  it("jalur valid", () => {
    expect(validateCablePath([[106.8272, -6.1752], [106.8282, -6.1762]])).toBeNull();
  });

  it("jumlah titik 2..500", () => {
    expect(validateCablePath([[106.8272, -6.1752]])).toContain("minimal 2");
    const many: Position[] = Array.from({ length: CABLE_MAX_POINTS + 1 }, (_, i) => [106.82 + i * 1e-5, -6.17]);
    expect(validateCablePath(many)).toContain("maksimal 500");
    expect(validateCablePath(many.slice(0, CABLE_MAX_POINTS))).toBeNull();
  });

  it("lat/lng di luar batas atau bukan angka", () => {
    expect(validateCablePath([[106.8, -6.1], [106.8, -91]])).toBe("Titik 2: latitude harus -90..90");
    expect(validateCablePath([[181, -6.1], [106.8, -6.2]])).toBe("Titik 1: longitude harus -180..180");
    expect(validateCablePath([[Number.NaN, -6.1], [106.8, -6.2]])).toContain("bukan angka");
  });

  it("menolak titik berurutan yang kembar, tapi titik sama yang tidak berurutan boleh (jalur balik)", () => {
    expect(validateCablePath([[106.8272, -6.1752], [106.8272, -6.1752], [106.8282, -6.1762]])).toBe("Titik 2 sama dengan titik sebelumnya");
    expect(validateCablePath([[106.8272, -6.1752], [106.82720004, -6.17520004]])).toContain("sama dengan titik sebelumnya");
    expect(validateCablePath([[106.8272, -6.1752], [106.8282, -6.1762], [106.8272, -6.1752]])).toBeNull();
  });
});

describe("geometri dasar", () => {
  it("samePosition memakai toleransi ~1 cm", () => {
    expect(samePosition([106.8272, -6.1752], [106.82720005, -6.1752])).toBe(true);
    expect(samePosition([106.8272, -6.1752], [106.8272002, -6.1752])).toBe(false);
  });

  it("dropConsecutiveDuplicates membuang klik ganda", () => {
    expect(dropConsecutiveDuplicates([[1, 2], [1, 2], [3, 4], [3, 4], [1, 2]])).toEqual([[1, 2], [3, 4], [1, 2]]);
    expect(dropConsecutiveDuplicates([])).toEqual([]);
  });

  it("pathLengthMeters = jumlah jarak per ruas", () => {
    const a: Position = [106.8272, -6.1752];
    const b: Position = [106.8272, -6.1762];
    const c: Position = [106.8282, -6.1762];
    const ab = distanceMeters({ lat: a[1], lng: a[0] }, { lat: b[1], lng: b[0] });
    const bc = distanceMeters({ lat: b[1], lng: b[0] }, { lat: c[1], lng: c[0] });
    expect(pathLengthMeters([a, b, c])).toBeCloseTo(ab + bc, 6);
    expect(ab).toBeGreaterThan(110);
    expect(ab).toBeLessThan(112);
    expect(pathLengthMeters([a])).toBe(0);
  });

  it("moveVertex / insertVertex / removeVertex tidak mengubah array asli", () => {
    const path: Position[] = [[1, 1], [2, 2], [3, 3]];
    expect(moveVertex(path, 1, [5, 5])).toEqual([[1, 1], [5, 5], [3, 3]]);
    expect(moveVertex(path, 9, [5, 5])).toEqual(path);
    expect(insertVertex(path, 1, [1.5, 1.5])).toEqual([[1, 1], [1.5, 1.5], [2, 2], [3, 3]]);
    expect(insertVertex(path, 99, [4, 4])).toEqual([[1, 1], [2, 2], [3, 3], [4, 4]]);
    expect(removeVertex(path, 1)).toEqual([[1, 1], [3, 3]]);
    expect(removeVertex([[1, 1], [2, 2]], 0)).toEqual([[1, 1], [2, 2]]);
    expect(path).toEqual([[1, 1], [2, 2], [3, 3]]);
  });

  it("segmentMidpoints: satu titik tengah per ruas", () => {
    expect(segmentMidpoints([[0, 0], [2, 2], [4, 0]])).toEqual([[1, 1], [3, 1]]);
    expect(segmentMidpoints([[0, 0]])).toEqual([]);
  });
});

describe("snapping ujung kabel ke OLT/RK/ODP", () => {
  it("findNearestNode memilih node terdekat dalam radius", () => {
    const near = findNearestNode({ lat: -6.17525, lng: 106.8272 }, NODES, CABLE_SNAP_RADIUS_M);
    expect(near?.node.id).toBe("rk-1");
    expect(near?.distanceM).toBeGreaterThan(5);
    expect(near?.distanceM).toBeLessThan(6);
    // ~22 m dari RK: di luar radius 15 m, tapi tetap ketemu tanpa batas radius
    expect(findNearestNode({ lat: -6.1754, lng: 106.8272 }, NODES, CABLE_SNAP_RADIUS_M)).toBeNull();
    expect(findNearestNode({ lat: -6.1754, lng: 106.8272 }, NODES)?.node.id).toBe("rk-1");
    expect(findNearestNode({ lat: -6.1754, lng: 106.8272 }, [])).toBeNull();
  });

  it("ujung dalam 15 m menempel tepat ke node dan mengisi from/to", () => {
    const path: Position[] = [
      [106.82721, -6.17521], // ~1.6 m dari RK
      [106.8277, -6.1757],
      [106.82829, -6.17629], // ~1.6 m dari ODP
    ];
    const r = snapCableEnds(path, NODES);
    expect(r.from?.id).toBe("rk-1");
    expect(r.to?.id).toBe("odp-1");
    expect(r.coordinates[0]).toEqual([RK.location.lng, RK.location.lat]);
    expect(r.coordinates[2]).toEqual([ODP.location.lng, ODP.location.lat]);
    expect(r.coordinates[1]).toEqual([106.8277, -6.1757]);
  });

  it("ujung di luar radius dibiarkan; radius bisa diatur", () => {
    const path: Position[] = [
      [106.8272, -6.1754], // ~22 m dari RK
      [106.82829, -6.17629],
    ];
    const r = snapCableEnds(path, NODES);
    expect(r.from).toBeNull();
    expect(r.coordinates[0]).toEqual([106.8272, -6.1754]);
    expect(r.to?.id).toBe("odp-1");
    expect(snapCableEnds(path, NODES, 30).from?.id).toBe("rk-1");
  });

  it("kedua ujung dekat node yang sama: hanya ujung awal yang menempel", () => {
    const r = snapCableEnds([[106.82721, -6.17521], [106.82719, -6.17519]], NODES);
    expect(r.from?.id).toBe("rk-1");
    expect(r.to).toBeNull();
    expect(r.coordinates).toHaveLength(2);
  });

  it("titik kembar hasil snapping dibuang", () => {
    // Titik kedua tepat di lokasi ODP: setelah ujung akhir ditempel, titik 2 & 3 kembar
    const r = snapCableEnds([[106.8272, -6.1752], [106.8282, -6.1762], [106.82821, -6.17621]], NODES);
    expect(r.coordinates).toEqual([[106.8272, -6.1752], [106.8282, -6.1762]]);
    expect(r.to?.id).toBe("odp-1");
  });
});

describe("cableClass & hak edit", () => {
  it("golongan kabel dari tipe & jumlah core", () => {
    expect(cableClass({ cableType: "Drop core", coreCount: null })).toBe("drop");
    expect(cableClass({ cableType: null, coreCount: 1 })).toBe("drop");
    expect(cableClass({ cableType: "ADSS", coreCount: 24 })).toBe("feeder");
    expect(cableClass({ cableType: "Feeder utama", coreCount: null })).toBe("feeder");
    expect(cableClass({ cableType: "ADSS", coreCount: 12 })).toBe("distribution");
    expect(cableClass({ cableType: "Figure 8", coreCount: null })).toBe("distribution");
    expect(cableClass({ cableType: "  ", coreCount: null })).toBe("unknown");
    expect(cableClass({})).toBe("unknown");
  });

  it("admin & noc boleh mengubah kabel; owner/super_admin selalu boleh", () => {
    expect(canEditCables(["admin"])).toBe(true);
    expect(canEditCables(["noc"])).toBe(true);
    expect(canEditCables(["owner"])).toBe(true);
    expect(canEditCables(["super_admin"])).toBe(true);
    expect(canEditCables(["teknisi"])).toBe(false);
    expect(canEditCables(["sales", "kasir"])).toBe(false);
    expect(canEditCables([])).toBe(false);
  });
});
