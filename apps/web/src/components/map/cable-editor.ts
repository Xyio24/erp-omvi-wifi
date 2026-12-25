/**
 * Editor jalur kabel di atas MapLibre (tanpa library tambahan):
 * - gambar: klik/ketuk menambah titik, klik ganda / tombol "Selesai" mengakhiri;
 * - ubah: geser titik, geser titik tengah ruas untuk menyisipkan titik, pilih titik lalu hapus;
 * - ujung awal/akhir otomatis menempel ke OLT/RK/ODP dalam radius 15 m (from/to ikut terisi).
 * Aturan geometri murni ada di @omvi/core (cables.ts); kelas ini hanya mengurus event & tampilan.
 */
import {
  CABLE_SNAP_RADIUS_M,
  dropConsecutiveDuplicates,
  findNearestNode,
  insertVertex,
  moveVertex,
  pathLengthMeters,
  removeVertex,
  segmentMidpoints,
  snapCableEnds,
  type Position,
  type SnapNode,
} from "@omvi/core";
import { GeoJSONSource, type Map as MapLibreMap, type MapLayerMouseEvent, type MapLayerTouchEvent, type MapMouseEvent, type MapTouchEvent } from "maplibre-gl";
import { PALETTE } from "../../lib/palette";
import { EMPTY_FC, type GeoJSONData } from "./map-shared";

export type EditorMode = "idle" | "drawing" | "editing";

export interface EditorState {
  mode: EditorMode;
  /** Kabel yang sedang diubah (null saat menggambar kabel baru). */
  cableId: string | null;
  coordinates: Position[];
  from: SnapNode | null;
  to: SnapNode | null;
  /** Titik yang dipilih (mode ubah) untuk dihapus. */
  selectedVertex: number | null;
  /** Ada perubahan jalur yang belum disimpan. */
  dirty: boolean;
  lengthM: number;
}

export interface EditableCable {
  id: string;
  coordinates: Position[];
  from: SnapNode | null;
  to: SnapNode | null;
}

const SOURCE = "cable-edit";
const L = {
  line: "cable-edit-line",
  guide: "cable-edit-guide",
  snap: "cable-edit-snap",
  mid: "cable-edit-mid",
  vertex: "cable-edit-vertex",
} as const;
/** Layer milik editor (klik di atasnya bukan klik kabel/titik jaringan). */
export const EDITOR_LAYERS: readonly string[] = Object.values(L);
export const IDLE_EDITOR: EditorState = {
  mode: "idle",
  cableId: null,
  coordinates: [],
  from: null,
  to: null,
  selectedVertex: null,
  dirty: false,
  lengthM: 0,
};
/** Jalur yang sedang diubah: biru aksi (gestur "sedang dipilih", rencana 2.5); ujung tersambung: hijau status. */
export const EDIT_COLOR = PALETTE.primaryStrong;
const SNAP_COLOR = PALETTE.success;
const VERTEX_FILL = PALETTE.surface;
/** Klik kedua dari klik ganda jatuh di (hampir) titik yang sama: abaikan. */
const SAME_CLICK_PX = 6;

const IDLE = IDLE_EDITOR;

type PointerEvent = MapMouseEvent | MapTouchEvent;

export class CableEditor {
  private state: EditorState = IDLE;
  private cursor: Position | null = null;
  private hoverSnap: SnapNode | null = null;
  private drag: { index: number; moved: boolean; start: { x: number; y: number } } | null = null;
  private readonly unbind: (() => void)[] = [];

  constructor(
    private readonly map: MapLibreMap,
    private readonly opts: {
      /** OLT/RK/ODP terbaru untuk penempelan ujung. */
      getNodes: () => SnapNode[];
      onChange: (s: EditorState) => void;
      /** Gambar selesai (minimal 2 titik): buka form data kabel. */
      onDrawFinished: (s: EditorState) => void;
    },
  ) {
    this.addLayers();
    this.bind();
  }

  get current(): EditorState {
    return this.state;
  }

  // -------------------------------------------------------------------------
  // Aksi dari toolbar
  // -------------------------------------------------------------------------

  startDrawing() {
    this.map.doubleClickZoom.disable();
    this.set({ ...IDLE, mode: "drawing" });
  }

  startEditing(cable: EditableCable) {
    this.map.doubleClickZoom.enable();
    this.set({ ...IDLE, mode: "editing", cableId: cable.id, coordinates: cable.coordinates.map((p): Position => [p[0], p[1]]), from: cable.from, to: cable.to });
  }

