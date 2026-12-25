/**
 * Dialog di atas <dialog> bawaan (showModal): fokus terkunci, Esc menutup, latar inert. Bingkai kaca
 * (kepala, kaki, tepi) mengelilingi badan putih buram; latar #11182752 tanpa blur. Di bawah 640px menjadi
 * lembar bawah selebar layar (radius atas 22px), tombol kaki ditumpuk dengan tombol utama di paling bawah.
 * Tanpa pegangan seret karena lembar ini memang tidak bisa diseret (R-26).
 * Klik latar hanya menutup bila dismissOnBackdrop (konfirmasi, dialog baca saja): form panjang tidak hilang
 * karena klik meleset.
 * Fokus kembali ke pembuka saat dialog ditutup (Escape, tombol, simpan) dan saat dilepas selagi terbuka
 * (induk me-render dialog secara bersyarat), termasuk pembuka item menu (Menu kit memindah fokus ke pemicunya lebih dulu). Bila
 * pembuka sudah hilang, hilang sesaat setelah ditutup (baris pindah setelah data disegarkan), atau dialog dibuka tanpa
 * pembuka (dari URL), `returnFocus` memberi target cadangan.
 * Fokus awal: showModal memfokus kontrol pertama (tombol Tutup). `autoFocus` React tidak berlaku di sini karena
 * dipanggil saat dialog masih tertutup; tandai isian yang harus difokus dengan `data-autofocus`.
 */
import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Button } from "./button";
import { focusWhenLost } from "./focus";
import { GlassSurface } from "./glass";

/** Cukup untuk logika pengembalian fokus; diuji tanpa DOM. */
interface FocusNode {
  readonly isConnected: boolean;
}

/**
 * Murni (diuji): elemen yang menerima fokus setelah dialog ditutup atau dilepas, atau null bila fokus dibiarkan.
 * Fokus hanya dipindah bila hilang (tidak ada, di <body>, atau di elemen yang sudah lepas), supaya fokus yang sudah
 * dipindah pengguna atau dialog berikutnya tidak direbut. Urutan target: pembuka yang masih terpasang, lalu
 * `fallback` (mis. tautan baris untuk detail yang dibuka dari URL, saat pembukanya <body>).
 */
export function focusReturnTarget<T extends FocusNode>({
  active,
  body,
  opener,
  fallback,
}: {
  active: FocusNode | null;
  body: FocusNode | null;
  opener: T | null;
  fallback?: () => T | null | undefined;
}): T | null {
  const lost = !active || active === body || !active.isConnected;
  if (!lost) return null;
  if (opener && opener !== body && opener.isConnected) return opener;
  const alt = fallback?.();
  return alt && alt !== body && alt.isConnected ? alt : null;
}

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** Lebar dialog; "xl" untuk konten besar seperti peta. `wide` = "lg". */
  size?: "md" | "lg" | "xl";
  /** Kelas tambahan untuk badan dialog (mis. tanpa padding untuk peta). */
  bodyClassName?: string;
  /** Klik di luar kotak menutup dialog. Hanya untuk konfirmasi dan dialog baca saja. */
  dismissOnBackdrop?: boolean;
  /** "pwa": tombol Tutup 48px di layar sentuh, sesuai target sentuh aplikasi teknisi (bawaan 44px). */
  touchTarget?: "standard" | "pwa";
  /**
   * Target fokus cadangan setelah ditutup, dipakai hanya bila pembuka sudah tidak ada di halaman (juga bila hilang
   * sesaat setelah ditutup, mis. baris pindah ke bagian lain setelah simpan) atau dialog dibuka tanpa pembuka
   * (mis. detail yang dibuka dari URL `?onu=<id>`: fokus ke tautan baris itu).
   */
  returnFocus?: () => HTMLElement | null | undefined;
}

export function Dialog({ open, onClose, title, description, children, footer, wide, size, bodyClassName, dismissOnBackdrop, touchTarget, returnFocus }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const openerRef = useRef<HTMLElement | null>(null);
  // Terbuka atau tidak: dialog yang sudah ditutup lalu dilepas tidak boleh memindah fokus siapa pun
  const shownRef = useRef(false);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  });
  const restoreFocus = () => {
    focusReturnTarget({ active: document.activeElement, body: document.body, opener: openerRef.current, fallback: returnFocusRef.current })?.focus();
    // Pembuka yang baru dipulihkan bisa hilang sesaat kemudian (baris pindah setelah data disegarkan): pakai cadangan
    const fallback = returnFocusRef.current;
    if (fallback) focusWhenLost(fallback);
  };
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      d.showModal();
      shownRef.current = true;
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  // Induk yang me-render {open && <Dialog open />} melepas dialog tanpa close(), jadi browser tidak
  // mengembalikan fokus ke pembuka dan fokus jatuh ke <body>. Kembalikan sendiri, hanya bila fokus memang hilang.
  useEffect(
    () => () => {
      if (shownRef.current) restoreFocus();
    },
    [],
  );

  return (
    <GlassSurface
      as="dialog"
      variant="frame"
      ref={ref as never}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={(e) => {
        // Event "close" milik <dialog> lain di dalamnya (mis. pemilih peta di dalam form) ikut diteruskan
        // React ke handler dialog induk: hanya tanggapi close milik dialog ini sendiri.
        if (e.target !== ref.current) return;
        shownRef.current = false;
        // Browser sudah mengembalikan fokus ke pembuka; bila pembuka itu hilang, pakai target cadangan
        restoreFocus();
        onClose();
      }}
      onClick={(e) => {
        if (dismissOnBackdrop && e.target === ref.current) onClose();
      }}
      className={cn(
        "m-auto w-[calc(100%-2rem)] overflow-hidden rounded-sheet border border-outline p-0 text-ink shadow-floating backdrop:bg-scrim",
        "max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:rounded-t-sheet-top max-sm:border-b-0",
        { md: "sm:max-w-lg", lg: "sm:max-w-2xl", xl: "sm:max-w-4xl" }[size ?? (wide ? "lg" : "md")],
      )}
    >
      {open && (
        <div className="flex max-h-[85vh] flex-col max-sm:max-h-[90dvh] max-sm:pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
            <div className="min-w-0 pt-1.5">
              <h2 id={titleId} className="text-xl font-semibold text-ink">
                {title}
              </h2>
              {description && (
                <p id={descId} className="mt-1 text-sm text-ink-soft">
                  {description}
                </p>
              )}
            </div>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Tutup" className={cn("size-11 shrink-0 text-ink-soft", touchTarget === "pwa" ? "pointer-coarse:size-12" : "pointer-coarse:size-11")}>
              <X className="size-5" aria-hidden />
            </Button>
          </div>
          <div className={cn("mx-1 overflow-y-auto rounded-control bg-surface px-4 py-4", !footer && "mb-1", bodyClassName)}>{children}</div>
          {footer && <div className="flex justify-end gap-2 px-5 py-3 max-sm:flex-col max-sm:items-stretch">{footer}</div>}
        </div>
      )}
    </GlassSurface>
  );
}
