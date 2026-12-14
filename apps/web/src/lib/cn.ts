import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Gabungkan kelas Tailwind. Berdiri sendiri (tanpa @omvi/core) agar halaman publik tetap kecil. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
