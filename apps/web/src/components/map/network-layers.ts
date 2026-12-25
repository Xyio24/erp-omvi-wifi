/**
 * Sumber "net" dan semua layer peta jaringan (rencana 2.5), urut dari bawah: area, kabel, garis topologi,
 * pelanggan, ODP, RK, OLT, label, lencana alarm, halo pilihan. Penanda adalah gambar bentuk dari map-paint.ts
 * yang didaftarkan registerMapImages; layer alarm terpisah dan tidak pernah mengganti isian dasar.
 */
import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { MAP_PAINT } from "../../lib/palette";
import { addCableLayers, CABLE_LAYER_IDS, CABLE_LAYERS } from "./cable-style";
import { registerMapImages } from "./map-images";
import { ALARM_ICON, CUSTOMER_ICON, CUSTOMER_ICON_SIZE, INACTIVE_CUSTOMER, ODP_ICON, ODP_LABEL_ICON, OLT_LABEL } from "./map-paint";
import { EMPTY_FC } from "./map-shared";

export const NET_SOURCE = "net";
export const SELECTION_SOURCE = "selection";

export type LayerKey = "areas" | "cables" | "links" | "customers" | "odps" | "rks" | "olts";

/** Kelompok layer untuk pilihan tampil/sembunyi, dengan `kind` fitur yang diwakili. */
export const LAYER_GROUPS: readonly { key: LayerKey; label: string; kind: string; ids: readonly string[] }[] = [
  { key: "olts", label: "OLT", kind: "olt", ids: ["olts", "olt-labels"] },
  { key: "rks", label: "RK", kind: "rk", ids: ["rks"] },
  { key: "odps", label: "ODP", kind: "odp", ids: ["odps", "odp-labels"] },
  { key: "customers", label: "Pelanggan", kind: "customer", ids: ["customers", "customers-inactive"] },
  { key: "links", label: "Garis topologi", kind: "link", ids: ["links"] },
  { key: "cables", label: "Kabel", kind: "cable", ids: CABLE_LAYER_IDS },
  { key: "areas", label: "Cakupan area", kind: "area", ids: ["areas-fill", "areas-line"] },
];

/** Layer yang bisa diklik untuk popup, urut prioritas (lencana alarm dulu, lalu titik terbesar). */
export const CLICKABLE: readonly string[] = ["alarms", "olts", "rks", "odps", "customers", "customers-inactive", CABLE_LAYERS.hit];

const kind = (k: string): ExpressionSpecification => ["==", ["get", "kind"], k];
const expr = (e: unknown) => e as ExpressionSpecification;

/** Simbol tanpa tabrakan: setiap titik jaringan selalu tampil (peta kerja, bukan peta wisata). */
const ICON_LAYOUT = { "icon-allow-overlap": true, "icon-ignore-placement": true } as const;

