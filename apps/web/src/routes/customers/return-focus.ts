/**
 * Dialog di halaman pelanggan dipasang bersyarat ({open && <Dialog/>}): saat ditutup elemen <dialog> dilepas tanpa
 * close(), jadi browser tidak mengembalikan fokus ke pembukanya. Hook ini mengingat pembuka (atau pemicu menu bila
 * dialog dibuka dari item menu "Aksi lain") dan memfokuskannya lagi setelah dialog ditutup.
 */
import { useCallback, useRef } from "react";

/** Elemen yang harus menerima fokus kembali: item menu diganti pemicu menunya. Murni terhadap DOM (diuji lewat E2E/crawler). */
export function focusOpener(active: Element | null, doc: Document): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === doc.body) return null;
  const menu = active.closest("[role=menu]");
  if (menu?.id) {
    const trigger = doc.querySelector(`[aria-controls="${CSS.escape(menu.id)}"]`);
    return trigger instanceof HTMLElement ? trigger : null;
  }
  return active;
}

export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  const remember = useCallback(() => {
    opener.current = focusOpener(document.activeElement, document);
  }, []);
  const restore = useCallback(() => {
    const el = opener.current;
    opener.current = null;
    // Setelah React melepas dialog
    requestAnimationFrame(() => {
      if (el?.isConnected) el.focus();
    });
  }, []);
  return { remember, restore };
}
