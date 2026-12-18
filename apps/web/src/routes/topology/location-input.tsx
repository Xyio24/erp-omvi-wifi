import { formatCoordinate, googleMapsLink, parseCoordinate } from "@omvi/core";
import { Crosshair, ExternalLink, MapPinned } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import { gpsErrorMessage } from "../../components/map/map-shared";
import { Button, Field, Input, Spinner } from "../../components/ui";
import { MAP_CENTER } from "../../lib/config";
import type { LatLng } from "../../lib/types";

// Pemilih di peta memakai MapLibre (~1 MB): dimuat terpisah hanya saat tombol "Pilih di peta" ditekan.
const loadMapPicker = () => import("../../components/map/map-picker");
const MapPickerDialog = lazy(() => loadMapPicker().then((m) => ({ default: m.MapPickerDialog })));

export interface LocationValue {
  raw: string;
  point: LatLng | null;
}

/**
 * Input koordinat yang toleran format lapangan: "-6.175392,106.827153", "-6.1753920. 106.8271530",
 * koma desimal, urutan terbalik, atau Plus Code pendek Google Maps ("RRFG+RV Gambir").
 * Plus Code pendek dipulihkan relatif terhadap MAP_CENTER (VITE_MAP_CENTER).
 * Titik juga bisa diambil dari GPS atau dipilih langsung di peta ("Pilih di peta").
 */
export function LocationInput({
  label = "Koordinat",
  value,
  onChange,
  className,
  bigGpsButton = false,
  mapPicker = true,
}: {
  label?: string;
  value: LocationValue;
  onChange: (v: LocationValue) => void;
  className?: string;
  /** Tombol GPS lebar di bawah input (form HP di lapangan). */
  bigGpsButton?: boolean;
  /** Tampilkan tombol "Pilih di peta" (bawaan: ya). */
  mapPicker?: boolean;
}) {
  const [locating, setLocating] = useState(false);
  const [picking, setPicking] = useState(false);
  const parsed = value.raw ? parseCoordinate(value.raw, MAP_CENTER) : null;
  const invalid = Boolean(value.raw) && !parsed;
  const outside = parsed && !parsed.inIndonesia;

  function update(raw: string) {
    const p = raw ? parseCoordinate(raw, MAP_CENTER) : null;
    onChange({ raw, point: p && p.inIndonesia ? { lat: p.lat, lng: p.lng } : null });
  }

  function useGps() {
    if (!navigator.geolocation) {
      toast.error("Browser tidak mendukung GPS");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        update(formatCoordinate({ lat: pos.coords.latitude, lng: pos.coords.longitude }));
        if (pos.coords.accuracy > 30) toast.warning(`Akurasi GPS ±${Math.round(pos.coords.accuracy)} m`);
      },
      (err) => {
        setLocating(false);
        toast.error(gpsErrorMessage(err));
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  // Titik awal pemilih: koordinat yang sudah terbaca (termasuk dari Plus Code), kalau ada
  const initialPoint = parsed && !outside ? { lat: parsed.lat, lng: parsed.lng } : null;

  return (
    <Field
      label={label}
      className={className}
      error={invalid ? "Format tidak dikenali" : outside ? "Titik berada di luar Indonesia. Cek urutan lat/lng." : undefined}
      hint={
        parsed && !outside ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            {parsed.source === "pluscode" ? "Plus Code terbaca sebagai" : "Terbaca:"}
            <span className="font-mono">{formatCoordinate(parsed, 6)}</span>
            <a
              href={googleMapsLink(parsed)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-primary-ink underline underline-offset-2 hover:no-underline pointer-coarse:min-h-11"
            >
              Buka di Google Maps <ExternalLink className="size-3" aria-hidden />
              <span className="sr-only">(tab baru)</span>
            </a>
          </span>
        ) : mapPicker ? (
          "Tempel koordinat / Plus Code dari Google Maps, pakai GPS, atau pilih di peta"
        ) : (
          "Tempel koordinat / Plus Code dari Google Maps, atau pakai GPS"
        )
      }
    >
      {(id) => {
        const pickerButton = (wide: boolean) => (
          <Button
            variant="outline"
            // Setinggi input (44px) di semua pointer; di layar sempit hanya ikon, tetap minimal 44px lebar
            className={wide ? "h-11 w-full justify-center" : "h-11 min-w-11 shrink-0 px-3 pointer-coarse:h-11 pointer-coarse:min-w-11"}
            onClick={() => setPicking(true)}
            onPointerEnter={() => void loadMapPicker()}
            title="Pilih titik langsung di peta"
            aria-label="Pilih di peta"
          >
            {/* MapPinned = memilih titik di peta */}
            <MapPinned className="size-4" aria-hidden /> <span className={wide ? undefined : "hidden sm:inline"}>Pilih di peta</span>
          </Button>
        );
        const row = (
          <div className="flex gap-2">
            <Input
              id={id}
              value={value.raw}
              onChange={(e) => update(e.target.value)}
              placeholder="-6.175392, 106.827153"
              aria-invalid={invalid || Boolean(outside)}
            />
            {!bigGpsButton && (
              <Button variant="outline" size="icon" className="size-11 shrink-0" onClick={useGps} loading={locating} title="Pakai lokasi GPS saat ini" aria-label="Pakai lokasi GPS saat ini">
                {/* Crosshair = membidik lokasi saat ini */}
                {!locating && <Crosshair className="size-4" aria-hidden />}
              </Button>
            )}
            {!bigGpsButton && mapPicker && pickerButton(false)}
          </div>
        );
        const picker = picking && (
          <Suspense
            fallback={
              <p role="status" className="inline-flex items-center gap-1.5 text-xs text-ink-soft">
                <Spinner decorative className="size-3.5" /> Memuat peta…
              </p>
            }
          >
            <MapPickerDialog
              initial={initialPoint}
              title={`${label}: pilih di peta`}
              onClose={() => setPicking(false)}
              onPick={(p) => {
                update(formatCoordinate(p));
                setPicking(false);
              }}
            />
          </Suspense>
        );
        if (!bigGpsButton) {
          return (
            <>
              {row}
              {picker}
            </>
          );
        }
        return (
          <div className="space-y-2">
            {row}
            <div className={mapPicker ? "grid gap-2 sm:grid-cols-2" : undefined}>
              <Button variant="outline" className="h-11 w-full justify-center" onClick={useGps} loading={locating}>
                {!locating && <Crosshair className="size-4" aria-hidden />} Ambil lokasi saya (GPS)
              </Button>
              {mapPicker && pickerButton(true)}
            </div>
            {picker}
          </div>
        );
      }}
    </Field>
  );
}

export function locationFrom(p: LatLng | null | undefined): LocationValue {
  return p ? { raw: formatCoordinate(p, 7), point: p } : { raw: "", point: null };
}
