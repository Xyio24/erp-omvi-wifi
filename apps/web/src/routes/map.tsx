/**
 * Peta jaringan: area, OLT, RK, ODP (bentuk + isi = sisa port), rumah pelanggan (bentuk + glyph = status layanan),
 * garis RK ke ODP ke rumah, jalur kabel (tebal dan pola = golongan), lencana alarm NOC, pencarian titik, dan ODP
 * terdekat. Admin/NOC bisa menggambar & mengubah jalur kabel langsung di peta (mode ubah kabel).
 * Bisa dibuka terfokus ke sebuah titik + radius coverage (?lat=&lng=&radius=&odp=, dari menu Lead) atau ke rumah
 * pelanggan (?customer=, dari profil).
 *
 * Tata letak (rencana 6, "Map"): kanvas penuh di bawah bilah atas kaca adalah isi halaman. Satu panel kaca kontrol
 * (desktop: kiri atas; HP: lembar bawah), chip kaca "Keterangan" yang membuka legenda padat, pemberitahuan galat
 * dan kosong di atas peta, h1 tersembunyi visual. Cat penanda: components/map/map-paint.ts (rencana 2.5).
 */
import { canEditCables, circlePolygon, type LatLng, type Position, type SnapNode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { GeoJSONSource, LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl, type MapGeoJSONFeature, type PointLike } from "maplibre-gl";
import { ChevronDown, ChevronUp, Crosshair, ListTree, PencilRuler, Plus, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { applyAlarmState, hasAlarms } from "../components/map/alarm-overlay";
import { CableEditor, EDITOR_LAYERS, IDLE_EDITOR, type EditorState } from "../components/map/cable-editor";
import { CableFormDialog, nodeRef, type CableFormTarget } from "../components/map/cable-form";
import { CABLE_LAYERS, CABLE_SOURCE, cableData, cablePopupHtml, hideCable } from "../components/map/cable-style";
import { MapLegend } from "../components/map/map-legend";
import { EMPTY_FC, MAP_STYLE, moveCamera, type GeoJSONData } from "../components/map/maplibre";
import { addNetworkLayers, applyLayerVisibility, CLICKABLE, LAYER_GROUPS, SELECTION_SOURCE, type LayerKey } from "../components/map/network-layers";
import { nodeText, snapNodesFromFeatures } from "../components/map/nodes";
import { popupHtml } from "../components/map/popups";
import { Button, buttonClass, Checkbox, ErrorState, focusWhenLost, GlassSurface, Input, Spinner, StatusGlyph } from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { api, errorMessage } from "../lib/api";
import { MAP_CENTER } from "../lib/config";
import { searchMapFeatures, type MapSearch, type MapSearchHit } from "../lib/map-search";
import { usePageTitle } from "../lib/page-title";
import { MAP_PAINT, PALETTE } from "../lib/palette";
import { CABLE_KEYS, cablesQuery, mapFeaturesQuery, meQuery, useApiMutation } from "../lib/queries";
import type { CableFeature, CableProperties, FeatureCollection, NearestOdp } from "../lib/types";
import { MOBILE_QUERY, useMediaQuery } from "../lib/use-media-query";
import { cn, formatMeters } from "../lib/utils";
import { alarmMapQuery, canViewAlarms } from "./alarms/api";

/** Kotak klik ±10px di sekitar titik ketuk: penanda kecil tetap mudah dipilih dengan jari. */
const HIT_PX = 10;

/** Bahasa kontrol bawaan MapLibre. */
const MAP_LOCALE = {
  "Map.Title": "Peta jaringan",
  "NavigationControl.ZoomIn": "Perbesar",
  "NavigationControl.ZoomOut": "Perkecil",
  "NavigationControl.ResetBearing": "Arahkan ke utara",
  "AttributionControl.ToggleAttribution": "Tampilkan sumber peta",
  "AttributionControl.MapFeedback": "Masukan peta",
  "Popup.Close": "Tutup info titik",
  "ScaleControl.Meters": "m",
  "ScaleControl.Kilometers": "km",
};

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
    const before = map.getLayer("customers-inactive") ? "customers-inactive" : undefined;
    // Coverage: isian aksen 8% dan tepi putus-putus primary-strong 1,5px (gestur "di sini", rencana 2.5)
    map.addLayer({ id: "focus-fill", type: "fill", source: "focus", paint: { "fill-color": MAP_PAINT.coverageFill } }, before);
    map.addLayer({ id: "focus-line", type: "line", source: "focus", paint: { "line-color": MAP_PAINT.coverageEdge, "line-width": 1.5, "line-dasharray": [3, 2] } }, before);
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

/** Titik pusat fitur titik (lencana alarm dan penanda); null untuk garis/area. */
function pointOf(f: MapGeoJSONFeature): [number, number] | null {
  return f.geometry.type === "Point" ? (f.geometry.coordinates as [number, number]) : null;
}

/** Pilih fitur teratas dari hasil kotak klik: prioritas layer (CLICKABLE), lalu yang terdekat ke titik ketuk. */
function pickHit(map: MapLibreMap, hits: MapGeoJSONFeature[], at: { x: number; y: number }): MapGeoJSONFeature | undefined {
  const rank = (f: MapGeoJSONFeature) => {
    const i = CLICKABLE.indexOf(f.layer.id);
    return i < 0 ? CLICKABLE.length : i;
  };
  const dist = (f: MapGeoJSONFeature) => {
    const c = pointOf(f);
    if (!c) return 0;
    const p = map.project(c);
    return Math.hypot(p.x - at.x, p.y - at.y);
  };
  return [...hits].sort((a, b) => rank(a) - rank(b) || dist(a) - dist(b))[0];
}

export function MapPage() {
  usePageTitle("Peta Jaringan");
  const phone = useMediaQuery(MOBILE_QUERY);
  const { confirm } = useConfirm();
  // ?customer= (dari profil pelanggan) atau ?lat=&lng=&radius=&odp= (dari menu Lead)
  const search = useSearch({ from: "/app/map" });
  const focusId = search.customer;
  const focus = search.lat !== undefined && search.lng !== undefined ? { lat: search.lat, lng: search.lng, radius: search.radius, odp: search.odp } : null;
  const focusKey = focus ? JSON.stringify(focus) : "";
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const focusMarkerRef = useRef<Marker | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const pickModeRef = useRef(false);
  const features = useQuery(mapFeaturesQuery);
  const me = useQuery(meQuery);
  // Status alarm NOC (hanya admin/NOC; role lain tidak memanggil API dan peta tampil tanpa alarm)
  const alarmsAllowed = canViewAlarms(me.data?.roles ?? []);
  const alarmState = useQuery(alarmMapQuery(alarmsAllowed));
  const netData = useMemo(() => (features.data ? applyAlarmState(features.data, alarmState.data) : undefined), [features.data, alarmState.data]);
  const netDataRef = useRef(netData);
  netDataRef.current = netData;
  const cables = useQuery(cablesQuery);
  const canEdit = canEditCables(me.data?.roles ?? []);
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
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
  const [nearest, setNearest] = useState<{ loading: boolean; items: NearestOdp[]; error?: string; at: LatLng } | null>(null);
  // Desktop: panel kontrol terbuka; HP: lembar bawah tertutup (peta terlihat penuh)
  const [panelOpen, setPanelOpen] = useState(() => typeof window === "undefined" || !window.matchMedia(MOBILE_QUERY).matches);
  // Legenda terbuka di layar lebar (ada ruang); di HP dibuka lewat chip "Keterangan"
  const [legendOpen, setLegendOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  const [query, setQuery] = useState("");
  const ids = { body: useId(), legend: useId(), results: useId(), search: useId() };

  // ----- Mode ubah kabel -----
  const editorRef = useRef<CableEditor | null>(null);
  const [editMode, setEditMode] = useState(false);
  const editModeRef = useRef(false);
  const [editor, setEditor] = useState<EditorState>(IDLE_EDITOR);
  const [form, setForm] = useState<CableFormTarget | null>(null);
  const nodes = useMemo(() => snapNodesFromFeatures(features.data), [features.data]);
  const nodesRef = useRef<SnapNode[]>(nodes);
  nodesRef.current = nodes;
  const cablesRef = useRef(cables.data);
  cablesRef.current = cables.data;
  const editingCable = editor.cableId ? cables.data?.features.find((f) => f.properties.id === editor.cableId) : undefined;
  // Tombol panel kabel sering hilang atau nonaktif setelah dipakai (mode berganti, kabel disimpan atau dihapus, titik
  // dihapus): fokus pindah ke kontrol yang disebut, lalu ke "Gambar kabel", judul panel, atau "Ubah jalur kabel"
  const drawRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const enterRef = useRef<HTMLButtonElement>(null);
  const editHeadingRef = useRef<HTMLHeadingElement>(null);
  const keepEditorFocus = (...prefer: Array<() => HTMLElement | null>) =>
    focusWhenLost(...prefer, () => drawRef.current, () => editHeadingRef.current, () => enterRef.current);

  pickModeRef.current = pickMode;
  editModeRef.current = editMode;
  navigateRef.current = navigate;

  const findCable = (id: unknown): CableFeature | undefined => cablesRef.current?.features.find((f) => f.properties.id === id);

  /** Halo pilihan (gestur aksen) di titik terpilih; null = hapus. */
  function setSelection(center: [number, number] | null) {
    const src = mapRef.current?.getSource(SELECTION_SOURCE);
    if (!(src instanceof GeoJSONSource)) return;
    void src.setData(
      center ? ({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: center }, properties: {} }] } as unknown as GeoJSONData) : EMPTY_FC,
    );
  }

  /** Buka popup di titik; titik (bukan garis) mendapat halo pilihan. */
  function openPopup(map: MapLibreMap, at: [number, number], html: string, select: boolean) {
    popupRef.current?.remove();
    const popup = new Popup({ maxWidth: "300px", focusAfterOpen: true }).setLngLat(at).setHTML(`<div class="text-xs">${html}</div>`).addTo(map);
    popup.on("close", () => {
      if (popupRef.current === popup) {
        popupRef.current = null;
        setSelection(null);
      }
    });
    popupRef.current = popup;
    setSelection(select ? at : null);
  }
  const openPopupRef = useRef(openPopup);
  openPopupRef.current = openPopup;

  // Buat peta sekali
  useEffect(() => {
    if (!container.current) return;
    const map = new MapLibreMap({
      container: container.current,
      style: MAP_STYLE,
      center: [MAP_CENTER.lng, MAP_CENTER.lat],
      zoom: 15,
      attributionControl: { compact: true },
      locale: MAP_LOCALE,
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
    // Escape menutup popup yang terbuka (fokus kembali ke kanvas peta)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !popupRef.current) return;
      popupRef.current.remove();
      map.getCanvas().focus();
    };
    root.addEventListener("click", onLinkClick);
    root.addEventListener("keydown", onKey);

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
        markerRef.current = new Marker({ color: PALETTE.primaryStrong }).setLngLat(e.lngLat).addTo(map);
        void lookupNearest({ lat: e.lngLat.lat, lng: e.lngLat.lng });
        return;
      }
      const box: [PointLike, PointLike] = [
        [e.point.x - HIT_PX, e.point.y - HIT_PX],
        [e.point.x + HIT_PX, e.point.y + HIT_PX],
      ];
      // Titik editor diuji tepat di titik ketuk (kotak lebar akan menangkap titik tetangga saat menggeser)
      const editorHit = map.queryRenderedFeatures(e.point, { layers: EDITOR_LAYERS.filter((id) => map.getLayer(id)) })[0];
      const hits = map.queryRenderedFeatures(box, { layers: CLICKABLE.filter((id) => map.getLayer(id)) });
      const top = pickHit(map, hits, e.point);

      if (editModeRef.current) {
        // Mode ubah: klik kabel = pilih kabel untuk diubah (titik editor & mode gambar diurus CableEditor)
        const ed = editorRef.current;
        if (!ed || ed.current.mode === "drawing" || editorHit) return;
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

      if (!top || editorHit) return;
      if (top.layer.id === CABLE_LAYERS.hit) {
        // Data kabel diambil dari respons API (properti hasil tile MapLibre bisa kehilangan nilai null)
        const cable = findCable(top.properties.id);
        if (cable) openPopupRef.current(map, [e.lngLat.lng, e.lngLat.lat], cablePopupHtml(cable.properties), false);
        return;
      }
      const at = pointOf(top) ?? ([e.lngLat.lng, e.lngLat.lat] as [number, number]);
      openPopupRef.current(map, at, popupHtml(top.properties), true);
    });

    // Lembar bawah di HP menutupi pojok bawah peta: atribusi dan skala naik di atas lembar
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const h = panelRef.current?.offsetHeight ?? 0;
            wrapperRef.current?.style.setProperty("--map-sheet-h", `${h}px`);
          });
    if (panelRef.current) ro?.observe(panelRef.current);

    return () => {
      ro?.disconnect();
      root.removeEventListener("click", onLinkClick);
      root.removeEventListener("keydown", onKey);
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
      const f = data.features.find((x) => x.properties.kind === "customer" && x.properties.id === customerFocus && x.geometry.type === "Point");
      if (f) {
        const center = f.geometry.coordinates as [number, number];
        map.jumpTo({ center, zoom: 18 });
        openPopup(map, center, popupHtml(f.properties), true);
      } else {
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

  // Kabel yang sedang diubah disembunyikan dari layer biasa (editor menggambar salinannya)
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
    focusMarkerRef.current ??= new Marker({ color: PALETTE.primaryStrong });
    applyFocus(map, data, f, focusMarkerRef.current);
    void lookupNearest({ lat: f.lat, lng: f.lng });
  }

  async function lookupNearest(p: LatLng) {
    setNearest({ loading: true, items: [], at: p });
    try {
      const items = await api<NearestOdp[]>(`/topology/odps/nearest?lat=${p.lat}&lng=${p.lng}&limit=5`);
      setNearest({ loading: false, items, at: p });
    } catch (err) {
      setNearest({ loading: false, items: [], error: errorMessage(err), at: p });
    }
  }

  // Tampil/sembunyikan layer
  useEffect(() => {
    if (mapReady && mapRef.current) applyLayerVisibility(mapRef.current, visible);
  }, [visible, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (map) map.getCanvas().style.cursor = pickMode ? "crosshair" : "";
    if (!pickMode) {
      markerRef.current?.remove();
      if (!focusRef.current) setNearest(null);
    }
  }, [pickMode]);

  // Tinggi lembar bawah berubah saat isinya berubah (mode ubah, hasil ODP terdekat)
  useEffect(() => {
    const h = panelRef.current?.offsetHeight ?? 0;
    wrapperRef.current?.style.setProperty("--map-sheet-h", `${h}px`);
  });

  /** Hasil pencarian atau daftar ODP terdekat dipilih: kamera ke titik, popup terbuka, halo pilihan. */
  function goTo(hit: { kind: string; id: string; center: [number, number] }) {
    const map = mapRef.current;
    if (!map) return;
    moveCamera(map, hit.center, 18);
    const f = netDataRef.current?.features.find((x) => x.properties.kind === hit.kind && String(x.properties.id) === hit.id);
    if (f) openPopup(map, hit.center, popupHtml(f.properties), true);
    else setSelection(hit.center);
    if (phone) setPanelOpen(false);
  }

  function enterEditMode() {
    setPickMode(false);
    setVisible((v) => ({ ...v, cables: true }));
    setEditMode(true);
  }
  function exitEditMode() {
    editorRef.current?.stop();
    setEditMode(false);
    focusWhenLost(() => enterRef.current);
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
    onSuccess: () => editorRef.current?.stop(),
  });

  async function askDelete(cable: CableProperties) {
    const ok = await confirm({
      title: "Hapus jalur kabel?",
      message: `Kabel ${cable.name ?? "tanpa nama"} (${formatMeters(cable.lengthM ?? cable.pathLengthM)}) akan dihapus dari peta. Penghapusan tercatat di audit log.`,
      confirmLabel: "Hapus kabel",
      destructive: true,
    });
    if (ok) deleteCable.mutate(cable.id, { onSuccess: () => keepEditorFocus() });
  }

  const counts = (features.data?.features ?? []).reduce<Record<string, number>>((acc, f) => {
    acc[f.properties.kind] = (acc[f.properties.kind] ?? 0) + 1;
    return acc;
  }, {});
  counts.cable = cables.data?.features.length ?? 0;

  const results: MapSearchHit[] = useMemo(() => searchMapFeatures(netData, query), [netData, query]);
  const showAlarms = hasAlarms(alarmState.data);

  // Pemberitahuan di atas peta: satu galat untuk semua data yang gagal (dengan "Coba lagi"), atau keadaan kosong
  const failed = [
    features.isError ? { name: "titik jaringan", error: features.error, retry: () => void features.refetch() } : null,
    cables.isError ? { name: "jalur kabel", error: cables.error, retry: () => void cables.refetch() } : null,
    alarmsAllowed && alarmState.isError ? { name: "status alarm NOC", error: alarmState.error, retry: () => void alarmState.refetch() } : null,
  ].filter((x) => x !== null);
  const pointCount = (features.data?.features ?? []).filter((f) => f.geometry.type === "Point").length;
  const empty = features.isSuccess && pointCount === 0;

  return (
    <div
      ref={wrapperRef}
      // Penuh di bawah bilah atas kaca: peta (isi asli) terlihat lewat kaca bilah atas
      className="omvi-map relative -mt-14 h-[calc(100%+3.5rem)] min-h-[480px] overflow-hidden"
    >
      <h1 className="sr-only">Peta jaringan</h1>
      {/* Inline style: CSS MapLibre (.maplibregl-map { position: relative }) tidak ber-layer sehingga mengalahkan
          utilitas Tailwind v4 "absolute"; tanpa ini tinggi peta 0 px dan kanvas tidak terlihat. */}
      <div ref={container} style={{ position: "absolute", inset: 0 }} />

      {/* Pemberitahuan di atas peta (lapisan isi: padat, bukan kaca) */}
      <div className="pointer-events-none absolute left-3 right-16 top-[7.75rem] z-20 flex flex-col items-center gap-2 sm:left-[22rem] sm:top-[4.25rem]">
        {features.isPending && (
          <p role="status" className="pointer-events-auto inline-flex items-center gap-2 rounded-control bg-surface px-3 py-2 text-sm text-ink shadow-floating">
            <Spinner decorative className="size-4" /> Memuat data peta…
          </p>
        )}
        {failed.length > 0 && (
          <ErrorState
            className="pointer-events-auto w-full max-w-md shadow-floating"
            title="Sebagian data peta gagal dimuat"
            message={`Gagal memuat ${failed.map((f) => f.name).join(", ")}: ${errorMessage(failed[0]!.error)}`}
            onRetry={() => failed.forEach((f) => f.retry())}
          />
        )}
        {empty && (
          <div role="status" className="pointer-events-auto w-full max-w-md rounded-control bg-surface px-4 py-3 text-sm text-ink shadow-floating">
            <p className="font-semibold">Belum ada titik jaringan di peta</p>
            <p className="mt-1 text-ink-muted">Isi koordinat OLT, RK, ODP, atau rumah pelanggan agar tampil di sini.</p>
            <Link to="/topology" className={buttonClass("outline", "sm", "mt-3")}>
              Buka Topologi FTTH
            </Link>
          </div>
        )}
      </div>

      {/* Panel kontrol: satu-satunya panel kaca. Desktop kiri atas, HP lembar bawah. */}
      <GlassSurface
        ref={panelRef}
        as="section"
        aria-label="Kontrol peta"
        className={cn(
          "absolute z-10 flex flex-col overflow-y-auto overscroll-contain shadow-floating",
          "max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[60%] max-sm:rounded-t-sheet-top max-sm:pb-[env(safe-area-inset-bottom)]",
          "sm:left-3 sm:top-[4.25rem] sm:max-h-[calc(100%-5.25rem)] sm:w-80 sm:rounded-control",
        )}
      >
        <div className="space-y-2 px-4 pt-3 pb-2">
          <label htmlFor={ids.search} className="block text-xs font-medium text-ink">
            Cari kode ODP/pelanggan
          </label>
          <Input
            ref={searchRef}
            id={ids.search}
            type="search"
            controlSize="sm"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results[0]) {
                e.preventDefault();
                goTo(results[0]);
              }
            }}
            placeholder="Mis. ODP 1.1.1.1.3 atau nama"
            autoComplete="off"
            aria-describedby={query.trim().length >= 2 ? ids.results : undefined}
          />
          {query.trim().length >= 2 && (
            <div id={ids.results}>
              {results.length === 0 ? (
                <p role="status" className="text-xs text-ink-soft">
                  {features.isPending ? "Data peta masih dimuat…" : "Tidak ada titik yang cocok."}
                </p>
              ) : (
                <ul aria-label="Hasil pencarian" className="divide-y divide-outline overflow-hidden rounded-chip bg-surface">
                  {results.map((r) => (
                    <li key={`${r.kind}:${r.id}`}>
                      <button
                        type="button"
                        onClick={() => goTo(r)}
                        className="flex min-h-10 w-full flex-col justify-center px-3 py-1.5 text-left hover:bg-surface-raised pointer-coarse:min-h-11"
                      >
                        <span className="font-mono text-sm text-ink">{r.label}</span>
                        {r.detail && <span className="text-xs text-ink-muted">{r.detail}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          aria-expanded={panelOpen}
          aria-controls={ids.body}
          onClick={() => setPanelOpen((v) => !v)}
          className="flex min-h-11 w-full shrink-0 items-center justify-between gap-2 border-t border-outline px-4 text-sm font-semibold text-ink hover:bg-surface/60"
        >
          <span className="inline-flex items-center gap-2">
            {/* ListTree = daftar layer bertingkat (area, kabel, titik) */}
            <ListTree className="size-4 text-ink-soft" aria-hidden /> Layer & alat
          </span>
          <span className="inline-flex items-center gap-2">
            {(features.isFetching || cables.isFetching) && <Spinner className="size-4 text-ink-soft" label="Memuat data peta" />}
            {panelOpen ? <ChevronUp className="size-4 text-ink-soft" aria-hidden /> : <ChevronDown className="size-4 text-ink-soft" aria-hidden />}
          </span>
        </button>

        <div id={ids.body} hidden={!panelOpen} className="space-y-3 border-t border-outline px-4 py-3">
          <fieldset>
            <legend className="mb-1 text-xs font-medium text-ink">Tampilkan di peta</legend>
            <div className="grid grid-cols-2 gap-x-2">
              {LAYER_GROUPS.map((g) => (
                <Checkbox
                  key={g.key}
                  label={
                    <span className="text-ink">
                      {g.label} <span className="text-xs text-ink-soft tabular-nums">{counts[g.kind] ?? 0}</span>
                    </span>
                  }
                  checked={visible[g.key]}
                  disabled={g.key === "cables" && editMode}
                  onChange={(e) => setVisible((v) => ({ ...v, [g.key]: e.target.checked }))}
                />
              ))}
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="flex-1" aria-pressed={pickMode} disabled={editMode} onClick={() => setPickMode((v) => !v)}>
              {/* Crosshair = membidik satu titik di peta */}
              <Crosshair className="size-4" aria-hidden /> Cari ODP terdekat
            </Button>
            <Button
              size="icon"
              variant="outline"
              onClick={() => {
                void features.refetch();
                void cables.refetch();
                if (alarmsAllowed) void alarmState.refetch();
              }}
              title="Muat ulang data peta"
              aria-label="Muat ulang data peta"
            >
              <RefreshCw className="size-4" aria-hidden />
            </Button>
          </div>
          {pickMode && (
            <p role="status" className="text-xs text-ink-soft">
              Ketuk titik di peta untuk mencari ODP terdekat yang masih punya port kosong. Tekan tombol lagi untuk berhenti.
            </p>
          )}
          {canEdit && !editMode && (
            <Button ref={enterRef} size="sm" variant="outline" className="w-full" onClick={enterEditMode} disabled={!mapReady}>
              {/* PencilRuler = menggambar dan mengukur jalur */}
              <PencilRuler className="size-4" aria-hidden /> Ubah jalur kabel
            </Button>
          )}
        </div>

        {canEdit && editMode && (
          <div className="space-y-2 border-t border-outline px-4 py-3 text-sm text-ink">
            {editor.mode === "idle" ? (
              <>
                <h2 ref={editHeadingRef} tabIndex={-1} className="font-semibold">
                  Mode ubah kabel
                </h2>
                <p className="text-xs text-ink-soft">Ketuk kabel untuk mengubah jalur atau datanya, atau gambar kabel baru.</p>
                <div className="flex gap-2">
                  <Button
                    ref={drawRef}
                    size="sm"
                    className="flex-1"
                    onClick={() => {
                      editorRef.current?.startDrawing();
                      keepEditorFocus();
                    }}
                  >
                    <Plus className="size-4" aria-hidden /> Gambar kabel
                  </Button>
                  <Button size="sm" variant="outline" onClick={exitEditMode}>
                    Selesai
                  </Button>
                </div>
              </>
            ) : editor.mode === "drawing" ? (
              <>
                <h2 ref={editHeadingRef} tabIndex={-1} className="font-semibold">
                  Menggambar kabel baru
                </h2>
                <p className="text-xs text-ink-soft">
                  Ketuk peta untuk menambah titik; ketuk dua kali atau tombol Simpan untuk mengakhiri. Ujung yang berjarak 15 m atau kurang dari OLT/RK/ODP
                  otomatis tersambung.
                </p>
                <p className="text-xs tabular-nums" role="status">
                  {editor.coordinates.length} titik, kira-kira {formatMeters(editor.lengthM)}
                  {editor.from && <>, dari {nodeText(editor.from)}</>}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={editor.coordinates.length < 2} onClick={() => editorRef.current?.finishDrawing()}>
                    Simpan…
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!editor.coordinates.length}
                    onClick={() => {
                      editorRef.current?.removePoint();
                      keepEditorFocus();
                    }}
                  >
                    <Undo2 className="size-4" aria-hidden /> Urungkan
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      editorRef.current?.stop();
                      keepEditorFocus();
                    }}
                  >
                    Batal
                  </Button>
                </div>
              </>
            ) : (
              <>
                <h2 ref={editHeadingRef} tabIndex={-1} className="font-semibold">
                  {editingCable?.properties.name ?? "Kabel tanpa nama"}
                </h2>
                <p className="text-xs text-ink-soft">Geser titik untuk mengubah jalur, geser titik kecil di tengah ruas untuk menambah titik, atau ketuk titik lalu "Hapus titik".</p>
                <p className="text-xs tabular-nums" role="status">
                  {editor.coordinates.length} titik, kira-kira {formatMeters(editor.lengthM)}
                  <br />
                  Dari {nodeText(editor.from)} ke {nodeText(editor.to)}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    ref={saveRef}
                    size="sm"
                    disabled={!editor.dirty || !editingCable}
                    loading={savePath.isPending}
                    onClick={() => savePath.mutate(undefined, { onSuccess: () => keepEditorFocus() })}
                  >
                    Simpan jalur
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={editor.selectedVertex === null || editor.coordinates.length <= 2}
                    onClick={() => {
                      editorRef.current?.removePoint();
                      keepEditorFocus(() => saveRef.current);
                    }}
                  >
                    Hapus titik
                  </Button>
                  <Button size="sm" variant="outline" disabled={!editingCable} onClick={() => editingCable && setForm({ kind: "edit", cable: editingCable.properties })}>
                    Ubah data
                  </Button>
                  <Button size="sm" variant="outline" className="text-danger" disabled={!editingCable} loading={deleteCable.isPending} onClick={() => editingCable && void askDelete(editingCable.properties)}>
                    <Trash2 className="size-4" aria-hidden /> Hapus kabel
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      editorRef.current?.stop();
                      keepEditorFocus();
                    }}
                  >
                    {editor.dirty ? "Batalkan" : "Tutup"}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}

        {nearest && (
          <div className="space-y-2 border-t border-outline px-4 py-3 text-sm text-ink">
            <h2 className="font-semibold">ODP terdekat dengan port kosong</h2>
            {nearest.loading ? (
              <p role="status" className="inline-flex items-center gap-2 text-xs text-ink-soft">
                <Spinner decorative className="size-4 text-ink-soft" /> Mencari ODP terdekat…
              </p>
            ) : nearest.error ? (
              <div role="alert" className="rounded-chip bg-danger-tint px-3 py-2 text-xs text-ink">
                <p className="flex items-center gap-1.5 font-semibold text-danger-strong">
                  <StatusGlyph shape="square" /> Gagal mencari ODP terdekat
                </p>
                <p className="mt-0.5">{nearest.error}</p>
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void lookupNearest(nearest.at)}>
                  Coba lagi
                </Button>
              </div>
            ) : nearest.items.length === 0 ? (
              <p className="rounded-chip bg-surface px-3 py-2 text-xs text-ink">Tidak ada ODP aktif dengan port kosong yang punya koordinat.</p>
            ) : (
              <ul aria-label="ODP terdekat" className="divide-y divide-outline overflow-hidden rounded-chip bg-surface">
                {nearest.items.map((o) => {
                  const far = o.distanceM > (focus?.radius ?? 250);
                  return (
                    <li key={o.id}>
                      <button
                        type="button"
                        onClick={() => goTo({ kind: "odp", id: o.id, center: [o.location.lng, o.location.lat] })}
                        className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-surface-raised pointer-coarse:min-h-11"
                      >
                        <span className="font-mono text-xs text-ink">{o.code}</span>
                        <span className={cn("inline-flex items-center gap-1 text-xs tabular-nums", far ? "text-warning-ink" : "text-ink-muted")}>
                          {far && <StatusGlyph shape="triangle" />}
                          {formatMeters(o.distanceM)}
                          {far ? " (jauh)" : ""}, {o.freeCount} kosong
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {focus?.radius && !pickMode && <p className="text-xs text-ink-soft">Lingkaran garis putus-putus = radius coverage {focus.radius} m dari titik rumah.</p>}
            <p className="text-xs text-ink-soft">Jarak garis lurus; panjang kabel sebenarnya biasanya lebih jauh.</p>
          </div>
        )}
      </GlassSurface>

      {/* Keterangan: chip kaca yang membuka legenda padat (tidak ada kaca di atas kaca) */}
      <div className="absolute z-10 flex gap-2 max-sm:left-3 max-sm:top-[4.25rem] max-sm:flex-col max-sm:items-start sm:right-3 sm:bottom-12 sm:flex-col-reverse sm:items-end">
        <GlassSurface variant="track" className="rounded-pill shadow-floating">
          <button
            type="button"
            aria-expanded={legendOpen}
            aria-controls={ids.legend}
            onClick={() => setLegendOpen((v) => !v)}
            className="inline-flex min-h-11 items-center gap-2 rounded-pill px-4 text-sm font-semibold text-ink"
          >
            Keterangan
            {legendOpen ? <ChevronUp className="size-4 text-ink-soft" aria-hidden /> : <ChevronDown className="size-4 text-ink-soft" aria-hidden />}
          </button>
        </GlassSurface>
        {/* Wilayah gulir yang bisa difokus: legenda panjang tetap bisa digulir dengan papan ketik (axe scrollable-region-focusable) */}
        <div
          id={ids.legend}
          hidden={!legendOpen}
          role="region"
          aria-label="Keterangan peta"
          tabIndex={0}
          // Tinggi maksimum: berhenti di bawah tombol zoom (bilah 56px + 10px + 2 x 44px) supaya tidak menutupinya
          className="max-h-[calc(100dvh-17.5rem)] w-64 overflow-y-auto rounded-control bg-surface p-3 shadow-floating max-sm:max-h-[40dvh]"
        >
          <MapLegend showAlarms={showAlarms} />
        </div>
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
    </div>
  );
}
