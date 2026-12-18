/** Penjelasan singkat istilah cek coverage (radius & kandidat), dipakai di panel lead dan Pengaturan. */
import { Info } from "lucide-react";
import { cn } from "../lib/utils";

export const COVERAGE_HELP_TEXT =
  "Radius = jarak garis lurus maksimum dari rumah calon pelanggan ke ODP yang masih punya port kosong. Kandidat = jumlah ODP terdekat yang ditampilkan.";

export function CoverageHelp({ className }: { className?: string }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-xs text-ink-soft", className)}>
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{COVERAGE_HELP_TEXT}</span>
    </p>
  );
}
