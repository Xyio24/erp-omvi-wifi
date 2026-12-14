/**
 * Peta jaringan: area, OLT, RK, ODP (warna = sisa port), rumah pelanggan (warna = status),
 * garis RK→ODP→rumah, jalur kabel, dan pencarian ODP terdekat dengan port kosong.
 * Bisa dibuka terfokus ke sebuah titik + radius coverage (?lat=&lng=&radius=&odp=, dari menu Lead).
 */
import { circlePolygon, type LatLng } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { Crosshair, Layers, LocateFixed, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button, Card, Checkbox, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { MAP_CENTER } from "../lib/config";
import type { MapSearch } from "../lib/map-search";
import { mapFeaturesQuery } from "../lib/queries";
import type { FeatureCollection, NearestOdp } from "../lib/types";
import { cn, formatDate, STATUS_META } from "../lib/utils";

// MapLibre 6 memuat worker dari file terpisah di samping bundle-nya. Vite tidak ikut menyalin file itu,
// sehingga tanpa baris ini semua layer GeoJSON (ODP, pelanggan, garis) gagal dirender ("Worker failed to load").
setWorkerUrl(maplibreWorkerUrl);

/** Tipe data GeoJSON yang diterima MapLibre (tanpa bergantung pada @types/geojson global). */
type GeoJSONData = Exclude<Parameters<GeoJSONSource["setData"]>[0], string>;

const OSM_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
    },
  },
  layers: [{ id: "osm", type: "raster", source: "osm" }],
};

/** Ganti basemap lewat VITE_MAP_STYLE_URL (mis. style vector MapTiler/self-host). */
const MAP_STYLE: string | StyleSpecification = import.meta.env.VITE_MAP_STYLE_URL || OSM_STYLE;

type LayerKey = "areas" | "cables" | "links" | "customers" | "odps" | "rks" | "olts";
const LAYER_GROUPS: { key: LayerKey; label: string; ids: string[] }[] = [
  { key: "olts", label: "OLT", ids: ["olts"] },
  { key: "rks", label: "RK", ids: ["rks"] },
  { key: "odps", label: "ODP", ids: ["odps"] },
  { key: "customers", label: "Pelanggan", ids: ["customers"] },
  { key: "links", label: "Garis topologi", ids: ["links"] },
  { key: "cables", label: "Jalur kabel", ids: ["cables"] },
  { key: "areas", label: "Cakupan area", ids: ["areas-fill", "areas-line"] },
];
const CLICKABLE = ["olts", "rks", "odps", "customers", "cables"];

const ODP_COLORS = { full: "#dc2626", low: "#d97706", ok: "#16a34a" };

