/**
 * Pengembalian fokus untuk dialog yang dipasang bersyarat (Keuangan dan Inventaris).
 *
 * Dialog kit memakai <dialog> asli. Ditutup dengan Escape, browser sendiri mengembalikan fokus ke pembuka. Ditutup
 * lewat tombol (Tutup, Batal, simpan berhasil), komponen dilepas (unmount) sebelum dialog sempat close(), sehingga
 * fokus jatuh ke <body> dan pengguna papan ketik kehilangan posisinya. Hook di sini mengingat pembuka dan
 * memfokuskannya lagi, hanya bila fokus memang hilang (tidak merebut fokus yang sudah dipindah pengguna).
 */
import { useRef, useState } from "react";

/** Fokuskan elemen hasil `find` pada frame berikutnya bila fokus sedang hilang ke <body>. */
export function focusWhenLost(find: () => HTMLElement | null | undefined) {
  requestAnimationFrame(() => {
    if (document.activeElement !== document.body && document.activeElement !== null) return;
    const el = find();
    if (el?.isConnected) el.focus();
  });
}

export function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    remember: () => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    restore: () => {
      const el = opener.current;
      opener.current = null;
      focusWhenLost(() => el);
    },
  };
}

/** State dialog bersyarat: `open(nilai)` mengingat pembuka, `close()` melepas dialog lalu mengembalikan fokus. */
export function useDialogState<T>() {
  const [value, setValue] = useState<T | null>(null);
  const focus = useReturnFocus();
  const open = (next: T) => {
    focus.remember();
    setValue(next);
  };
  const close = () => {
    setValue(null);
    focus.restore();
  };
  return [value, open, close] as const;
}
