/**
 * Dialog pemilih koordinat di peta (dipakai LocationInput; dimuat terpisah bersama MapLibre).
 * Klik/ketuk peta untuk menaruh penanda, geser penanda untuk merapikan, "Lokasi saya" memakai GPS.
 * Titik OLT/RK/ODP yang sudah ada ditampilkan sebagai patokan, dengan bentuk dan cat yang sama dengan Peta Jaringan.
 */
import { findNearestNode, formatCoordinate, isInIndonesia, type LatLng } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { GeoJSONSource, Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl, type ExpressionSpecification, type MapLayerMouseEvent } from "maplibre-gl";
import { LocateFixed, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button, Dialog, StatusGlyph } from "../ui";
import { MAP_CENTER } from "../../lib/config";
import { PALETTE } from "../../lib/palette";
import { mapNodesQuery } from "../../lib/queries";
import { formatMeters } from "../../lib/utils";
import { registerMapImages } from "./map-images";
import { ODP_ICON } from "./map-paint";
import { gpsErrorMessage } from "./map-shared";
import { MAP_STYLE, moveCamera, type GeoJSONData } from "./maplibre";
import { NODE_TYPE_LABEL, nodeText, snapNodesFromFeatures } from "./nodes";

const NODE_LAYERS = ["picker-odps", "picker-rks", "picker-olts"];
const ICON_LAYOUT = { "icon-allow-overlap": true, "icon-ignore-placement": true } as const;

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
      // Penanda pilihan: biru aksi (gestur "di sini"), bisa digeser
      const marker = new Marker({ color: PALETTE.primaryStrong, draggable: true }).setLngLat([p.lng, p.lat]).addTo(map);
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
      locale: {
        "Map.Title": "Peta pemilih titik",
        "NavigationControl.ZoomIn": "Perbesar",
        "NavigationControl.ZoomOut": "Perkecil",
        "AttributionControl.ToggleAttribution": "Tampilkan sumber peta",
      },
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
      const kind = f.properties.kind as keyof typeof NODE_TYPE_LABEL;
      const label = kind === "olt" ? f.properties.name : f.properties.code;
      hover.setLngLat(e.lngLat).setText(`${NODE_TYPE_LABEL[kind] ?? ""} ${String(label ?? "")}`).addTo(map);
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

  // Titik jaringan sebagai patokan: gambar bentuk yang sama dengan Peta Jaringan (map-paint.ts)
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
      registerMapImages(map);
      map.addSource("picker-nodes", { type: "geojson", data: data as unknown as GeoJSONData });
      const kind = (k: string) => ["==", ["get", "kind"], k] as ["==", ["get", string], string];
      map.addLayer({
        id: "picker-odps",
        type: "symbol",
        source: "picker-nodes",
        filter: kind("odp"),
        layout: { ...ICON_LAYOUT, "icon-image": ODP_ICON as unknown as ExpressionSpecification },
      });
      map.addLayer({ id: "picker-rks", type: "symbol", source: "picker-nodes", filter: kind("rk"), layout: { ...ICON_LAYOUT, "icon-image": "rk" } });
      map.addLayer({ id: "picker-olts", type: "symbol", source: "picker-nodes", filter: kind("olt"), layout: { ...ICON_LAYOUT, "icon-image": "olt" } });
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
        if (mapRef.current) moveCamera(mapRef.current, [p.lng, p.lat], 18);
        if (pos.coords.accuracy > 30) toast.warning(`Akurasi GPS ±${Math.round(pos.coords.accuracy)} m, geser penanda bila perlu`);
      },
      (err) => {
        setLocating(false);
        toast.error(gpsErrorMessage(err));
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
      description="Klik atau ketuk peta untuk menaruh penanda, lalu geser untuk merapikan."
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
        <Button variant="outline" size="sm" className="absolute left-2 top-2 z-10" onClick={useMyLocation} loading={locating} title="Pakai lokasi GPS saat ini">
          {/* LocateFixed = titik lokasi perangkat */}
          {!locating && <LocateFixed className="size-4" aria-hidden />} Lokasi saya
        </Button>
      </div>
      <div className="space-y-1 border-t border-outline px-5 py-2.5 text-xs text-ink-soft">
        {point ? (
          <>
            <p>
              Titik: <span className="font-mono font-medium text-ink">{formatCoordinate(point)}</span>
            </p>
            {outside ? (
              <p className="flex items-center gap-1.5 text-danger-strong">
                <StatusGlyph shape="square" /> Titik berada di luar Indonesia
              </p>
            ) : (
              nearest && (
                <p>
                  Titik jaringan terdekat: {nodeText(nearest.node)}, {formatMeters(nearest.distanceM)}
                </p>
              )
            )}
          </>
        ) : (
          <p>Belum ada titik dipilih.</p>
        )}
        {nodesQuery.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-chip bg-warning-tint px-3 py-2 text-ink">
            <StatusGlyph shape="triangle" className="text-warning-ink" />
            <span className="flex-1">Titik OLT/RK/ODP gagal dimuat; titik tetap bisa dipilih tanpa patokan.</span>
            <Button size="sm" variant="outline" onClick={() => void nodesQuery.refetch()}>
              <RefreshCw className="size-4" aria-hidden /> Coba lagi
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
