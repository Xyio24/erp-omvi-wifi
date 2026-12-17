/**
 * Peta jaringan: area, OLT, RK, ODP (warna = sisa port), rumah pelanggan (warna = status),
 * garis RK→ODP→rumah, jalur kabel (warna = golongan, tebal = jumlah core), dan pencarian ODP terdekat.
 * Admin/NOC bisa menggambar & mengubah jalur kabel langsung di peta (mode edit kabel).
 * Bisa dibuka terfokus ke sebuah titik + radius coverage (?lat=&lng=&radius=&odp=, dari menu Lead).
 */
import { canEditCables, circlePolygon, type LatLng, type Position, type SnapNode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { GeoJSONSource, LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl } from "maplibre-gl";
import { Crosshair, Layers, LocateFixed, PencilRuler, Plus, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ALARM_COLORS, alarmPopupRow, applyAlarmState, hasAlarms, whenAlarm, withAlarmColor } from "../components/map/alarm-overlay";
import { CableEditor, EDITOR_LAYERS, IDLE_EDITOR, type EditorState } from "../components/map/cable-editor";
import { CableFormDialog, nodeRef, type CableFormTarget } from "../components/map/cable-form";
import { addCableLayers, CABLE_CLASS_META, CABLE_LAYERS, CABLE_SOURCE, cableData, cablePopupHtml, hideCable } from "../components/map/cable-style";
import { EMPTY_FC, esc, MAP_STYLE, NODE_COLORS, ODP_COLORS, popupRow, type GeoJSONData } from "../components/map/maplibre";
import { nodeText, snapNodesFromFeatures } from "../components/map/nodes";
import { Button, Card, Checkbox, Dialog, Spinner } from "../components/ui";
import { api, errorMessage } from "../lib/api";
import { MAP_CENTER } from "../lib/config";
import type { MapSearch } from "../lib/map-search";
import { alarmMapQuery, canViewAlarms } from "./alarms/api";
import { CABLE_KEYS, cablesQuery, mapFeaturesQuery, meQuery, useApiMutation } from "../lib/queries";
import type { CableFeature, CableProperties, FeatureCollection, NearestOdp } from "../lib/types";
import { cn, FASUM_RING_COLOR, formatDate, formatMeters, STATUS_META, type StatusMark } from "../lib/utils";

type LayerKey = "areas" | "cables" | "links" | "customers" | "odps" | "rks" | "olts";
const LAYER_GROUPS: { key: LayerKey; label: string; ids: string[] }[] = [
  { key: "olts", label: "OLT", ids: ["olts"] },
  { key: "rks", label: "RK", ids: ["rks"] },
  { key: "odps", label: "ODP", ids: ["odps"] },
  { key: "customers", label: "Pelanggan", ids: ["customers"] },
  { key: "links", label: "Garis topologi", ids: ["links"] },
  { key: "cables", label: "Kabel", ids: [CABLE_LAYERS.line, CABLE_LAYERS.hit] },
  { key: "areas", label: "Cakupan area", ids: ["areas-fill", "areas-line"] },
];
/** Layer yang bisa diklik untuk popup, urut dari atas. */
const CLICKABLE = ["olts", "rks", "odps", "customers", CABLE_LAYERS.hit];

function popupHtml(p: Record<string, unknown>): string {
  switch (p.kind) {
    case "customer": {
      const status = p.isFasum ? "fasum" : String(p.status);
      // Identitas (ID, nama, paket, jatuh tempo) hanya dikirim server untuk role yang boleh membaca data pelanggan
      const identity = p.code
        ? `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p><p class="mb-1">${esc(p.name)}</p>`
        : `<p class="mb-1 text-sm font-semibold">Rumah pelanggan</p>`;
      const details = p.code
        ? `${popupRow("Paket", p.packageName)}${popupRow("Jatuh tempo", typeof p.nextDueDate === "string" ? formatDate(p.nextDueDate) : null)}`
        : "";
      const link = p.code
        ? `<a href="/customers/${esc(p.id)}" data-customer-id="${esc(p.id)}" class="mt-1.5 inline-block font-medium text-brand-700 hover:underline">Buka profil →</a>`
        : "";
      return `${identity}${popupRow("Status", STATUS_META[status]?.label ?? status)}${details}
        ${popupRow("ODP", p.odpCode ? `${p.odpCode} · port ${p.odpPort}` : null)}${alarmPopupRow(p)}${link}`;
    }
    case "odp":
      return `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p>${popupRow("Terpakai", `${p.usedCount}/${p.totalPorts}`)}${popupRow("Port kosong", p.freeCount)}${alarmPopupRow(p)}`;
    case "rk":
      return `<p class="font-mono text-sm font-semibold">${esc(p.code)}</p>${popupRow("ODP", `${p.odpCount}/8`)}${alarmPopupRow(p)}`;
    case "olt":
      return `<p class="text-sm font-semibold">${esc(p.name)}</p>${popupRow("Model", p.model)}${alarmPopupRow(p)}`;
    default:
      return esc(p.kind);
  }
}

/** Sumber "net" & semua layer peta, urut dari bawah: area, kabel, garis topologi, pelanggan, ODP, RK, OLT. */
function addNetworkLayers(map: MapLibreMap) {
  map.addSource("net", { type: "geojson", data: EMPTY_FC });
  const kind = (k: string) => ["==", ["get", "kind"], k] as ["==", ["get", string], string];

  map.addLayer({ id: "areas-fill", type: "fill", source: "net", filter: kind("area"), paint: { "fill-color": "#0d9488", "fill-opacity": 0.07 } });
  map.addLayer({ id: "areas-line", type: "line", source: "net", filter: kind("area"), paint: { "line-color": "#0d9488", "line-width": 1.5, "line-dasharray": [3, 2] } });
  addCableLayers(map);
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
      // Pembeda selain warna (STATUS_META.mark): Fasum = lingkar tinta, Ditangguhkan = cincin kosong.
      "circle-color": withAlarmColor([
        "case",
        ["all", ["get", "isFasum"], ["!=", ["get", "status"], "terminated"]],
        STATUS_META.fasum!.color,
        ["==", ["get", "status"], "suspended"],
        "#ffffff",
        ["match", ["get", "status"], "active", STATUS_META.active!.color, "isolated", STATUS_META.isolated!.color, "pending_install", STATUS_META.pending_install!.color, STATUS_META.none!.color],
      ]),
      "circle-stroke-color": [
        "case",
        ["all", ["get", "isFasum"], ["!=", ["get", "status"], "terminated"]],
        FASUM_RING_COLOR,
        ["==", ["get", "status"], "suspended"],
        STATUS_META.suspended!.color,
        "#ffffff",
      ],
      "circle-stroke-width": whenAlarm(3, ["case", ["==", ["get", "status"], "suspended"], 2.5, ["all", ["get", "isFasum"], ["!=", ["get", "status"], "terminated"]], 2.5, 1.5]),
    },
  });
  map.addLayer({
    id: "odps",
    type: "circle",
    source: "net",
    filter: kind("odp"),
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 4, 17, 9],
      "circle-color": withAlarmColor(["case", ["<=", ["get", "freeCount"], 0], ODP_COLORS.full, ["<=", ["get", "freeCount"], 2], ODP_COLORS.low, ODP_COLORS.ok]),
      "circle-stroke-color": withAlarmColor("#0f172a"),
      "circle-stroke-width": whenAlarm(4, 2),
    },
  });
  map.addLayer({
    id: "rks",
    type: "circle",
    source: "net",
    filter: kind("rk"),
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 6, 17, 12],
      "circle-color": withAlarmColor(NODE_COLORS.rk),
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": whenAlarm(5, 3),
    },
  });
  map.addLayer({
    id: "olts",
    type: "circle",
    source: "net",
    filter: kind("olt"),
    paint: { "circle-radius": 12, "circle-color": withAlarmColor(NODE_COLORS.olt), "circle-stroke-color": "#99f6e4", "circle-stroke-width": 3 },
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

/** Ujung kabel tersimpan -> SnapNode (lokasi = titik ujung jalur). */
function storedEnd(p: CableProperties, end: "from" | "to", coords: Position[]): SnapNode | null {
  const type = end === "from" ? p.fromType : p.toType;
  const id = end === "from" ? p.fromId : p.toId;
  if (!type || !id) return null;
  const pos = end === "from" ? coords[0]! : coords[coords.length - 1]!;
  return { type, id, label: (end === "from" ? p.fromLabel : p.toLabel) ?? "(dihapus)", location: { lat: pos[1], lng: pos[0] } };
}

const sameRef = (a: { type: string; id: string } | null, b: { type: string; id: string } | null) =>
  a === b || (a !== null && b !== null && a.type === b.type && a.id === b.id);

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
  const me = useQuery(meQuery);
  // Status alarm NOC (hanya admin/NOC; role lain tidak memanggil API dan peta tampil tanpa alarm)
  const alarmState = useQuery(alarmMapQuery(canViewAlarms(me.data?.roles ?? [])));
  const netData = useMemo(() => (features.data ? applyAlarmState(features.data, alarmState.data) : undefined), [features.data, alarmState.data]);
  const cables = useQuery(cablesQuery);
  const canEdit = canEditCables(me.data?.roles ?? []);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  const focusPopupRef = useRef<Popup | null>(null);
  /** Fokus yang belum dijalankan (dijalankan sekali setelah data peta termuat). */
  const pendingFocusRef = useRef<string | undefined>(focusId);
  /** Data jaringan pertama sudah diterapkan (bingkai peta & fokus URL hanya sekali). */
  const firstDataRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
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
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 640px)").matches);

  // ----- Mode edit kabel -----
  const editorRef = useRef<CableEditor | null>(null);
  const [editMode, setEditMode] = useState(false);
  const editModeRef = useRef(false);
  const [editor, setEditor] = useState<EditorState>(IDLE_EDITOR);
  const [form, setForm] = useState<CableFormTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CableProperties | null>(null);
  const nodes = useMemo(() => snapNodesFromFeatures(features.data), [features.data]);
  const nodesRef = useRef<SnapNode[]>(nodes);
  nodesRef.current = nodes;
  const cablesRef = useRef(cables.data);
  cablesRef.current = cables.data;
  const editingCable = editor.cableId ? cables.data?.features.find((f) => f.properties.id === editor.cableId) : undefined;

  pickModeRef.current = pickMode;
  editModeRef.current = editMode;
  navigateRef.current = navigate;

  const findCable = (id: unknown): CableFeature | undefined => cablesRef.current?.features.find((f) => f.properties.id === id);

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

    map.once("load", () => {
      addNetworkLayers(map);
      editorRef.current = new CableEditor(map, {
        getNodes: () => nodesRef.current,
        onChange: setEditor,
        onDrawFinished: (s) => setForm({ kind: "create", coordinates: s.coordinates, from: s.from, to: s.to, lengthM: s.lengthM }),
      });
      for (const id of CLICKABLE) {
        map.on("mouseenter", id, () => {
          if (editorRef.current?.current.mode !== "drawing") map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", id, () => {
          const drawing = editorRef.current?.current.mode === "drawing";
          map.getCanvas().style.cursor = pickModeRef.current || drawing ? "crosshair" : "";
        });
      }
      setMapReady(true);
    });

    map.on("click", (e) => {
      if (pickModeRef.current) {
        markerRef.current?.remove();
        markerRef.current = new Marker({ color: FOCUS_COLOR }).setLngLat(e.lngLat).addTo(map);
        void lookupNearest({ lat: e.lngLat.lat, lng: e.lngLat.lng });
        return;
      }
      const layers = [...EDITOR_LAYERS, ...CLICKABLE].filter((id) => map.getLayer(id));
      const hits = map.queryRenderedFeatures(e.point, { layers });
      const top = hits[0];

      if (editModeRef.current) {
        // Mode edit: klik kabel = pilih kabel untuk diubah (titik editor & mode gambar diurus CableEditor)
        const ed = editorRef.current;
        if (!ed || ed.current.mode === "drawing" || (top && EDITOR_LAYERS.includes(top.layer.id))) return;
        const hit = hits.find((f) => f.layer.id === CABLE_LAYERS.hit);
        const cable = hit && findCable(hit.properties.id);
        if (cable && cable.properties.id !== ed.current.cableId) {
          if (ed.current.mode === "editing" && ed.current.dirty) {
            toast.info("Simpan atau batalkan perubahan jalur kabel ini dulu");
            return;
          }
          const coords = cable.geometry.coordinates;
          ed.startEditing({ id: cable.properties.id, coordinates: coords, from: storedEnd(cable.properties, "from", coords), to: storedEnd(cable.properties, "to", coords) });
          return;
        }
        // Sedang mengubah kabel: klik lain tidak membuka popup
        if (ed.current.mode === "editing" || cable) return;
      }

      if (!top || EDITOR_LAYERS.includes(top.layer.id)) return;
      // Data kabel diambil dari respons API (properti hasil tile MapLibre bisa kehilangan nilai null)
      const html =
        top.layer.id === CABLE_LAYERS.hit
          ? (() => {
              const cable = findCable(top.properties.id);
              return cable ? cablePopupHtml(cable.properties) : null;
            })()
          : popupHtml(top.properties);
      if (html) new Popup({ maxWidth: "280px" }).setLngLat(e.lngLat).setHTML(`<div class="space-y-0.5 text-xs">${html}</div>`).addTo(map);
    });

    return () => {
      root.removeEventListener("click", onLinkClick);
      editorRef.current?.destroy();
      editorRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ?customer= berubah saat peta sudah terbuka: fokus ulang
  useEffect(() => {
    pendingFocusRef.current = focusId;
  }, [focusId]);

  // Isi / perbarui data jaringan
  useEffect(() => {
    const map = mapRef.current;
    const data = netData;
    if (!map || !mapReady || !data) return;
    const src = map.getSource("net");
    if (src instanceof GeoJSONSource) void src.setData(data as unknown as GeoJSONData);
    if (!firstDataRef.current) {
      firstDataRef.current = true;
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
  }, [netData, focusId, mapReady]);

  // Isi / perbarui jalur kabel
  useEffect(() => {
    const src = mapReady ? mapRef.current?.getSource(CABLE_SOURCE) : undefined;
    if (src instanceof GeoJSONSource) void src.setData(cableData(cables.data));
  }, [cables.data, mapReady]);

  // Kabel yang sedang diedit disembunyikan dari layer biasa (editor menggambar salinannya)
  useEffect(() => {
    if (mapReady && mapRef.current) hideCable(mapRef.current, editor.cableId);
  }, [editor.cableId, mapReady]);

  // Fokus berubah saat peta sudah tampil (mis. kembali lalu membuka tautan lain)
  useEffect(() => {
    const map = mapRef.current;
    const data = features.data;
    if (!map || !data || !firstDataRef.current) return;
    if (!focus) {
      focusMarkerRef.current?.remove();
      const src = map.getSource("focus");
      if (src instanceof GeoJSONSource) void src.setData(EMPTY_FC);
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
    if (!map || !mapReady) return;
    for (const g of LAYER_GROUPS) {
      for (const id of g.ids) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible[g.key] ? "visible" : "none");
      }
    }
  }, [visible, mapReady]);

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

  function enterEditMode() {
    setPickMode(false);
    setVisible((v) => ({ ...v, cables: true }));
    setEditMode(true);
  }
  function exitEditMode() {
    editorRef.current?.stop();
    setEditMode(false);
  }

  const savePath = useApiMutation({
    fn: () => {
      const cable = editingCable!.properties;
      const coords = editingCable!.geometry.coordinates;
      const from = nodeRef(editor.from);
      const to = nodeRef(editor.to);
      // Ujung yang tidak berubah tidak dikirim (node lama mungkin sudah dihapus)
      return api<CableFeature>(`/cables/${cable.id}`, {
        method: "PATCH",
        body: {
          path: { type: "LineString", coordinates: editor.coordinates },
          ...(sameRef(from, nodeRef(storedEnd(cable, "from", coords))) ? {} : { from }),
          ...(sameRef(to, nodeRef(storedEnd(cable, "to", coords))) ? {} : { to }),
        },
      });
    },
    invalidate: CABLE_KEYS,
    success: "Jalur kabel disimpan",
    onSuccess: () => editorRef.current?.stop(),
  });

  const deleteCable = useApiMutation({
    fn: (id: string) => api(`/cables/${id}`, { method: "DELETE" }),
    invalidate: CABLE_KEYS,
    success: "Jalur kabel dihapus",
    onSuccess: () => {
      setConfirmDelete(null);
      editorRef.current?.stop();
    },
  });

  const counts = (features.data?.features ?? []).reduce<Record<string, number>>((acc, f) => {
    acc[f.properties.kind] = (acc[f.properties.kind] ?? 0) + 1;
    return acc;
  }, {});
  counts.cable = cables.data?.features.length ?? 0;
  const layerKind: Record<LayerKey, string> = { areas: "area", cables: "cable", links: "link", customers: "customer", odps: "odp", rks: "rk", olts: "olt" };

  return (
    <div className="relative h-full min-h-[480px]">
      {/* Inline style: CSS MapLibre (.maplibregl-map { position: relative }) tidak ber-layer sehingga mengalahkan
          utilitas Tailwind v4 "absolute"; tanpa ini tinggi peta 0 px dan kanvas tidak terlihat. */}
      <div ref={container} style={{ position: "absolute", inset: 0 }} />

      <div className="absolute left-3 top-3 z-10 flex max-h-[calc(100%-1.5rem)] w-72 max-w-[calc(100%-4.5rem)] flex-col gap-2 overflow-y-auto">
        <Card className="shrink-0 overflow-hidden">
          <button
            className="flex w-full items-center justify-between px-4 py-2.5 text-sm font-semibold text-slate-800"
            onClick={() => setPanelOpen((v) => !v)}
          >
            <span className="inline-flex items-center gap-2">
              <Layers className="size-4" /> Layer peta
            </span>
            {features.isFetching || cables.isFetching ? (
              <Spinner className="size-4" />
            ) : (
              <span className="text-xs font-normal text-slate-400">{panelOpen ? "tutup" : "buka"}</span>
            )}
          </button>
          {panelOpen && (
            <div className="space-y-3 border-t border-slate-100 px-4 py-3">
              {features.isError && <p className="text-xs text-red-600">{errorMessage(features.error)}</p>}
              {cables.isError && <p className="text-xs text-red-600">Kabel: {errorMessage(cables.error)}</p>}
              <div className="grid grid-cols-2 gap-x-2 gap-y-1.5">
                {LAYER_GROUPS.map((g) => (
                  <Checkbox
                    key={g.key}
                    label={
                      <span>
                        {g.label} <span className="text-xs text-slate-400">{counts[layerKind[g.key]] ?? 0}</span>
                      </span>
                    }
                    checked={visible[g.key]}
                    disabled={g.key === "cables" && editMode}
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
                {hasAlarms(alarmState.data) && (
                  <>
                    <p className="pt-1 font-medium text-slate-700">Alarm NOC</p>
                    <div className="flex gap-3">
                      <Legend color={ALARM_COLORS.severe} label="mayor/kritis" />
                      <Legend color={ALARM_COLORS.minor} label="minor/info" />
                    </div>
                  </>
                )}
                <p className="pt-1 font-medium text-slate-700">Pelanggan</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {(["active", "isolated", "pending_install", "fasum"] as const).map((k) => (
                    <Legend key={k} color={STATUS_META[k]!.color} label={STATUS_META[k]!.label} mark={STATUS_META[k]!.mark} />
                  ))}
                </div>
                <p className="pt-1 font-medium text-slate-700">Kabel (tebal = jumlah core)</p>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {Object.values(CABLE_CLASS_META).map((m) => (
                    <LineLegend key={m.label} color={m.color} label={m.label} />
                  ))}
                </div>
              </div>
              <div className="flex gap-2 border-t border-slate-100 pt-3">
                <Button size="sm" variant={pickMode ? "primary" : "outline"} className="flex-1" disabled={editMode} onClick={() => setPickMode((v) => !v)}>
                  <Crosshair className="size-3.5" /> {pickMode ? "Klik titik di peta…" : "Cari ODP terdekat"}
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => {
                    void features.refetch();
                    void cables.refetch();
                  }}
                  title="Muat ulang data"
                  aria-label="Muat ulang data"
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </Card>

        {canEdit && (
          <Card className="shrink-0 space-y-2 px-4 py-3 text-sm">
            {!editMode ? (
              <Button size="sm" variant="outline" className="w-full justify-center" onClick={enterEditMode} disabled={!mapReady}>
                <PencilRuler className="size-3.5" /> Ubah jalur kabel
              </Button>
            ) : editor.mode === "idle" ? (
              <>
                <p className="font-semibold text-slate-800">Mode edit kabel</p>
                <p className="text-xs text-slate-500">Klik/ketuk kabel untuk mengubah jalur atau datanya, atau gambar kabel baru.</p>
                <div className="flex gap-2">
                  <Button size="sm" className="flex-1" onClick={() => editorRef.current?.startDrawing()}>
                    <Plus className="size-3.5" /> Gambar kabel
                  </Button>
                  <Button size="sm" variant="outline" onClick={exitEditMode}>
                    Selesai
                  </Button>
                </div>
              </>
            ) : editor.mode === "drawing" ? (
              <>
                <p className="font-semibold text-slate-800">Menggambar kabel baru</p>
                <p className="text-xs text-slate-500">
                  Klik/ketuk peta untuk menambah titik; klik ganda atau tombol Simpan untuk mengakhiri. Ujung yang berjarak ≤ 15 m dari OLT/RK/ODP
                  otomatis tersambung.
                </p>
                <p className="text-xs text-slate-700">
                  {editor.coordinates.length} titik · ≈ {formatMeters(editor.lengthM)}
                  {editor.from && <> · dari {nodeText(editor.from)}</>}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={editor.coordinates.length < 2} onClick={() => editorRef.current?.finishDrawing()}>
                    Simpan…
                  </Button>
                  <Button size="sm" variant="outline" disabled={!editor.coordinates.length} onClick={() => editorRef.current?.removePoint()}>
                    <Undo2 className="size-3.5" /> Urungkan
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => editorRef.current?.stop()}>
                    Batal
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p className="font-semibold text-slate-800">{editingCable?.properties.name ?? "Kabel tanpa nama"}</p>
                <p className="text-xs text-slate-500">
                  Geser titik untuk mengubah jalur, geser titik kecil di tengah ruas untuk menambah titik, atau klik titik lalu "Hapus titik".
                </p>
                <p className="text-xs text-slate-700">
                  {editor.coordinates.length} titik · ≈ {formatMeters(editor.lengthM)}
                  <br />
                  {nodeText(editor.from)} → {nodeText(editor.to)}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={!editor.dirty || !editingCable} loading={savePath.isPending} onClick={() => savePath.mutate(undefined)}>
                    Simpan jalur
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={editor.selectedVertex === null || editor.coordinates.length <= 2}
                    onClick={() => editorRef.current?.removePoint()}
                  >
                    Hapus titik
                  </Button>
                  <Button size="sm" variant="outline" disabled={!editingCable} onClick={() => editingCable && setForm({ kind: "edit", cable: editingCable.properties })}>
                    Ubah data
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-700 hover:bg-red-50"
                    disabled={!editingCable}
                    onClick={() => editingCable && setConfirmDelete(editingCable.properties)}
                  >
                    <Trash2 className="size-3.5" /> Hapus
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => editorRef.current?.stop()}>
                    {editor.dirty ? "Batalkan" : "Tutup"}
                  </Button>
                </div>
              </>
            )}
          </Card>
        )}

        {nearest && (
          <Card className="shrink-0 px-4 py-3 text-sm">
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

      {form && (
        <CableFormDialog
          target={form}
          onClose={() => setForm(null)}
          onSaved={() => {
            if (form.kind === "create") editorRef.current?.stop();
            setForm(null);
          }}
        />
      )}

      <Dialog
        open={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        title="Hapus jalur kabel?"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmDelete(null)}>
              Batal
            </Button>
            <Button variant="danger" loading={deleteCable.isPending} onClick={() => confirmDelete && deleteCable.mutate(confirmDelete.id)}>
              <Trash2 className="size-4" /> Hapus
            </Button>
          </>
        }
      >
        {confirmDelete && (
          <p className="text-sm text-slate-700">
            Kabel <span className="font-semibold">{confirmDelete.name ?? "tanpa nama"}</span> ({formatMeters(confirmDelete.lengthM ?? confirmDelete.pathLengthM)}) akan
            dihapus dari peta. Penghapusan tercatat di audit log.
          </p>
        )}
      </Dialog>
    </div>
  );
}

function Legend({ color, label, ring, mark = "solid" }: { color: string; label: string; ring?: boolean; mark?: StatusMark }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={cn("size-2.5 rounded-full", (ring || mark === "outline") && "ring-2 ring-ink", mark === "ring" && "ring-2")}
        style={mark === "ring" ? { backgroundColor: "#ffffff", ["--tw-ring-color" as string]: color } : { backgroundColor: color }}
      />
      {label}
    </span>
  );
}

function LineLegend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className="h-1 w-4 rounded-full" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}
