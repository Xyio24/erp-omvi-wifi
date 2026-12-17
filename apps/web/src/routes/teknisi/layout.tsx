/**
 * Kerangka PWA teknisi: header ramping (status sinyal, antrean), konten, dan navigasi bawah dengan target sentuh besar.
 * Memasang pengirim antrean otomatis & pendaftaran service worker.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet } from "@tanstack/react-router";
import { ClipboardList, CloudUpload, Monitor, RefreshCw, User, WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import { meQuery } from "../../lib/queries";
import { cn } from "../../lib/utils";
import { useOnline, useOutboxAutoFlush, useOutboxItems } from "../../pwa/hooks";
import { pendingLabel } from "../../pwa/outbox";
import { onSwUpdate, registerServiceWorker, requestPersistentStorage, type SwUpdateHandle } from "../../pwa/register";

function UpdateBanner() {
  const [handle, setHandle] = useState<SwUpdateHandle | null>(null);
  useEffect(() => onSwUpdate(setHandle), []);
  if (!handle) return null;
  return (
    <div className="flex items-center gap-3 bg-brand-800 px-4 py-2 text-sm text-white" role="status">
      <RefreshCw className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">Versi baru tersedia.</span>
      <button type="button" onClick={() => handle.apply()} className="rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-brand-800">
        Perbarui
      </button>
    </div>
  );
}

const NAV = [
  { to: "/teknisi", label: "Tugas", icon: ClipboardList, exact: true },
  { to: "/teknisi/antrean", label: "Antrean", icon: CloudUpload, exact: false },
  { to: "/teknisi/akun", label: "Akun", icon: User, exact: false },
] as const;

export function TeknisiLayout() {
  const online = useOnline();
  const { summary } = useOutboxItems();
  const { data: me } = useQuery(meQuery);
  useOutboxAutoFlush();

  useEffect(() => {
    registerServiceWorker();
    void requestPersistentStorage();
  }, []);

  const waiting = pendingLabel(summary);

  return (
    <div className="flex h-full flex-col bg-slate-50">
      <header className="flex shrink-0 items-center gap-3 bg-brand-700 px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] text-white">
        <img src="/favicon.svg" alt="" width={32} height={32} className="size-8" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="text-base font-semibold">OMVI Teknisi</p>
          <p className="truncate text-xs text-brand-100">{me?.name ?? ""}</p>
        </div>
        <Link to="/" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium hover:bg-white/20 outline-white" title="Buka aplikasi lengkap">
          <Monitor className="size-4" aria-hidden /> Aplikasi lengkap
        </Link>
      </header>

      {!online && (
        <div className="flex items-center gap-2 bg-slate-800 px-4 py-2 text-sm text-white" role="status">
          <WifiOff className="size-4 shrink-0" aria-hidden />
          Tidak ada sinyal. Anda tetap bisa mengisi; data dikirim otomatis saat sinyal kembali.
        </div>
      )}
      {waiting && (
        <Link to="/teknisi/antrean" className="flex items-center gap-2 bg-amber-100 px-4 py-2 text-sm font-medium text-amber-900">
          <CloudUpload className="size-4 shrink-0" aria-hidden />
          {waiting}
        </Link>
      )}
      <UpdateBanner />

      <main className="min-h-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>

      <nav className="grid shrink-0 grid-cols-3 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)]" aria-label="Menu teknisi">
        {NAV.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ exact: item.exact }}
            className="relative flex min-h-16 flex-col items-center justify-center gap-0.5 text-xs font-medium text-slate-500"
            activeProps={{ className: "text-brand-700" }}
          >
            <item.icon className="size-6" aria-hidden />
            {item.label}
            {item.to === "/teknisi/antrean" && summary.total > 0 && (
              <span className={cn("absolute right-[28%] top-2 min-w-5 rounded-full px-1.5 text-center text-[11px] font-bold text-white", summary.conflict + summary.failed > 0 ? "bg-red-600" : "bg-amber-600")}>
                {summary.total}
              </span>
            )}
          </Link>
        ))}
      </nav>
    </div>
  );
}
