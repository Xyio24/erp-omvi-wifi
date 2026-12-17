import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * twMerge yang mengenal token desain dari styles.css. Tanpa ini "text-display" dibaca sebagai warna teks
 * (lalu warna teks asli dibuang), dan "rounded-pill"/"shadow-raised" tidak pernah menimpa nilai lama.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["display", "headline"],
      radius: ["chip", "control", "sheet", "sheet-top", "pill"],
      shadow: ["raised", "floating"],
      container: ["page", "form", "read"],
    },
  },
});

/** Gabungkan kelas Tailwind. Berdiri sendiri (tanpa @omvi/core) agar halaman publik tetap kecil. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
