/**
 * Kerangka PWA teknisi (rencana redesain 6, "Technician task flow"): header putih 56px dengan logo, satu bilah
 * status di slot tetap (versi baru, tanpa sinyal, antrean), konten satu kolom, dan bilah tab kaca di bawah.
 * Bilah tab disembunyikan di mode fokus (form hasil kerja). Memasang pengirim antrean otomatis dan service worker.
 *
 * Kaca hanya di bilah tab (owner A2, R-10 override): bawaan "Ringan" (blur) di PWA demi baterai. Bilah tab ada di
 * alur (bukan melayang) supaya tidak pernah menutupi tombol; di belakangnya tidak ada isi yang bergulir, jadi
 * tampil sebagai putih beku, sama seperti sidebar desktop (rencana 2.8 aturan 5).
 */
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { Check, ChevronRight, ClipboardList, CloudUpload, Monitor, RefreshCw, User, WifiOff } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";
import { BrandLogo } from "../../components/brand/brand-logo";
import { CountBadge, GlassSurface } from "../../components/ui";
import { useBrand } from "../../lib/brand";
import { BUILD_ID } from "../../lib/build-info";
import { TITLE_PRIORITY_FALLBACK, usePageTitle } from "../../lib/page-title";
import { cn } from "../../lib/utils";
import { useOnline, useOutboxAutoFlush, useOutboxItems } from "../../pwa/hooks";
import type { OutboxSummary } from "../../pwa/outbox";
import { onSwUpdate, registerServiceWorker, requestPersistentStorage, type SwUpdateHandle } from "../../pwa/register";
import { activeTab, isFocusPath, statusStrip, TEK_APP, tekRouteTitle, type TekTab } from "./shell-model";
import { BIG_PRIMARY, usePwaGlassMax } from "./ui";

const NAV: readonly { tab: TekTab; to: "/teknisi" | "/teknisi/antrean" | "/teknisi/akun"; label: string; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }> }[] = [
  // ClipboardList: daftar tugas kerja; CloudUpload: kiriman yang menunggu diunggah; User: akun sendiri (R-04)
  { tab: "tugas", to: "/teknisi", label: "Tugas", icon: ClipboardList },
  { tab: "antrean", to: "/teknisi/antrean", label: "Antrean", icon: CloudUpload },
  { tab: "akun", to: "/teknisi/akun", label: "Akun", icon: User },
];

/** Kelas bilah status per jenis. Teks selalu ink/putih di atas isian buram: kontras ≥ 6,8:1. */
const STRIP_CLASS = {
  update: "bg-primary-subtle text-ink",
  offline: "bg-ink text-on-primary",
  problem: "bg-danger-tint text-ink",
  queue: "bg-warning-tint text-ink",
  checking: "bg-surface-raised text-ink-soft",
  ok: "bg-surface-raised text-ink-soft",
} as const;

