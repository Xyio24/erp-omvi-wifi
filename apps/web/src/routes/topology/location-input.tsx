import { formatCoordinate, googleMapsLink, parseCoordinate } from "@omvi/core";
import { Crosshair, ExternalLink } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Field, Input } from "../../components/ui";
import { MAP_CENTER } from "../../lib/config";
import type { LatLng } from "../../lib/types";

export interface LocationValue {
  raw: string;
  point: LatLng | null;
}

/**
 * Input koordinat yang toleran format lapangan: "-6.175392,106.827153", "-6.1753920. 106.8271530",
 * koma desimal, urutan terbalik, atau Plus Code pendek Google Maps ("RRFG+RV Gambir").
 * Plus Code pendek dipulihkan relatif terhadap MAP_CENTER (VITE_MAP_CENTER).
 */
export function LocationInput({
  label = "Koordinat",
  value,
  onChange,
  className,
  bigGpsButton = false,
}: {
  label?: string;
  value: LocationValue;
  onChange: (v: LocationValue) => void;
  className?: string;
  /** Tombol GPS lebar di bawah input (form HP di lapangan). */
  bigGpsButton?: boolean;
}) {
  const [locating, setLocating] = useState(false);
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
        toast.error(`Gagal membaca GPS: ${err.message}`);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  return (
    <Field
      label={label}
      className={className}
      error={invalid ? "Format tidak dikenali" : outside ? "Titik berada di luar Indonesia — cek urutan lat/lng" : undefined}
      hint={
        parsed && !outside ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            {parsed.source === "pluscode" ? "Plus Code →" : "Terbaca:"}
            <span className="font-mono">{formatCoordinate(parsed, 6)}</span>
            <a href={googleMapsLink(parsed)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-brand-700 hover:underline">
              Maps <ExternalLink className="size-3" />
            </a>
          </span>
        ) : (
          "Tempel koordinat / Plus Code dari Google Maps, atau pakai GPS"
        )
      }
    >
      {(id) => {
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
              <Button variant="outline" size="icon" className="h-9 w-9 shrink-0" onClick={useGps} loading={locating} title="Pakai lokasi GPS saat ini">
                {!locating && <Crosshair className="size-4" />}
              </Button>
            )}
          </div>
        );
        if (!bigGpsButton) return row;
        return (
          <div className="space-y-2">
            {row}
            <Button variant="outline" className="h-11 w-full justify-center" onClick={useGps} loading={locating}>
              {!locating && <Crosshair className="size-4" />} Ambil lokasi saya (GPS)
            </Button>
          </div>
        );
      }}
    </Field>
  );
}

export function locationFrom(p: LatLng | null | undefined): LocationValue {
  return p ? { raw: formatCoordinate(p, 7), point: p } : { raw: "", point: null };
}
