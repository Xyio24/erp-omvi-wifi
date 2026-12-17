/**
 * Kembalikan fokus ke tombol pembuka saat dialog yang dipasang bersyarat ({open && <XDialog />}) dilepas.
 * <dialog> bawaan hanya memulihkan fokus lewat close(); bila elemennya langsung dilepas dari DOM, fokus jatuh
 * ke <body> dan pengguna keyboard kehilangan posisinya (temuan crawler --click=safe, 18 Des 2026).
 * Dipakai kasir, penagihan, dan pembayaran online; kandidat untuk dipindah ke kit Dialog (lihat wiringNotes).
 */
import { useEffect, useState } from "react";

/** Panggil di komponen dialog yang dipasang/dilepas bersama dialognya. Pembuka dicatat saat render pertama. */
export function useReturnFocus(): void {
  const [opener] = useState<HTMLElement | null>(() =>
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      if (!opener) return;
      // Setelah React melepas <dialog>: pembuka yang ikut hilang (baris terhapus) dibiarkan
      window.setTimeout(() => {
        if (opener.isConnected) opener.focus();
      }, 0);
    },
    [opener],
  );
}

/** Versi komponen untuk dialog milik modul lain: pasang di sebelahnya dalam cabang bersyarat yang sama. */
export function ReturnFocus(): null {
  useReturnFocus();
  return null;
}