function esc(v: unknown): string {
  return String(v ?? "–").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function popupHtml(p: Record<string, unknown>): string {
  const row = (k: string, v: unknown) => `<div class="flex justify-between gap-4"><span class="text-slate-500">${k}</span><span class="font-medium">${esc(v)}</span></div>`;
  switch (p.kind) {
    case "customer": {
      const status = p.isFasum ? "fasum" : String(p.status);
      // Identitas (ID, nama, paket, jatuh tempo) hanya dikirim server untuk role yang boleh membaca data pelanggan
      const identity = p.code
        ? `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p><p class="mb-1">${esc(p.name)}</p>`
        : `<p class="mb-1 text-sm font-semibold">Rumah pelanggan</p>`;
      const details = p.code
        ? `${row("Paket", p.packageName)}${row("Jatuh tempo", typeof p.nextDueDate === "string" ? formatDate(p.nextDueDate) : null)}`
        : "";
      const link = p.code
        ? `<a href="/customers/${esc(p.id)}" data-customer-id="${esc(p.id)}" class="mt-1.5 inline-block font-medium text-brand-700 hover:underline">Buka profil →</a>`
        : "";
      return `${identity}${row("Status", STATUS_META[status]?.label ?? status)}${details}
        ${row("ODP", p.odpCode ? `${p.odpCode} · port ${p.odpPort}` : null)}${link}`;
    }
    case "odp":
      return `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p>${row("Terpakai", `${p.usedCount}/${p.totalPorts}`)}${row("Port kosong", p.freeCount)}`;
    case "rk":
      return `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p>${row("ODP", `${p.odpCount}/8`)}`;
    case "olt":
      return `<p class="text-sm font-semibold">${esc(p.name)}</p>${row("Model", p.model)}`;
    case "cable":
      return `<p class="text-sm font-semibold">${esc(p.name ?? "Kabel")}</p>${row("Tipe", p.cableType)}${row("Core", p.coreCount)}${row("Panjang", p.lengthM ? `${p.lengthM} m` : null)}`;
    default:
      return esc(p.kind);
  }
}

function addNetworkLayers(map: MapLibreMap, data: FeatureCollection) {
  map.addSource("net", { type: "geojson", data: data as unknown as GeoJSONData });
  const kind = (k: string) => ["==", ["get", "kind"], k] as ["==", ["get", string], string];

  map.addLayer({ id: "areas-fill", type: "fill", source: "net", filter: kind("area"), paint: { "fill-color": "#0d9488", "fill-opacity": 0.07 } });
  map.addLayer({ id: "areas-line", type: "line", source: "net", filter: kind("area"), paint: { "line-color": "#0d9488", "line-width": 1.5, "line-dasharray": [3, 2] } });
  map.addLayer({ id: "cables", type: "line", source: "net", filter: kind("cable"), paint: { "line-color": "#7c3aed", "line-width": 3, "line-opacity": 0.8 } });
  map.addLayer({
    id: "links",
    type: "line",
    source: "net",
    filter: kind("link"),
    paint: {
      "line-color": ["match", ["get", "level"], "rk-odp", "#0f766e", "#64748b"],
      "line-width": ["match", ["get", "level"], "rk-odp", 2, 1],
      "line-opacity": 0.7,
      "line-dasharray": [2, 1.5],
    },
  });
  map.addLayer({
    id: "customers",
    type: "circle",
    source: "net",
    filter: kind("customer"),
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3, 17, 7],
      "circle-color": [
        "case",
        ["all", ["get", "isFasum"], ["!=", ["get", "status"], "terminated"]],
        STATUS_META.fasum!.color,
        ["match", ["get", "status"], "active", STATUS_META.active!.color, "isolated", STATUS_META.isolated!.color, "pending_install", STATUS_META.pending_install!.color, "suspended", STATUS_META.suspended!.color, STATUS_META.none!.color],
      ],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  });
  map.addLayer({
    id: "odps",
    type: "circle",
    source: "net",
    filter: kind("odp"),
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 4, 17, 9],
      "circle-color": ["case", ["<=", ["get", "freeCount"], 0], ODP_COLORS.full, ["<=", ["get", "freeCount"], 2], ODP_COLORS.low, ODP_COLORS.ok],
      "circle-stroke-color": "#0f172a",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "rks",
    type: "circle",
    source: "net",
    filter: kind("rk"),
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 6, 17, 12],
      "circle-color": "#0f766e",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 3,
    },
  });
  map.addLayer({
    id: "olts",
    type: "circle",
    source: "net",
    filter: kind("olt"),
    paint: { "circle-radius": 12, "circle-color": "#0f172a", "circle-stroke-color": "#99f6e4", "circle-stroke-width": 3 },
  });
}

/** Popup pelanggan yang sedang difokuskan (dari tombol "Lihat di peta jaringan" di profil). */
function focusCustomer(map: MapLibreMap, data: FeatureCollection, customerId: string): Popup | null {
  const f = data.features.find((x) => x.properties.kind === "customer" && x.properties.id === customerId);
  if (!f || f.geometry.type !== "Point") return null;
  const center = f.geometry.coordinates as [number, number];
  map.jumpTo({ center, zoom: 18 });
  return new Popup({ maxWidth: "280px" }).setLngLat(center).setHTML(`<div class="space-y-0.5 text-xs">${popupHtml(f.properties)}</div>`).addTo(map);
}

const FOCUS_COLOR = "#2563eb";

