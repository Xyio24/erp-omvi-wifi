/**
 * Media query sebagai state React. Dipakai bila versi HP dan desktop sebuah komponen berbeda strukturnya:
 * hanya satu versi yang dirender, jadi teks yang sama tidak pernah muncul dua kali di DOM (mode ketat E2E).
 */
import { useSyncExternalStore } from "react";

export const MOBILE_QUERY = "(max-width: 639.98px)";
export const BELOW_MD_QUERY = "(max-width: 767.98px)";

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const mq = window.matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false),
    () => false,
  );
}
