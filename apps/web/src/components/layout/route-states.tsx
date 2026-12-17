/**
 * Keadaan tingkat rute (R-27): memuat (setelah 300 ms), galat dengan "Muat ulang", dan 404 di dalam kerangka.
 * Galat karena chunk lama hilang setelah rilis memicu satu kali muat ulang otomatis (lib/chunk-reload.ts).
 */
import { Link, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { isChunkLoadError, reloadOnce } from "../../lib/chunk-reload";
import { usePageTitle } from "../../lib/page-title";
import { Button, buttonClass, ErrorState, LoadingState } from "../ui";

export function RoutePending() {
  return (
    <div className="mx-auto max-w-page px-4 sm:px-6">
      <LoadingState label="Memuat halaman…" rows={3} />
    </div>
  );
}

export function RouteError({ error, reset }: ErrorComponentProps) {
  const chunk = isChunkLoadError(error);
  const [reloading, setReloading] = useState(false);
  usePageTitle("Terjadi kesalahan");
  useEffect(() => {
    if (chunk && reloadOnce()) setReloading(true);
  }, [chunk]);
  if (reloading) return <RoutePending />;
  return (
    <div className="mx-auto max-w-read px-4 py-10 sm:px-6">
      <ErrorState
        title={chunk ? "Versi aplikasi sudah diperbarui" : "Halaman ini gagal ditampilkan"}
        message={
          chunk
            ? "Bagian aplikasi yang diminta sudah diganti versi baru. Muat ulang untuk memakai versi terbaru."
            : "Terjadi kesalahan saat menampilkan halaman. Muat ulang; bila masih gagal, laporkan ke admin beserta langkah yang Anda lakukan."
        }
      />
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => window.location.reload()}>Muat ulang</Button>
        {!chunk && (
          <Button variant="outline" onClick={reset}>
            Coba tampilkan lagi
          </Button>
        )}
      </div>
    </div>
  );
}

/** 404 untuk pengguna yang sudah masuk: tampil di dalam kerangka (menu tetap ada). */
export function NotFoundPage() {
  usePageTitle("Halaman tidak ditemukan");
  return (
    <div className="mx-auto flex max-w-read flex-col items-start gap-3 px-4 py-16 sm:px-6">
      <h1 className="text-2xl font-semibold text-ink">Halaman tidak ditemukan</h1>
      <p className="text-sm text-ink-muted">Alamat ini tidak ada di aplikasi. Periksa tautannya, atau pilih tujuan dari menu.</p>
      <Link to="/" className={buttonClass("outline", "md", "mt-2")}>
        Kembali ke dashboard
      </Link>
    </div>
  );
}

/** 404 di luar kerangka (mis. alamat aplikasi teknisi yang tidak ada). */
export function BareNotFound() {
  usePageTitle("Halaman tidak ditemukan");
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-3 bg-surface p-8 text-center">
      <h1 className="text-xl font-semibold text-ink">Halaman tidak ditemukan</h1>
      <Link to="/" className={buttonClass("outline", "md")}>
        Kembali ke dashboard
      </Link>
    </main>
  );
}