  /** Hapus titik terakhir (menggambar) atau titik yang dipilih (mengubah). */
  removePoint() {
    const s = this.state;
    if (s.mode === "drawing" && s.coordinates.length) {
      const coordinates = s.coordinates.slice(0, -1);
      this.set({ ...s, coordinates, from: coordinates.length ? s.from : null, to: null });
    } else if (s.mode === "editing" && s.selectedVertex !== null && s.coordinates.length > 2) {
      const i = s.selectedVertex;
      const wasEnd = i === 0 ? "from" : i === s.coordinates.length - 1 ? "to" : null;
      let next: EditorState = { ...s, coordinates: removeVertex(s.coordinates, i), selectedVertex: null, dirty: true };
      if (wasEnd) next = this.resnapEnd(next, wasEnd);
      this.set(next);
    }
  }

  /** Akhiri gambar: buang titik kembar, tempelkan ujung ke node terdekat. */
  finishDrawing(): boolean {
    const s = this.state;
    if (s.mode !== "drawing") return false;
    const coords = dropConsecutiveDuplicates(s.coordinates);
    if (coords.length < 2) return false;
    const snapped = snapCableEnds(coords, this.opts.getNodes(), CABLE_SNAP_RADIUS_M);
    if (snapped.coordinates.length < 2) return false;
    this.cursor = null;
    this.hoverSnap = null;
    this.set({ ...s, coordinates: snapped.coordinates, from: snapped.from, to: snapped.to, dirty: true });
    this.opts.onDrawFinished(this.state);
    return true;
  }

  /** Kembali ke mode idle tanpa menyimpan. */
  stop() {
    this.map.doubleClickZoom.enable();
    this.cursor = null;
    this.hoverSnap = null;
    this.drag = null;
    this.set(IDLE);
  }

