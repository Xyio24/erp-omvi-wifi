/**
 * Bilah lengket milik halaman (FilterBar di atas, StickyActionBar di bawah) menutupi tepi <main>. Kerangka memberi
 * scroll-padding tetap (atas 64px untuk bilah atas, bawah 96px untuk bilah aksi bawah), tetapi bilah halaman bisa lebih
 * tinggi, jadi elemen yang difokus lewat Tab bisa tersembunyi di belakangnya. Hook ini menimpa scroll-padding <main>
 * dengan tinggi bilah yang diukur selama halaman terpasang, lalu mengembalikannya ke nilai kerangka.
 */
import { useEffect, type RefObject } from "react";

/** Tinggi bilah atas kaca (top-14). */
export const TOP_BAR_PX = 56;

/** scroll-padding untuk bilah setinggi `height` di tepi `edge`, dengan jarak 8px. Murni (diuji). */
export function stickyScrollPadding(height: number, edge: "top" | "bottom"): number {
  const h = Math.max(0, Math.round(height));
  return (edge === "top" ? TOP_BAR_PX : 0) + h + 8;
}

export function useStickyScrollPadding(
  containerRef: RefObject<HTMLElement | null>,
  pick: (container: HTMLElement) => Element | null | undefined,
  edge: "top" | "bottom",
  active = true,
) {
  useEffect(() => {
    if (!active) return;
    // <main> kerangka adalah wadah gulir (satu-satunya landmark main); tanpa impor app-shell supaya helper bisa diuji di Node
    const main = document.querySelector("main");
    const container = containerRef.current;
    const bar = container ? pick(container) : null;
    if (!main || !(bar instanceof HTMLElement)) return;
    const prop = edge === "top" ? "scrollPaddingTop" : "scrollPaddingBottom";
    const apply = () => {
      main.style[prop] = `${stickyScrollPadding(bar.offsetHeight, edge)}px`;
    };
    apply();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    ro?.observe(bar);
    return () => {
      ro?.disconnect();
      main.style[prop] = "";
    };
    // pick sengaja tidak masuk deps: pemilih elemen statis per halaman
  }, [containerRef, edge, active]);
}
