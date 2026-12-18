/**
 * Layer, gaya garis & popup jalur kabel di peta jaringan (rencana 2.5). Satu warna (#374151) untuk semua kabel;
 * golongan dibedakan lewat tebal dan pola garis (feeder 5px penuh, distribusi 3px penuh, drop 2px putus-putus,
 * belum diisi 2px titik-titik #6B7280). Warna ungu/toska/oranye lama bertabrakan dengan warna status dan aksi.
 */
import { cableClass, type CableClass } from "@omvi/core";
import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap } from "maplibre-gl";
import { MAP_PAINT } from "../../lib/palette";
import type { CableCollection, CableProperties } from "../../lib/types";
import { formatMeters } from "../../lib/utils";
import { EMPTY_FC, esc, popupRow, popupTitle, type GeoJSONData } from "./map-shared";
import { NODE_TYPE_LABEL } from "./nodes";

export const CABLE_SOURCE = "cables";

export interface CableLineStyle {
  label: string;
  color: string;
  /** Tebal garis (px). */
  width: number;
  /** Pola garis MapLibre (kelipatan tebal garis); tanpa = garis penuh. */
  dash?: [number, number];
  /** Pola garis legenda (CSS border-style). */
  legend: "solid" | "dashed" | "dotted";
}

export const CABLE_CLASS_META: Record<CableClass, CableLineStyle> = {
  feeder: { label: "Feeder (24 core ke atas)", color: MAP_PAINT.cable, width: 5, legend: "solid" },
  distribution: { label: "Distribusi", color: MAP_PAINT.cable, width: 3, legend: "solid" },
  drop: { label: "Drop", color: MAP_PAINT.cable, width: 2, dash: [3, 2], legend: "dashed" },
  unknown: { label: "Belum diisi", color: MAP_PAINT.cableUnknown, width: 2, dash: [0.5, 2], legend: "dotted" },
};

const CLASSES = Object.keys(CABLE_CLASS_META) as CableClass[];

/** Satu layer garis per golongan (pola garis tidak bisa berbasis data) dan satu garis transparan lebar untuk klik. */
export const CABLE_LAYERS = {
  lines: CLASSES.map((c) => `cables-${c}`),
  hit: "cables-hit",
} as const;

/** Semua id layer kabel (untuk tampil/sembunyi). */
export const CABLE_LAYER_IDS: readonly string[] = [...CABLE_LAYERS.lines, CABLE_LAYERS.hit];

/** Tambah properti cableClass (dipakai filter golongan) ke tiap kabel. */
export function cableData(fc: CableCollection | undefined): GeoJSONData {
  if (!fc) return EMPTY_FC;
  return {
    type: "FeatureCollection",
    features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, cableClass: cableClass(f.properties) } })),
  } as unknown as GeoJSONData;
}

const classFilter = (c: CableClass): ExpressionSpecification => ["==", ["get", "cableClass"], c];

/** Sumber & layer kabel; `beforeId` = layer yang harus tetap di atas kabel. */
export function addCableLayers(map: MapLibreMap, beforeId?: string) {
  map.addSource(CABLE_SOURCE, { type: "geojson", data: EMPTY_FC });
  const before = beforeId && map.getLayer(beforeId) ? beforeId : undefined;
  for (const c of CLASSES) {
    const s = CABLE_CLASS_META[c];
    map.addLayer(
      {
        id: `cables-${c}`,
        type: "line",
        source: CABLE_SOURCE,
        filter: classFilter(c),
        layout: { "line-cap": s.dash ? "butt" : "round", "line-join": "round" },
        paint: { "line-color": s.color, "line-width": s.width, ...(s.dash ? { "line-dasharray": s.dash } : {}) },
      },
      before,
    );
  }
  map.addLayer(
    { id: CABLE_LAYERS.hit, type: "line", source: CABLE_SOURCE, paint: { "line-color": MAP_PAINT.cable, "line-width": 16, "line-opacity": 0 } },
    before,
  );
}

/** Sembunyikan kabel yang sedang diubah (editor menggambar salinannya sendiri). */
export function hideCable(map: MapLibreMap, id: string | null) {
  const notEditing: ExpressionSpecification | null = id ? ["!=", ["get", "id"], id] : null;
  CLASSES.forEach((c, i) => {
    const layer = CABLE_LAYERS.lines[i]!;
    if (!map.getLayer(layer)) return;
    const filter = notEditing ? (["all", classFilter(c), notEditing] as FilterSpecification) : classFilter(c);
    map.setFilter(layer, filter);
  });
  if (map.getLayer(CABLE_LAYERS.hit)) map.setFilter(CABLE_LAYERS.hit, notEditing);
}

export function cablePopupHtml(p: CableProperties): string {
  const end = (type: CableProperties["fromType"], label: string | null) => (type ? `${NODE_TYPE_LABEL[type]} ${label ?? "(sudah dihapus)"}` : null);
  const length = p.lengthM === null ? null : `${formatMeters(p.lengthM)} ${p.lengthAuto ? "(dari peta)" : "(ukur lapangan)"}`;
  const cls = CABLE_CLASS_META[cableClass(p)];
  return `${popupTitle(p.name ?? "Kabel tanpa nama")}
    ${popupRow("Golongan", cls.label)}${popupRow("Tipe", p.cableType)}${popupRow("Core", p.coreCount)}${popupRow("Panjang", length)}
    ${p.lengthAuto ? "" : popupRow("Jalur di peta", formatMeters(p.pathLengthM))}
    ${popupRow("Dari", end(p.fromType, p.fromLabel))}${popupRow("Ke", end(p.toType, p.toLabel))}
    ${p.notes ? `<p class="mt-1 whitespace-pre-line text-ink-muted">${esc(p.notes)}</p>` : ""}`;
}
