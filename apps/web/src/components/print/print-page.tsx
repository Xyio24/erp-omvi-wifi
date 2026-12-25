/**
 * Kerangka halaman cetak (kuitansi kasir, kuitansi portal, lembar voucher): bilah kontrol yang hilang saat dicetak,
 * aturan @page, dan "kertas" putih di atas latar surface-raised. Tidak ada kaca di sini: cetak selalu padat.
 * Bayangan kertas (shadow-raised) menandai lembar yang akan keluar dari printer; hilang saat dicetak.
 */
import { useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { cn } from "../../lib/cn";

export function PrintPage({ pageCss, toolbar, notices, paperClassName, children }: {
  /** Isi <style>: aturan @page dan aturan cetak lain. */
  pageCss: string;
  /** Tombol Kembali, pilihan ukuran, Cetak. Disembunyikan saat dicetak. */
  toolbar: ReactNode;
  /** Pemberitahuan layar (mis. peringatan SSID); disembunyikan saat dicetak. */
  notices?: ReactNode;
  /** Lebar kertas di layar, mis. "w-[148mm] max-w-full". */
  paperClassName?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-surface-raised pb-8 print:bg-surface print:pb-0">
      <style>{pageCss}</style>
      <header className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-4 py-3 print:hidden">{toolbar}</header>
      {notices && <div className="mx-auto max-w-3xl space-y-2 px-4 pb-3 print:hidden">{notices}</div>}
      <main>
        {paperClassName === undefined ? (
          children
        ) : (
          <div className={cn("mx-auto bg-surface shadow-raised print:shadow-none", paperClassName)}>{children}</div>
        )}
      </main>
    </div>
  );
}

/**
 * Tinggi isi elemen (px CSS, tanpa padding layar) yang diperbarui saat ukurannya berubah dan tepat sebelum
 * dialog cetak dibuka. Dipakai untuk tinggi kertas struk 58 mm (lihat page-css.ts).
 */
export function useContentHeight(ref: RefObject<HTMLElement | null>, enabled = true): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const measure = () => {
      const s = getComputedStyle(el);
      const h = el.scrollHeight - Number.parseFloat(s.paddingTop || "0") - Number.parseFloat(s.paddingBottom || "0");
      setHeight(h > 0 ? Math.ceil(h) : null);
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    window.addEventListener("beforeprint", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("beforeprint", measure);
    };
  }, [ref, enabled]);
  return height;
}
