/**
 * Dialog pemilih koordinat di peta (dipakai LocationInput; dimuat terpisah bersama MapLibre).
 * Klik/ketuk peta untuk menaruh penanda, geser penanda untuk merapikan, "Lokasi saya" memakai GPS.
 * Titik OLT/RK/ODP yang sudah ada ditampilkan sebagai patokan.
 */
import { findNearestNode, formatCoordinate, isInIndonesia, type LatLng } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { GeoJSONSource, Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl, type MapLayerMouseEvent } from "maplibre-gl";
import { LocateFixed } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button, Dialog } from "../ui";
import { MAP_CENTER } from "../../lib/config";
import { mapNodesQuery } from "../../lib/queries";
import { formatMeters } from "../../lib/utils";
import { MAP_STYLE, NODE_COLORS, ODP_COLORS, type GeoJSONData } from "./maplibre";
import { nodeText, snapNodesFromFeatures } from "./nodes";

const MARKER_COLOR = "#2563eb";
const NODE_LAYERS = ["picker-odps", "picker-rks", "picker-olts"];

export function MapPickerDialog({
  initial,
  title = "Pilih titik di peta",
  onClose,
  onPick,
}: {
  initial: LatLng | null;
  title?: string;
  onClose: () => void;
  onPick: (p: LatLng) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const [point, setPoint] = useState<LatLng | null>(initial);
  const [locating, setLocating] = useState(false);
  const nodesQuery = useQuery(mapNodesQuery);
  const nodes = useMemo(() => snapNodesFromFeatures(nodesQuery.data), [nodesQuery.data]);
  const nearest = point ? findNearestNode(point, nodes) : null;

  /** Taruh/geser penanda (bisa digeser) ke titik p. */
  function placeMarker(p: LatLng) {
    const map = mapRef.current;
    if (!map) return;
    if (!markerRef.current) {
      const marker = new Marker({ color: MARKER_COLOR, draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
      marker.on("dragend", () => {
        const ll = marker.getLngLat();
        setPoint({ lat: ll.lat, lng: ll.lng });
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLngLat([p.lng, p.lat]);
    }
    setPoint(p);
  }

  // Buat peta sekali
  useEffect(() => {
    if (!container.current) return;
    const start = initial ?? MAP_CENTER;
    const map = new MapLibreMap({
      container: container.current,
      style: MAP_STYLE,
      center: [start.lng, start.lat],
      zoom: initial ? 18 : 15,
      attributionControl: { compact: true },
    });
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new ScaleControl({ unit: "metric" }), "bottom-left");
    mapRef.current = map;
    if (initial) placeMarker(initial);

    map.on("click", (e) => placeMarker({ lat: e.lngLat.lat, lng: e.lngLat.lng }));

    // Label OLT/RK/ODP saat kursor di atas titik (setText: tanpa HTML)
    const hover = new Popup({ closeButton: false, closeOnClick: false, offset: 10 });
    const showLabel = (e: MapLayerMouseEvent) => {
      const f = e.features?.[0];
      if (!f) return;
      map.getCanvas().style.cursor = "pointer";
      const kind = String(f.properties.kind).toUpperCase();
      const label = f.properties.kind === "olt" ? f.properties.name : f.properties.code;
      hover.setLngLat(e.lngLat).setText(`${kind} ${String(label ?? "")}`).addTo(map);
    };
    for (const id of NODE_LAYERS) {
      map.on("mousemove", id, showLabel);
      map.on("mouseleave", id, () => {
        map.getCanvas().style.cursor = "";
        hover.remove();
      });
    }

    // Peta dibuat sebelum <dialog> tampil (ukuran 0): ikuti ukuran wadah begitu terlihat
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // initial hanya dipakai saat peta dibuat
  }, []);

  // Titik jaringan sebagai patokan
  useEffect(() => {
    const map = mapRef.current;
    const data = nodesQuery.data;
    if (!map || !data) return;
    const apply = () => {
      const src = map.getSource("picker-nodes");
      if (src instanceof GeoJSONSource) {
        void src.setData(data as unknown as GeoJSONData);
        return;
      }
      map.addSource("picker-nodes", { type: "geojson", data: data as unknown as GeoJSONData });
      const kind = (k: string) => ["==", ["get", "kind"], k] as ["==", ["get", string], string];
      map.addLayer({
        id: "picker-odps",
        type: "circle",
        source: "picker-nodes",
        filter: kind("odp"),
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3, 18, 8],
          "circle-color": ["case", ["<=", ["get", "freeCount"], 0], ODP_COLORS.full, ["<=", ["get", "freeCount"], 2], ODP_COLORS.low, ODP_COLORS.ok],
          "circle-stroke-color": "#0f172a",
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.85,
        },
      });
      map.addLayer({
        id: "picker-rks",
        type: "circle",
        source: "picker-nodes",
        filter: kind("rk"),
        paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 5, 18, 10], "circle-color": NODE_COLORS.rk, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 },
      });
      map.addLayer({
        id: "picker-olts",
        type: "circle",
        source: "picker-nodes",
        filter: kind("olt"),
        paint: { "circle-radius": 9, "circle-color": NODE_COLORS.olt, "circle-stroke-color": "#99f6e4", "circle-stroke-width": 2 },
      });
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [nodesQuery.data]);

  function useMyLocation() {
    if (!navigator.geolocation) {
      toast.error("Browser tidak mendukung GPS");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        placeMarker(p);
        mapRef.current?.flyTo({ center: [p.lng, p.lat], zoom: 18 });
        if (pos.coords.accuracy > 30) toast.warning(`Akurasi GPS ±${Math.round(pos.coords.accuracy)} m — geser penanda bila perlu`);
      },
      (err) => {
        setLocating(false);
        toast.error(`Gagal membaca GPS: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  const outside = point ? !isInIndonesia(point) : false;

  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={title}
      description="Klik/ketuk peta untuk menaruh penanda, lalu geser untuk merapikan."
      bodyClassName="p-0"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button disabled={!point || outside} onClick={() => point && onPick(point)}>
            Pakai titik ini
          </Button>
        </>
      }
    >
      <div className="relative h-[60vh] max-h-[560px] min-h-[280px]">
        {/* Inline style: CSS MapLibre (.maplibregl-map { position: relative }) mengalahkan utilitas Tailwind "absolute" */}
        <div ref={container} style={{ position: "absolute", inset: 0 }} />
        <Button
          variant="outline"
          size="sm"
          className="absolute left-2 top-2 z-10 shadow-sm"
          onClick={useMyLocation}
          loading={locating}
          title="Pakai lokasi GPS saat ini"
        >
          {!locating && <LocateFixed className="size-3.5" />} Lokasi saya
        </Button>
      </div>
      <div className="space-y-0.5 border-t border-slate-100 px-5 py-2.5 text-xs text-slate-600">
        {point ? (
          <>
            <p>
              Titik: <span className="font-mono font-medium text-slate-900">{formatCoordinate(point)}</span>
            </p>
            {outside ? (
              <p className="text-red-600">Titik berada di luar Indonesia</p>
            ) : (
              nearest && (
                <p>
                  Terdekat: {nodeText(nearest.node)} · {formatMeters(nearest.distanceM)}
                </p>
              )
            )}
          </>
        ) : (
          <p>Belum ada titik dipilih.</p>
        )}
        {nodesQuery.isError && <p className="text-amber-700">Titik jaringan gagal dimuat; peta tetap bisa dipakai.</p>}
      </div>
    </Dialog>
  );
}