function StatusStrip({ summary, loaded }: { summary: OutboxSummary; loaded: boolean }) {
  const online = useOnline();
  const [update, setUpdate] = useState<SwUpdateHandle | null>(null);
  useEffect(() => onSwUpdate(setUpdate), []);
  const s = statusStrip({ online, updateReady: Boolean(update), loaded, summary });

  const body =
    s.kind === "update" ? (
      <>
        <RefreshCw className="size-5 shrink-0 text-primary-ink" aria-hidden />
        <span className="min-w-0 flex-1">{s.text}</span>
        <button type="button" onClick={() => update?.apply()} className={cn(BIG_PRIMARY, "px-4")}>
          Perbarui
        </button>
      </>
    ) : s.kind === "problem" || s.kind === "queue" ? (
      <Link to="/teknisi/antrean" className="-mx-4 flex min-h-12 flex-1 items-center gap-3 px-4 font-medium">
        <CloudUpload className={cn("size-5 shrink-0", s.kind === "problem" ? "text-danger-strong" : "text-warning-strong")} aria-hidden />
        <span className="min-w-0 flex-1">{s.text}</span>
        <span className="shrink-0 text-sm text-ink-soft">Lihat antrean</span>
        <ChevronRight className="size-5 shrink-0 text-ink-soft" aria-hidden />
      </Link>
    ) : (
      <>
        {/* WifiOff: tanpa sinyal; Check: tidak ada tunggakan kiriman; CloudUpload: memeriksa antrean (R-04) */}
        {s.kind === "offline" ? (
          <WifiOff className="size-5 shrink-0" aria-hidden />
        ) : s.kind === "ok" ? (
          <Check className="size-5 shrink-0" aria-hidden />
        ) : (
          <CloudUpload className="size-5 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 flex-1">{s.text}</span>
      </>
    );

  return (
    // Slot tetap (min. 48px) di bawah header: pesan berganti di tempat, isi halaman tidak terdorong (R-40).
    // role="status": elemen kerangka tidak pernah memakai role="alert" (hanya isi halaman).
    <div role="status" aria-live="polite" className={cn("flex min-h-12 shrink-0 items-center gap-3 border-b border-outline px-4 text-base", STRIP_CLASS[s.kind])}>
      {body}
    </div>
  );
}

function TabBar({ pathname, summary }: { pathname: string; summary: OutboxSummary }) {
  const glassMax = usePwaGlassMax();
  const active = activeTab(pathname);
  const alert = summary.conflict + summary.failed > 0;
  return (
    <GlassSurface as="nav" variant="bar" max={glassMax} aria-label="Menu teknisi" className="shrink-0 border-t border-outline pb-[env(safe-area-inset-bottom)]">
      <ul className="mx-auto grid max-w-2xl grid-cols-3 gap-1 px-2 py-1.5">
        {NAV.map((item) => {
          const on = active?.tab === item.tab;
          return (
            <li key={item.tab}>
              <Link
                to={item.to}
                activeOptions={{ exact: true }}
                aria-current={on ? active.current : undefined}
                className={cn(
                  // Aktif ditandai ketebalan + segmen putih buram + garis aksen 2px, tidak dengan warna saja.
                  // Item terpilih di dalam kaca selalu putih buram (2.8 aturan 3): aksen #0A84FF duduk di atas putih (3,65:1).
                  "relative flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-control text-sm transition-colors",
                  on ? "bg-surface font-semibold text-ink shadow-raised" : "font-medium text-ink-soft hover:bg-surface hover:text-ink",
                )}
              >
                {on && <span aria-hidden className="absolute inset-x-6 top-0 h-0.5 rounded-b-chip bg-primary" />}
                <item.icon className="size-6" aria-hidden />
                {item.label}
                {/* Setelah label di DOM supaya nama aksesibelnya "Antrean 3"; tampil di pojok ikon */}
                {item.tab === "antrean" && summary.total > 0 && (
                  <CountBadge count={summary.total} tone={alert ? "alert" : "neutral"} className="absolute top-1 left-1/2 ml-1 ring-2 ring-surface" />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </GlassSurface>
  );
}

export function TeknisiLayout() {
  const brand = useBrand();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const focus = isFocusPath(pathname);
  const { summary, loaded } = useOutboxItems();
  useOutboxAutoFlush();
  // Judul cadangan per jalur; halaman detail memasang judul yang lebih spesifik
  usePageTitle(tekRouteTitle(pathname), TEK_APP, TITLE_PRIORITY_FALLBACK);

  useEffect(() => {
    registerServiceWorker();
    void requestPersistentStorage();
  }, []);

  return (
    <div className="flex h-full flex-col bg-surface-raised text-ink">
      <header className="shrink-0 border-b border-outline bg-surface pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 pr-2 pl-4">
          <BrandLogo variant="shell" logoUrl={brand?.logoUrl} name={brand?.companyName} />
          <span className="shrink-0 text-sm font-medium text-ink-soft">Teknisi</span>
          <Link
            to="/"
            className="ml-auto inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-2 rounded-pill px-3 text-sm font-medium text-ink hover:bg-surface-sunken"
          >
            <Monitor className="size-5" aria-hidden />
            {/* Di layar sangat sempit teksnya hanya untuk pembaca layar; nama tautan tetap sama */}
            <span className="max-[25rem]:sr-only">Aplikasi lengkap</span>
          </Link>
        </div>
      </header>

      <StatusStrip summary={summary} loaded={loaded} />

      {/*
        scroll-pb-28: bilah aksi lengket di bawah halaman (tombol WO, navigasi langkah form, sampai 96px)
        tidak pernah menutupi kontrol yang difokus atau digulir otomatis (rencana 2.8 aturan 6).
      */}
      <main className="min-h-0 flex-1 overflow-y-auto scroll-pt-4 scroll-pb-28">
        <Outlet />
      </main>

      {!focus && <TabBar pathname={pathname} summary={summary} />}

      {/* Landmark contentinfo (R-39): seluruh dokumen PWA punya banner, main, nav, dan footer. Khusus pembaca layar:
          layar HP teknisi tidak kehilangan tinggi, dan tidak ada tombol palsu di sampingnya. Tetap ada di mode fokus. */}
      <footer className="sr-only">
        <p>{brand?.companyName || "OMVI NET"}</p>
        <p>Versi {BUILD_ID}</p>
      </footer>
    </div>
  );
}
