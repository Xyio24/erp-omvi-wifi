/**
 * Judul tab peramban: "<judul halaman> · OMVI ERP" (R-39: setiap halaman punya judul unik).
 *
 * Beberapa komponen bisa memasang judul sekaligus: kerangka aplikasi memasang judul cadangan dari menu
 * (prioritas FALLBACK), PageHeader dan halaman memasang judul sebenarnya (prioritas PAGE). Efek React berjalan
 * dari anak ke induk, jadi "yang terakhir menang" akan membuat judul cadangan kerangka menimpa judul halaman.
 * Karena itu judul disimpan sebagai tumpukan: yang tampil adalah prioritas tertinggi, lalu yang paling baru.
 */
import { useEffect, useRef } from "react";

export const APP_TITLE = "OMVI ERP";

/** Judul cadangan dari kerangka (nama menu) atau halaman 404. */
export const TITLE_PRIORITY_FALLBACK = 0;
/** Judul halaman sebenarnya (PageHeader). */
export const TITLE_PRIORITY_PAGE = 1;

/** Murni (diuji). Judul kosong menghasilkan nama aplikasi saja. */
export function formatPageTitle(title: string | null | undefined, app: string = APP_TITLE): string {
  const t = title?.trim();
  return t ? `${t} · ${app}` : app;
}

export interface TitleEntry {
  id: number;
  title: string;
  priority: number;
}

/** Murni (diuji): judul yang tampil dari tumpukan; null bila tidak ada judul terpasang. */
export function pickTitle(entries: readonly TitleEntry[]): string | null {
  let best: TitleEntry | null = null;
  for (const e of entries) if (!best || e.priority > best.priority || (e.priority === best.priority && e.id > best.id)) best = e;
  return best ? best.title : null;
}

let seq = 0;
let entries: TitleEntry[] = [];
/** Judul dokumen sebelum tumpukan pertama kali dipakai (dikembalikan saat tumpukan kosong). */
let baseTitle: string | null = null;

function apply() {
  if (typeof document === "undefined") return;
  const t = pickTitle(entries);
  if (t !== null) document.title = t;
  else if (baseTitle !== null) document.title = baseTitle;
}

/**
 * Pasang judul dokumen selama komponen tampil; saat dilepas, judul berikutnya di tumpukan (atau judul awal)
 * dipakai lagi. `priority` TITLE_PRIORITY_FALLBACK hanya untuk kerangka.
 */
export function usePageTitle(title: string | null | undefined, app: string = APP_TITLE, priority: number = TITLE_PRIORITY_PAGE) {
  const id = useRef(0);
  if (id.current === 0) id.current = ++seq;
  const full = title?.trim() ? formatPageTitle(title, app) : null;
  useEffect(() => {
    if (typeof document === "undefined" || full === null) return;
    if (entries.length === 0) baseTitle = document.title;
    const entry: TitleEntry = { id: id.current, title: full, priority };
    entries = [...entries.filter((e) => e.id !== entry.id), entry];
    apply();
    return () => {
      entries = entries.filter((e) => e.id !== entry.id);
      apply();
    };
  }, [full, priority]);
}