/** Titik fokus dari URL: marker, lingkaran radius coverage, lalu bingkai titik (+ ODP yang dipilih). */
function applyFocus(map: MapLibreMap, data: FeatureCollection, focus: Required<Pick<MapSearch, "lat" | "lng">> & MapSearch, marker: Marker) {
  const point: LatLng = { lat: focus.lat, lng: focus.lng };
  marker.setLngLat([point.lng, point.lat]).addTo(map);

  const circle = focus.radius
    ? { type: "FeatureCollection", features: [{ type: "Feature", geometry: circlePolygon(point, focus.radius), properties: {} }] }
    : { type: "FeatureCollection", features: [] };
  const src = map.getSource("focus");
  if (src instanceof GeoJSONSource) {
    void src.setData(circle as unknown as GeoJSONData);
  } else {
    map.addSource("focus", { type: "geojson", data: circle as unknown as GeoJSONData });
    const before = map.getLayer("customers") ? "customers" : undefined;
    map.addLayer({ id: "focus-fill", type: "fill", source: "focus", paint: { "fill-color": FOCUS_COLOR, "fill-opacity": 0.08 } }, before);
    map.addLayer({ id: "focus-line", type: "line", source: "focus", paint: { "line-color": FOCUS_COLOR, "line-width": 2, "line-dasharray": [2, 2] } }, before);
  }

  const odp = focus.odp
    ? data.features.find((f) => f.properties.kind === "odp" && f.properties.id === focus.odp && f.geometry.type === "Point")
    : undefined;
  if (odp) {
    const bounds = new LngLatBounds().extend([point.lng, point.lat]).extend(odp.geometry.coordinates as [number, number]);
    map.fitBounds(bounds, { padding: 100, maxZoom: 18, duration: 0 });
  } else {
    map.jumpTo({ center: [point.lng, point.lat], zoom: 17 });
  }
}

function fitToData(map: MapLibreMap, data: FeatureCollection) {
  const bounds = new LngLatBounds();
  let n = 0;
  for (const f of data.features) {
    if (f.geometry.type === "Point") {
      bounds.extend(f.geometry.coordinates as [number, number]);
      n++;
    }
  }
  if (n > 0) map.fitBounds(bounds, { padding: 60, maxZoom: 17, duration: 0 });
}

