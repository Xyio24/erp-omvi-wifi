/** Judul tab peramban: "<judul halaman> · OMVI ERP" (R-39: setiap halaman punya judul unik). */
import { useEffect } from "react";

export const APP_TITLE = "OMVI ERP";

/** Murni (diuji). Judul kosong menghasilkan nama aplikasi saja. */
export function formatPageTitle(title: string | null | undefined, app: string = APP_TITLE): string {
  const t = title?.trim();
  return t ? `${t} · ${app}` : app;
}

/** Pasang judul dokumen selama komponen tampil; dikembalikan saat komponen dilepas. */
export function usePageTitle(title: string | null | undefined, app: string = APP_TITLE) {
  useEffect(() => {
    if (typeof document === "undefined") return;
    const previous = document.title;
    document.title = formatPageTitle(title, app);
    return () => {
      document.title = previous;
    };
  }, [title, app]);
}
