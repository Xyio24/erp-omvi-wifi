/** Layer, warna & popup jalur kabel di peta jaringan. */
import { cableClass, type CableClass } from "@omvi/core";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { CableCollection, CableProperties } from "../../lib/types";
import { formatMeters } from "../../lib/utils";
import { EMPTY_FC, esc, popupRow, type GeoJSONData } from "./maplibre";
import { NODE_TYPE_LABEL } from "./nodes";

export const CABLE_SOURCE = "cables";
/** Garis kabel yang terlihat & garis transparan lebar supaya mudah diklik/diketuk. */
export const CABLE_LAYERS = { line: "cables", hit: "cables-hit" } as const;

export const CABLE_CLASS_META: Record<CableClass, { label: string; color: string }> = {
  feeder: { label: "Feeder (≥ 24 core)", color: "#7c3aed" },
  distribution: { label: "Distribusi", color: "#0891b2" },
  drop: { label: "Drop", color: "#ea580c" },
  unknown: { label: "Belum diisi", color: "#64748b" },
};

/** Tambah properti cableClass (dipakai gaya garis) ke tiap kabel. */
export function cableData(fc: CableCollection | undefined): GeoJSONData {
  if (!fc) return EMPTY_FC;
  return {
    type: "FeatureCollection",
    features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, cableClass: cableClass(f.properties) } })),
  } as unknown as GeoJSONData;
}

/** Sumber & layer kabel; `beforeId` = layer yang harus tetap di atas kabel. */
export function addCableLayers(map: MapLibreMap, beforeId?: string) {
  map.addSource(CABLE_SOURCE, { type: "geojson", data: EMPTY_FC });
  const before = beforeId && map.getLayer(beforeId) ? beforeId : undefined;
  map.addLayer(
    {
      id: CABLE_LAYERS.line,
      type: "line",
      source: CABLE_SOURCE,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": [
          "match",
          ["get", "cableClass"],
          "feeder",
          CABLE_CLASS_META.feeder.color,
          "distribution",
          CABLE_CLASS_META.distribution.color,
          "drop",
          CABLE_CLASS_META.drop.color,
          CABLE_CLASS_META.unknown.color,
        ],
        // Makin banyak core makin tebal
        "line-width": ["interpolate", ["linear"], ["coalesce", ["get", "coreCount"], 4], 1, 2, 12, 3, 48, 5, 144, 6.5],
        "line-opacity": 0.85,
      },
    },
    before,
  );
  map.addLayer(
    { id: CABLE_LAYERS.hit, type: "line", source: CABLE_SOURCE, paint: { "line-color": "#000000", "line-width": 16, "line-opacity": 0 } },
    before,
  );
}

/** Sembunyikan kabel yang sedang diedit (editor menggambar salinannya sendiri). */
export function hideCable(map: MapLibreMap, id: string | null) {
  const filter = id ? (["!=", ["get", "id"], id] as ["!=", ["get", string], string]) : null;
  for (const layer of Object.values(CABLE_LAYERS)) if (map.getLayer(layer)) map.setFilter(layer, filter);
}

export function cablePopupHtml(p: CableProperties): string {
  const end = (type: CableProperties["fromType"], label: string | null) =>
    type ? `${NODE_TYPE_LABEL[type]} ${label ?? "(sudah dihapus)"}` : null;
  const length = p.lengthM === null ? null : `${formatMeters(p.lengthM)} ${p.lengthAuto ? "(dari peta)" : "(ukur lapangan)"}`;
  return `<p class="text-sm font-semibold">${esc(p.name ?? "Kabel tanpa nama")}</p>
    ${popupRow("Tipe", p.cableType)}${popupRow("Core", p.coreCount)}${popupRow("Panjang", length)}
    ${p.lengthAuto ? "" : popupRow("Jalur di peta", formatMeters(p.pathLengthM))}
    ${popupRow("Dari", end(p.fromType, p.fromLabel))}${popupRow("Ke", end(p.toType, p.toLabel))}
    ${p.notes ? `<p class="mt-1 whitespace-pre-line text-slate-600">${esc(p.notes)}</p>` : ""}`;
}