export function MapPage() {
  // ?customer= (dari profil pelanggan) atau ?lat=&lng=&radius=&odp= (dari menu Lead)
  const search = useSearch({ from: "/app/map" });
  const focusId = search.customer;
  const focus = search.lat !== undefined && search.lng !== undefined ? { lat: search.lat, lng: search.lng, radius: search.radius, odp: search.odp } : null;
  const focusKey = focus ? JSON.stringify(focus) : "";
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const focusMarkerRef = useRef<Marker | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const pickModeRef = useRef(false);
  const features = useQuery(mapFeaturesQuery);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  const focusPopupRef = useRef<Popup | null>(null);
  /** Fokus yang belum dijalankan (dijalankan sekali setelah data peta termuat). */
  const pendingFocusRef = useRef<string | undefined>(focusId);
  const [visible, setVisible] = useState<Record<LayerKey, boolean>>({
    areas: true,
    cables: true,
    links: true,
    customers: true,
    odps: true,
    rks: true,
    olts: true,
  });
  const [pickMode, setPickMode] = useState(false);
  const [nearest, setNearest] = useState<{ loading: boolean; items: NearestOdp[]; error?: string } | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);

  pickModeRef.current = pickMode;
  navigateRef.current = navigate;

  // Buat peta sekali
  useEffect(() => {
    if (!container.current) return;
    const map = new MapLibreMap({
      container: container.current,
      style: MAP_STYLE,
      center: [MAP_CENTER.lng, MAP_CENTER.lat],
      zoom: 15,
      attributionControl: { compact: true },
    });
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    mapRef.current = map;

    // Link "Buka profil" di popup pelanggan: navigasi di dalam SPA (Ctrl/Cmd+klik tetap membuka tab baru)
    const root = container.current;
    const onLinkClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-customer-id]");
      if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      void navigateRef.current({ to: "/customers/$customerId", params: { customerId: a.dataset.customerId! } });
    };
    root.addEventListener("click", onLinkClick);

    const showPopup = (e: MapLayerMouseEvent) => {
      if (pickModeRef.current) return;
      const f = e.features?.[0];
      if (!f) return;
      new Popup({ maxWidth: "280px" }).setLngLat(e.lngLat).setHTML(`<div class="space-y-0.5 text-xs">${popupHtml(f.properties)}</div>`).addTo(map);
    };
    for (const id of CLICKABLE) {
      map.on("click", id, showPopup);
      map.on("mouseenter", id, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", id, () => (map.getCanvas().style.cursor = pickModeRef.current ? "crosshair" : ""));
    }

    map.on("click", (e) => {
      if (!pickModeRef.current) return;
      markerRef.current?.remove();
      markerRef.current = new Marker({ color: FOCUS_COLOR }).setLngLat(e.lngLat).addTo(map);
      void lookupNearest({ lat: e.lngLat.lat, lng: e.lngLat.lng });
    });

    return () => {
      root.removeEventListener("click", onLinkClick);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ?customer= berubah saat peta sudah terbuka: fokus ulang
  useEffect(() => {
    pendingFocusRef.current = focusId;
  }, [focusId]);

  // Isi / perbarui data
  useEffect(() => {
    const map = mapRef.current;
    const data = features.data;
    if (!map || !data) return;
    const apply = () => {
      const src = map.getSource("net");
      if (src instanceof GeoJSONSource) {
        void src.setData(data as unknown as GeoJSONData);
      } else {
        addNetworkLayers(map, data);
        if (!pendingFocusRef.current) fitToData(map, data);
        // Fokus titik dari URL (menu Lead) diterapkan setelah layer jaringan ada (lingkaran di bawah titik pelanggan)
        const f = focusRef.current;
        if (f) showFocus(map, data, f);
      }
      const customerFocus = pendingFocusRef.current;
      if (customerFocus) {
        pendingFocusRef.current = undefined;
        focusPopupRef.current?.remove();
        focusPopupRef.current = focusCustomer(map, data, customerFocus);
        if (!focusPopupRef.current) {
          fitToData(map, data);
          toast.info("Pelanggan ini belum punya titik lokasi di peta");
        }
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [features.data, focusId]);

  // Fokus berubah saat peta sudah tampil (mis. kembali lalu membuka tautan lain)
  useEffect(() => {
    const map = mapRef.current;
    const data = features.data;
    if (!map || !data || !map.getSource("net")) return;
    if (!focus) {
      focusMarkerRef.current?.remove();
      const src = map.getSource("focus");
      if (src instanceof GeoJSONSource) void src.setData({ type: "FeatureCollection", features: [] } as unknown as GeoJSONData);
      return;
    }
    showFocus(map, data, focus);
    // focusKey mewakili isi `focus` (objek baru tiap render)
  }, [focusKey]);

  function showFocus(map: MapLibreMap, data: FeatureCollection, f: NonNullable<typeof focus>) {
    focusMarkerRef.current ??= new Marker({ color: FOCUS_COLOR });
    applyFocus(map, data, f, focusMarkerRef.current);
    void lookupNearest({ lat: f.lat, lng: f.lng });
  }

  async function lookupNearest(p: LatLng) {
    setNearest({ loading: true, items: [] });
    try {
      const items = await api<NearestOdp[]>(`/topology/odps/nearest?lat=${p.lat}&lng=${p.lng}&limit=5`);
      setNearest({ loading: false, items });
    } catch (err) {
      setNearest({ loading: false, items: [], error: errorMessage(err) });
    }
  }

  // Tampil/sembunyikan layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      for (const g of LAYER_GROUPS) {
        for (const id of g.ids) {
          if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible[g.key] ? "visible" : "none");
        }
      }
    };
    if (map.getSource("net")) apply();
    else map.once("idle", apply);
  }, [visible, features.data]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) map.getCanvas().style.cursor = pickMode ? "crosshair" : "";
    if (!pickMode) {
      markerRef.current?.remove();
      setNearest(null);
    }
  }, [pickMode]);

  function flyTo(item: NearestOdp) {
    mapRef.current?.flyTo({ center: [item.location.lng, item.location.lat], zoom: 18 });
  }

  const counts = (features.data?.features ?? []).reduce<Record<string, number>>((acc, f) => {
    acc[f.properties.kind] = (acc[f.properties.kind] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="relative h-full min-h-[480px]">
      {/* Inline style: CSS MapLibre (.maplibregl-map { position: relative }) tidak ber-layer sehingga mengalahkan
          utilitas Tailwind v4 "absolute"; tanpa ini tinggi peta 0 px dan kanvas tidak terlihat. */}
      <div ref={container} style={{ position: "absolute", inset: 0 }} />

      <div className="absolute left-3 top-3 z-10 flex w-72 max-w-[calc(100%-4.5rem)] flex-col gap-2">
        <Card className="overflow-hidden">
          <button
            className="flex w-full items-center justify-between px-4 py-2.5 text-sm font-semibold text-slate-800"
            onClick={() => setPanelOpen((v) => !v)}
          >
            <span className="inline-flex items-center gap-2">
              <Layers className="size-4" /> Layer peta
            </span>
            {features.isFetching ? <Spinner className="size-4" /> : <span className="text-xs font-normal text-slate-400">{panelOpen ? "tutup" : "buka"}</span>}
          </button>
          {panelOpen && (
            <div className="space-y-3 border-t border-slate-100 px-4 py-3">
              {features.isError && <p className="text-xs text-red-600">{errorMessage(features.error)}</p>}
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                {LAYER_GROUPS.map((g) => (
                  <Checkbox
                    key={g.key}
                    label={
                      <span>
                        {g.label}{" "}
                        <span className="text-xs text-slate-400">
                          {counts[{ areas: "area", cables: "cable", links: "link", customers: "customer", odps: "odp", rks: "rk", olts: "olt" }[g.key]] ?? 0}
                        </span>
                      </span>
                    }
                    checked={visible[g.key]}
                    onChange={(e) => setVisible((v) => ({ ...v, [g.key]: e.target.checked }))}
                  />
                ))}
              </div>
              <div className="space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                <p className="font-medium text-slate-700">ODP (sisa port)</p>
                <div className="flex gap-3">
                  <Legend color={ODP_COLORS.ok} label="> 2" ring />
                  <Legend color={ODP_COLORS.low} label="1–2" ring />
                  <Legend color={ODP_COLORS.full} label="penuh" ring />
                </div>
                <p className="pt-1 font-medium text-slate-700">Pelanggan</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {(["active", "isolated", "pending_install", "fasum"] as const).map((k) => (
                    <Legend key={k} color={STATUS_META[k]!.color} label={STATUS_META[k]!.label} />
                  ))}
                </div>
              </div>
              <div className="flex gap-2 border-t border-slate-100 pt-3">
                <Button size="sm" variant={pickMode ? "primary" : "outline"} className="flex-1" onClick={() => setPickMode((v) => !v)}>
                  <Crosshair className="size-3.5" /> {pickMode ? "Klik titik di peta…" : "Cari ODP terdekat"}
                </Button>
                <Button size="icon" variant="outline" onClick={() => void features.refetch()} title="Muat ulang data" aria-label="Muat ulang data">
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </Card>

        {nearest && (
          <Card className="px-4 py-3 text-sm">
            <p className="mb-2 font-semibold text-slate-800">ODP terdekat dengan port kosong</p>
            {nearest.loading ? (
              <Spinner />
            ) : nearest.error ? (
              <p className="text-xs text-red-600">{nearest.error}</p>
            ) : nearest.items.length === 0 ? (
              <p className="text-xs text-slate-500">Tidak ada ODP aktif dengan port kosong yang punya koordinat.</p>
            ) : (
              <ul className="space-y-1">
                {nearest.items.map((o) => (
                  <li key={o.id}>
                    <button onClick={() => flyTo(o)} className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-slate-100">
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                        <LocateFixed className="size-3 text-slate-400" /> {o.code}
                      </span>
                      <span className={cn("text-xs tabular-nums", o.distanceM > (focus?.radius ?? 250) ? "text-amber-700" : "text-slate-600")}>
                        {o.distanceM} m · {o.freeCount} kosong
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {focus?.radius && !pickMode && (
              <p className="mt-2 text-[11px] text-slate-500">Lingkaran biru = radius coverage {focus.radius} m dari titik rumah.</p>
            )}
            <p className="mt-2 text-[11px] text-slate-400">Jarak garis lurus; panjang kabel aktual biasanya lebih jauh.</p>
          </Card>
        )}
      </div>
    </div>
  );
}

function Legend({ color, label, ring }: { color: string; label: string; ring?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cn("size-2.5 rounded-full", ring && "ring-2 ring-slate-900")} style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}
