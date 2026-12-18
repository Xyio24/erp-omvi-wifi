/** Pembantu kecil portal: navigasi berbasis History API dan pemuat data (tanpa router/query client). */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { PortalApiError } from "./client";

export const LOGIN_PATH = "/portal/masuk";

export function navigate(path: string, replace = false) {
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function usePath(): string {
  const [path, setPath] = useState(() => window.location.pathname.replace(/\/+$/, "") || "/");
  useEffect(() => {
    const on = () => setPath(window.location.pathname.replace(/\/+$/, "") || "/");
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return path;
}

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Muat data; sesi habis (401) membawa pengguna ke halaman masuk. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = [], opts: { refreshMs?: (data: T | null) => number | null } = {}): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const refreshRef = useRef(opts.refreshMs);
  refreshRef.current = opts.refreshMs;

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    fnRef
      .current()
      .then((data) => {
        if (!alive) return;
        setState({ data, error: null, loading: false });
        const next = refreshRef.current?.(data) ?? null;
        if (next) timer = window.setTimeout(() => setTick((t) => t + 1), next);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        if (e instanceof PortalApiError && e.status === 401) {
          navigate(LOGIN_PATH, true);
          return;
        }
        setState((s) => ({ data: s.data, error: e instanceof Error ? e.message : "Terjadi gangguan. Coba lagi nanti.", loading: false }));
      });
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  // "Coba lagi" sesudah galat: galat hilang dan status memuat tampil lagi. Muat ulang biasa (sesudah kirim
  // formulir, penyegaran berkala) membiarkan isi lama tetap tampil supaya tidak berkedip.
  const reload = useCallback(() => {
    setState((s) => (s.error ? { data: s.data, error: null, loading: true } : s));
    setTick((t) => t + 1);
  }, []);
  return { ...state, reload };
}

/** Tautan internal tanpa muat ulang halaman. */
export function linkProps(path: string) {
  return {
    href: path,
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(path);
    },
  };
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Terjadi gangguan. Coba lagi nanti.");