export function addNetworkLayers(map: MapLibreMap) {
  registerMapImages(map);
  map.addSource(NET_SOURCE, { type: "geojson", data: EMPTY_FC });

  // Area: #111827 4% + tepi putus-putus #6B7280 1,5px (latar yang mengalah)
  map.addLayer({ id: "areas-fill", type: "fill", source: NET_SOURCE, filter: kind("area"), paint: { "fill-color": MAP_PAINT.areaFill } });
  map.addLayer({
    id: "areas-line",
    type: "line",
    source: NET_SOURCE,
    filter: kind("area"),
    paint: { "line-color": MAP_PAINT.areaOutline, "line-width": 1.5, "line-dasharray": [3, 2] },
  });
  addCableLayers(map);
  map.addLayer({
    id: "links",
    type: "line",
    source: NET_SOURCE,
    filter: kind("link"),
    paint: {
      "line-color": MAP_PAINT.areaOutline,
      "line-width": ["match", ["get", "level"], "rk-odp", 1.5, 1],
      "line-dasharray": [2, 2],
    },
  });
  map.addLayer({
    id: "customers-inactive",
    type: "symbol",
    source: NET_SOURCE,
    minzoom: 14,
    filter: ["all", kind("customer"), expr(INACTIVE_CUSTOMER)],
    layout: { ...ICON_LAYOUT, "icon-image": "cust-inactive" },
  });
  map.addLayer({
    id: "customers",
    type: "symbol",
    source: NET_SOURCE,
    filter: ["all", kind("customer"), ["!", expr(INACTIVE_CUSTOMER)]],
    layout: { ...ICON_LAYOUT, "icon-image": expr(CUSTOMER_ICON), "icon-size": expr(CUSTOMER_ICON_SIZE) },
  });
  map.addLayer({
    id: "odps",
    type: "symbol",
    source: NET_SOURCE,
    filter: kind("odp"),
    layout: { ...ICON_LAYOUT, "icon-image": expr(ODP_ICON), "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.75, 16, 1] },
  });
  map.addLayer({
    id: "odp-labels",
    type: "symbol",
    source: NET_SOURCE,
    minzoom: 15,
    filter: ["all", kind("odp"), ["has", "freeCount"]],
    layout: { ...ICON_LAYOUT, "icon-image": expr(ODP_LABEL_ICON), "icon-anchor": "top", "icon-offset": [0, 11] },
  });
  map.addLayer({
    id: "rks",
    type: "symbol",
    source: NET_SOURCE,
    filter: kind("rk"),
    layout: { ...ICON_LAYOUT, "icon-image": "rk", "icon-size": ["interpolate", ["linear"], ["zoom"], 12, 0.8, 16, 1] },
  });
  map.addLayer({ id: "olts", type: "symbol", source: NET_SOURCE, filter: kind("olt"), layout: { ...ICON_LAYOUT, "icon-image": "olt" } });
  map.addLayer({
    id: "olt-labels",
    type: "symbol",
    source: NET_SOURCE,
    minzoom: 13,
    filter: kind("olt"),
    layout: { ...ICON_LAYOUT, "icon-image": OLT_LABEL, "icon-anchor": "top", "icon-offset": [0, 14] },
  });
  // Lencana alarm: kanan atas penanda, di atas semua titik
  map.addLayer({
    id: "alarms",
    type: "symbol",
    source: NET_SOURCE,
    filter: ["has", "alarmSeverity"],
    layout: { ...ICON_LAYOUT, "icon-image": expr(ALARM_ICON), "icon-offset": [9, -9] },
  });

  // Halo pilihan: gestur aksen #0A84FF 3px dengan tepi putih (titik hasil cari / popup terbuka)
  map.addSource(SELECTION_SOURCE, { type: "geojson", data: EMPTY_FC });
  map.addLayer({
    id: "selection-casing",
    type: "circle",
    source: SELECTION_SOURCE,
    paint: { "circle-radius": 15, "circle-opacity": 0, "circle-stroke-color": MAP_PAINT.casing, "circle-stroke-width": 6 },
  });
  map.addLayer({
    id: "selection-ring",
    type: "circle",
    source: SELECTION_SOURCE,
    paint: { "circle-radius": 15, "circle-opacity": 0, "circle-stroke-color": MAP_PAINT.selection, "circle-stroke-width": 3 },
  });
}

/** Tampilkan/sembunyikan kelompok layer; lencana alarm hanya untuk jenis titik yang sedang tampil. */
export function applyLayerVisibility(map: MapLibreMap, visible: Record<LayerKey, boolean>) {
  for (const g of LAYER_GROUPS) {
    for (const id of g.ids) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible[g.key] ? "visible" : "none");
  }
  if (map.getLayer("alarms")) {
    const kinds = LAYER_GROUPS.filter((g) => visible[g.key]).map((g) => g.kind);
    map.setFilter("alarms", ["all", ["has", "alarmSeverity"], ["in", ["get", "kind"], ["literal", kinds]]]);
  }
}
