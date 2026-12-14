/**
 * Panel cek coverage: ODP aktif dengan port kosong dalam radius pengaturan "coverage",
 * dihitung API (PostGIS) dari titik rumah calon pelanggan.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleCheck, ExternalLink, MapPinned, TriangleAlert } from "lucide-react";
import { CoverageHelp } from "../../components/coverage-help";
import { Spinner } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import type { CoverageResult, LatLng, NearestOdp } from "../../lib/types";
import { useDebounced } from "../../lib/use-debounced";
import { cn } from "../../lib/utils";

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

/** Hasil cek coverage (dipakai panel langsung dan ringkasan setelah lead disimpan). */
export function CoverageView({ result, className }: { result: CoverageResult; className?: string }) {
  const { point, covered, maxDistanceM, candidates, nearestOutside } = result;
  return (
    <div className={cn("space-y-3 text-sm", className)}>
      {covered ? (
        <div className="flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-green-800">
          <CircleCheck className="mt-0.5 size-4 shrink-0" />
          <p>
            <span className="font-semibold">Ter-cover.</span> {candidates.length} ODP dengan port kosong dalam radius {maxDistanceM} m.
          </p>
        </div>
      ) : (
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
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
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {candidates.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="font-mono text-sm font-semibold text-slate-800">{o.code}</p>
                <p className="truncate text-xs text-slate-500">{freePortsText(o)}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm tabular-nums text-slate-700">{o.distanceM} m</span>
                <Link
                  to="/map"
                  search={{ lat: point.lat, lng: point.lng, radius: maxDistanceM, odp: o.id }}
                  className="rounded p-1 text-brand-700 hover:bg-brand-50"
                  title={`Lihat ${o.code} di peta`}
                  aria-label={`Lihat ${o.code} di peta`}
                >
                  <ExternalLink className="size-4" />
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/map"
          search={{ lat: point.lat, lng: point.lng, radius: maxDistanceM, odp: nearestOutside?.id }}
          className="inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline"
        >
          <MapPinned className="size-4" /> Lihat di peta
        </Link>
        <span className="text-[11px] text-slate-400">Jarak garis lurus; kabel aktual biasanya lebih jauh.</span>
      </div>
      <CoverageHelp />
    </div>
  );
}

/** Panel coverage untuk titik di form (langsung dicek saat koordinat diisi). */
export function CoveragePanel({ point, className }: { point: LatLng | null; className?: string }) {
  const coverage = useCoverage(point);
  if (!point) {
    return <p className={cn("text-sm text-slate-500", className)}>Isi titik rumah (koordinat atau GPS) untuk mengecek ODP terdekat yang masih punya port kosong.</p>;
  }
  if (coverage.isError) return <p className={cn("text-sm text-red-600", className)}>Gagal cek coverage: {errorMessage(coverage.error)}</p>;
  if (!coverage.data) {
    return (
      <p className={cn("flex items-center gap-2 text-sm text-slate-500", className)}>
        <Spinner className="size-4" /> Mengecek coverage…
      </p>
    );
  }
  return <CoverageView result={coverage.data} className={cn(coverage.isFetching && "opacity-60", className)} />;
}