  destroy() {
    for (const off of this.unbind) off();
    this.unbind.length = 0;
    for (const id of Object.values(L)) if (this.map.getLayer(id)) this.map.removeLayer(id);
    if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE);
    this.map.doubleClickZoom.enable();
  }

  // -------------------------------------------------------------------------
  // Event peta
  // -------------------------------------------------------------------------

  private bind() {
    const on = <T>(type: string, layerOrFn: string | ((e: T) => void), fn?: (e: T) => void) => {
      const m = this.map as unknown as {
        on: (...a: unknown[]) => void;
        off: (...a: unknown[]) => void;
      };
      if (typeof layerOrFn === "string") {
        m.on(type, layerOrFn, fn);
        this.unbind.push(() => m.off(type, layerOrFn, fn));
      } else {
        m.on(type, layerOrFn);
        this.unbind.push(() => m.off(type, layerOrFn));
      }
    };

    on<MapMouseEvent>("click", (e) => this.onClick(e));
    on<MapMouseEvent>("dblclick", (e) => {
      if (this.state.mode !== "drawing") return;
      e.preventDefault();
      this.finishDrawing();
    });
    on<MapMouseEvent>("mousemove", (e) => this.onMove(e));
    on<MapLayerMouseEvent>("mousedown", L.vertex, (e) => this.onVertexDown(e));
    on<MapLayerTouchEvent>("touchstart", L.vertex, (e) => this.onVertexDown(e));
    on<MapLayerMouseEvent>("mousedown", L.mid, (e) => this.onMidDown(e));
    on<MapLayerTouchEvent>("touchstart", L.mid, (e) => this.onMidDown(e));
    const key = (e: KeyboardEvent) => this.onKey(e);
    window.addEventListener("keydown", key);
    this.unbind.push(() => window.removeEventListener("keydown", key));
    for (const id of [L.vertex, L.mid]) {
      on<MapLayerMouseEvent>("mouseenter", id, () => {
        if (this.state.mode === "editing") this.map.getCanvas().style.cursor = "move";
      });
      on<MapLayerMouseEvent>("mouseleave", id, () => {
        if (this.state.mode === "editing" && !this.drag) this.map.getCanvas().style.cursor = "";
      });
    }
  }

  private onClick(e: MapMouseEvent) {
    const s = this.state;
    if (s.mode === "editing") {
      // Klik di luar titik: batalkan pilihan titik
      if (s.selectedVertex !== null && !this.hitTest(e, [L.vertex, L.mid])) this.set({ ...s, selectedVertex: null });
      return;
    }
    if (s.mode !== "drawing") return;
    let p: Position = [e.lngLat.lng, e.lngLat.lat];
    const last = s.coordinates[s.coordinates.length - 1];
    if (last) {
      const a = this.map.project(last);
      if (Math.hypot(a.x - e.point.x, a.y - e.point.y) < SAME_CLICK_PX) return;
    }
    let from = s.from;
    if (!s.coordinates.length) {
      // Titik pertama langsung menempel ke node terdekat
      const near = findNearestNode({ lat: p[1], lng: p[0] }, this.opts.getNodes(), CABLE_SNAP_RADIUS_M);
      if (near) {
        p = [near.node.location.lng, near.node.location.lat];
        from = near.node;
      }
    }
    // Titik baru setelah gambar sempat diakhiri: ujung akhir lama tidak berlaku lagi
    this.set({ ...s, coordinates: [...s.coordinates, p], from, to: null, dirty: true });
  }

  private onKey(e: KeyboardEvent) {
    const s = this.state;
    if (s.mode === "idle" || e.defaultPrevented) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
    if (document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") {
      if (s.mode === "drawing") this.stop();
      else if (s.selectedVertex !== null) this.set({ ...s, selectedVertex: null });
    } else if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      this.removePoint();
    } else if (e.key === "Enter" && s.mode === "drawing") {
      e.preventDefault();
      this.finishDrawing();
    }
  }

  private onMove(e: MapMouseEvent) {
    const s = this.state;
    if (this.drag || s.mode !== "drawing") return;
    this.cursor = [e.lngLat.lng, e.lngLat.lat];
    this.hoverSnap = findNearestNode({ lat: e.lngLat.lat, lng: e.lngLat.lng }, this.opts.getNodes(), CABLE_SNAP_RADIUS_M)?.node ?? null;
    this.map.getCanvas().style.cursor = "crosshair";
    this.render();
  }

  private onVertexDown(e: MapLayerMouseEvent | MapLayerTouchEvent) {
    if (this.state.mode !== "editing") return;
    const index = Number(e.features?.[0]?.properties?.index);
    if (!Number.isInteger(index)) return;
    e.preventDefault(); // cegah peta ikut tergeser
    this.beginDrag(index, e);
  }

  private onMidDown(e: MapLayerMouseEvent | MapLayerTouchEvent) {
    const s = this.state;
    if (s.mode !== "editing") return;
    const index = Number(e.features?.[0]?.properties?.index);
    if (!Number.isInteger(index)) return;
    e.preventDefault();
    // Titik tengah ruas index -> titik baru di posisi index + 1
    this.state = { ...s, coordinates: insertVertex(s.coordinates, index + 1, [e.lngLat.lng, e.lngLat.lat]), selectedVertex: null, dirty: true };
    this.beginDrag(index + 1, e);
    this.emit();
  }

  private beginDrag(index: number, e: PointerEvent) {
    this.drag = { index, moved: false, start: { x: e.point.x, y: e.point.y } };
    this.map.getCanvas().style.cursor = "grabbing";
    const touch = e.type.startsWith("touch");
    const move = (ev: PointerEvent) => this.onDrag(ev);
    const end = () => {
      this.map.off(touch ? "touchmove" : "mousemove", move);
      this.onDragEnd();
    };
    this.map.on(touch ? "touchmove" : "mousemove", move);
    this.map.once(touch ? "touchend" : "mouseup", end);
  }

  private onDrag(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    // Getaran kecil saat klik bukan geseran (klik titik = memilih titik)
    if (!d.moved && Math.hypot(e.point.x - d.start.x, e.point.y - d.start.y) < 3) return;
    const s = this.state;
    const isEnd = d.index === 0 || d.index === s.coordinates.length - 1;
    this.hoverSnap = isEnd ? (findNearestNode({ lat: e.lngLat.lat, lng: e.lngLat.lng }, this.opts.getNodes(), CABLE_SNAP_RADIUS_M)?.node ?? null) : null;
    d.moved = true;
    this.state = { ...s, coordinates: moveVertex(s.coordinates, d.index, [e.lngLat.lng, e.lngLat.lat]), dirty: true };
    this.render();
  }

  private onDragEnd() {
    const d = this.drag;
    this.drag = null;
    this.hoverSnap = null;
    this.map.getCanvas().style.cursor = "";
    if (!d) return;
    let s = this.state;
    if (!d.moved) {
      // Klik tanpa geser = pilih titik (untuk dihapus)
      this.set({ ...s, selectedVertex: d.index });
      return;
    }
    const end = d.index === 0 ? "from" : d.index === s.coordinates.length - 1 ? "to" : null;
    if (end) s = this.resnapEnd(s, end);
    const coordinates = dropConsecutiveDuplicates(s.coordinates);
    this.set({ ...s, coordinates: coordinates.length >= 2 ? coordinates : s.coordinates, selectedVertex: null });
  }

  /** Tempelkan ulang satu ujung (setelah digeser/dihapus); lepas from/to bila tidak dekat node mana pun. */
  private resnapEnd(s: EditorState, end: "from" | "to"): EditorState {
    const i = end === "from" ? 0 : s.coordinates.length - 1;
    const p = s.coordinates[i]!;
    const other = end === "from" ? s.to : s.from;
    const near = findNearestNode({ lat: p[1], lng: p[0] }, this.opts.getNodes(), CABLE_SNAP_RADIUS_M)?.node ?? null;
    const node = near && !(other && other.type === near.type && other.id === near.id) ? near : null;
    const coordinates = node ? moveVertex(s.coordinates, i, [node.location.lng, node.location.lat]) : s.coordinates;
    return { ...s, coordinates, [end]: node };
  }

  private hitTest(e: MapMouseEvent, layers: string[]): boolean {
    const existing = layers.filter((id) => this.map.getLayer(id));
    return existing.length > 0 && this.map.queryRenderedFeatures(e.point, { layers: existing }).length > 0;
  }

  // -------------------------------------------------------------------------
  // Tampilan
  // -------------------------------------------------------------------------

  private set(next: EditorState) {
    this.state = next;
    if (next.mode === "idle") this.map.getCanvas().style.cursor = "";
    this.emit();
  }

  private emit() {
    this.state = { ...this.state, lengthM: pathLengthMeters(this.state.coordinates) };
    this.render();
    this.opts.onChange(this.state);
  }

  private addLayers() {
    const map = this.map;
    map.addSource(SOURCE, { type: "geojson", data: EMPTY_FC });
    const role = (r: string) => ["==", ["get", "role"], r] as ["==", ["get", string], string];
    map.addLayer({
      id: L.line,
      type: "line",
      source: SOURCE,
      filter: role("line"),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": EDIT_COLOR, "line-width": 4 },
    });
    map.addLayer({
      id: L.guide,
      type: "line",
      source: SOURCE,
      filter: role("guide"),
      paint: { "line-color": EDIT_COLOR, "line-width": 2, "line-dasharray": [2, 2], "line-opacity": 0.8 },
    });
    map.addLayer({
      id: L.snap,
      type: "circle",
      source: SOURCE,
      filter: role("snap"),
      paint: { "circle-radius": 16, "circle-color": SNAP_COLOR, "circle-opacity": 0.15, "circle-stroke-color": SNAP_COLOR, "circle-stroke-width": 3 },
    });
    map.addLayer({
      id: L.mid,
      type: "circle",
      source: SOURCE,
      filter: role("mid"),
      paint: { "circle-radius": 5, "circle-color": VERTEX_FILL, "circle-opacity": 0.9, "circle-stroke-color": EDIT_COLOR, "circle-stroke-width": 1.5 },
    });
    map.addLayer({
      id: L.vertex,
      type: "circle",
      source: SOURCE,
      filter: role("vertex"),
      paint: {
        "circle-radius": ["case", ["get", "selected"], 9, ["get", "end"], 8, 6.5],
        "circle-color": ["case", ["get", "selected"], EDIT_COLOR, VERTEX_FILL],
        "circle-stroke-color": ["case", ["get", "snapped"], SNAP_COLOR, EDIT_COLOR],
        "circle-stroke-width": ["case", ["get", "snapped"], 3.5, 2.5],
      },
    });
  }

  private render() {
    const src = this.map.getSource(SOURCE);
    if (!(src instanceof GeoJSONSource)) return;
    const s = this.state;
    const features: unknown[] = [];
    const feature = (geometry: unknown, properties: Record<string, unknown>) => features.push({ type: "Feature", geometry, properties });
    const coords = s.coordinates;

    if (coords.length >= 2) feature({ type: "LineString", coordinates: coords }, { role: "line" });
    if (s.mode === "drawing" && this.cursor && coords.length) {
      feature({ type: "LineString", coordinates: [coords[coords.length - 1], this.cursor] }, { role: "guide" });
    }
    if (this.hoverSnap) feature({ type: "Point", coordinates: [this.hoverSnap.location.lng, this.hoverSnap.location.lat] }, { role: "snap" });
    if (s.mode === "editing" && !this.drag) {
      segmentMidpoints(coords).forEach((p, index) => feature({ type: "Point", coordinates: p }, { role: "mid", index }));
    }
    coords.forEach((p, index) => {
      const end = index === 0 || index === coords.length - 1;
      const snapped = (index === 0 && Boolean(s.from)) || (index === coords.length - 1 && coords.length > 1 && Boolean(s.to));
      feature({ type: "Point", coordinates: p }, { role: "vertex", index, end, snapped, selected: s.selectedVertex === index });
    });
    void src.setData({ type: "FeatureCollection", features } as unknown as GeoJSONData);
  }
}
