/**
 * Fokus setelah kontrol yang diaktifkan hilang (R-32, WCAG 2.4.3): tombol yang menyembunyikan dirinya ("Ganti",
 * "Tandai terkirim", "Hapus file"), baris yang terhapus atau pindah, tombol yang menjadi nonaktif setelah dipakai.
 * Tanpa ini fokus jatuh ke <body> dan pengguna keyboard atau pembaca layar kehilangan posisinya.
 * Dialog kit memakai hal yang sama untuk `returnFocus` bila pembukanya hilang setelah data disegarkan.
 */

/** Cukup untuk logika fokus; diuji tanpa DOM. */
export interface FocusNode {
  readonly isConnected: boolean;
  readonly disabled?: boolean;
}

/** Fokus hilang: tidak ada, di <body>, di elemen yang sudah lepas, atau di tombol yang kini nonaktif. */
export function focusIsLost(active: FocusNode | null, body: FocusNode | null): boolean {
  return !active || active === body || !active.isConnected || active.disabled === true;
}

export type FocusStep<T> = { focus: T } | "wait" | "stop";

/**
 * Murni (diuji): satu langkah per frame.
 * - Fokus masih di kontrol asal (belum hilang): tunggu, render ulang mungkin belum terjadi.
 * - Fokus sudah dipindah ke elemen lain (pengguna, dialog berikutnya): berhenti, fokus itu tidak direbut.
 * - Fokus hilang: kandidat pertama yang terpasang dan aktif; belum ada (data masih dimuat): tunggu.
 */
export function lostFocusStep<T extends FocusNode>({
  active,
  body,
  origin,
  candidates,
}: {
  active: FocusNode | null;
  body: FocusNode | null;
  origin: FocusNode | null;
  candidates: ReadonlyArray<() => T | null | undefined>;
}): FocusStep<T> {
  if (!focusIsLost(active, body)) return active === origin ? "wait" : "stop";
  for (const get of candidates) {
    const el = get();
    if (el && el !== body && el.isConnected && el.disabled !== true) return { focus: el };
  }
  return "wait";
}

/** Sekitar satu detik: cukup untuk render ulang setelah data disegarkan, tidak cukup lama untuk mengejutkan pengguna. */
const MAX_FRAMES = 60;

/**
 * Pindahkan fokus ke kandidat pertama yang tersedia begitu fokus hilang. Panggil saat kontrol diaktifkan, atau di
 * onSuccess mutasi. Kandidat dievaluasi ulang tiap frame sampai fokus dipindah, fokus dipindah pihak lain, atau
 * batas waktu habis. Kandidat yang bukan kontrol (judul, wadah) perlu tabIndex={-1}.
 */
export function focusWhenLost(...candidates: Array<() => HTMLElement | null | undefined>): void {
  if (typeof document === "undefined") return;
  const origin = document.activeElement;
  let frames = MAX_FRAMES;
  const tick = () => {
    const step = lostFocusStep({ active: document.activeElement as FocusNode | null, body: document.body, origin, candidates });
    if (step === "stop") return;
    if (step !== "wait") {
      step.focus.focus();
      return;
    }
    frames -= 1;
    if (frames > 0) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
