/**
 * Panel cek coverage: ODP aktif dengan port kosong dalam radius pengaturan "coverage",
 * dihitung API (PostGIS) dari titik rumah calon pelanggan.
 * Hasil ditulis dengan glyph + teks (Ter-cover / Belum ter-cover), tidak hanya warna latar.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MapPinned } from "lucide-react";
import { CoverageHelp } from "../../components/coverage-help";
import { ErrorState, LoadingState, StatusGlyph } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { cn } from "../../lib/cn";
import type { CoverageResult, LatLng, NearestOdp } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";

/** Cek coverage untuk titik (ditunda sebentar selama koordinat masih diketik). */
export function useCoverage(point: LatLng | null) {
  const debounced = useDebounced(point, 500);
  return useQuery({
    queryKey: ["leads", "coverage", debounced?.lat, debounced?.lng],
    queryFn: () => api<CoverageResult>("/leads/coverage", { method: "POST", body: { lat: debounced!.lat, lng: debounced!.lng } }),
    enabled: debounced !== null,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

function freePortsText(o: NearestOdp): string {
  const ports = o.freePorts.length > 6 ? `${o.freePorts.slice(0, 6).join(", ")}, …` : o.freePorts.join(", ");
  return `${o.freeCount} port kosong${ports ? ` (${ports})` : ""}`;
}

/** Tautan kecil ke peta: 44px di layar sentuh tanpa mengubah kepadatan desktop. */
const MAP_LINK = "inline-flex items-center gap-1 rounded-chip text-sm font-medium text-primary-ink underline-offset-2 hover:underline pointer-coarse:min-h-11";

/** Hasil cek coverage (dipakai panel langsung dan ringkasan setelah lead disimpan). */
export function CoverageView({ result, className }: { result: CoverageResult; className?: string }) {
  const { point, covered, maxDistanceM, candidates, nearestOutside } = result;
  return (
    <div className={cn("space-y-3 text-sm", className)}>
      {covered ? (
        <p className="flex items-start gap-2 rounded-control bg-success-tint px-3 py-2 text-success">
          <StatusGlyph shape="dot" className="mt-1.5" />
          <span>
            <span className="font-semibold">Ter-cover.</span> {candidates.length} ODP dengan port kosong dalam radius {maxDistanceM} m.
          </span>
        </p>
      ) : (
        <div className="flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-warning-strong">
          <StatusGlyph shape="triangle" className="mt-1.5" />
          <div>
            <p>
              <span className="font-semibold">Belum ter-cover.</span> Tidak ada ODP aktif berport kosong dalam radius {maxDistanceM} m.
            </p>
            {nearestOutside && (
              <p className="mt-1 text-xs">
                Terdekat: <span className="font-mono">{nearestOutside.code}</span> · {nearestOutside.distanceM} m · {freePortsText(nearestOutside)}
              </p>
            )}
          </div>
        </div>
      )}

      {candidates.length > 0 && (
        <ul aria-label="ODP dalam jangkauan" className="divide-y divide-outline rounded-control border border-outline bg-surface">
          {candidates.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="font-mono text-sm font-semibold text-ink">{o.code}</p>
                <p className="truncate text-xs text-ink-muted">{freePortsText(o)}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm text-ink tabular-nums">{o.distanceM} m</span>
                <Link
                  to="/map"
                  search={{ lat: point.lat, lng: point.lng, radius: maxDistanceM, odp: o.id }}
                  className="inline-flex size-9 items-center justify-center rounded-chip text-primary-ink transition-colors hover:bg-primary-subtle pointer-coarse:size-11"
                  aria-label={`Lihat ${o.code} di peta`}
                >
                  {/* MapPinned: membuka titik ini di Peta Jaringan (tautan internal, bukan ikon tautan luar) */}
                  <MapPinned className="size-4" aria-hidden />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/map" search={{ lat: point.lat, lng: point.lng, radius: maxDistanceM, odp: nearestOutside?.id }} className={MAP_LINK}>
          <MapPinned className="size-4" aria-hidden /> Lihat di peta
        </Link>
        <span className="text-xs text-ink-muted">Jarak garis lurus; kabel aktual biasanya lebih jauh.</span>
      </div>
      <CoverageHelp />
    </div>
  );
}

/** Panel coverage untuk titik di form (langsung dicek saat koordinat diisi). */
export function CoveragePanel({ point, className }: { point: LatLng | null; className?: string }) {
  const coverage = useCoverage(point);
  if (!point) {
    return <p className={cn("text-sm text-ink-muted", className)}>Isi titik rumah (koordinat atau GPS) untuk mengecek ODP terdekat yang masih punya port kosong.</p>;
  }
  if (coverage.isError) {
    return <ErrorState className={className} title="Gagal cek coverage" message={errorMessage(coverage.error)} onRetry={() => void coverage.refetch()} />;
  }
  if (!coverage.data) return <LoadingState label="Mengecek coverage…" className={cn("py-4", className)} />;
  return <CoverageView result={coverage.data} className={cn(coverage.isFetching && "opacity-60", className)} />;
}
