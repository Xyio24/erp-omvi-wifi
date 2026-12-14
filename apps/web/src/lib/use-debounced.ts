import { useEffect, useState } from "react";

/** Nilai yang baru berubah setelah `delayMs` tanpa perubahan (mis. pencarian & cek coverage saat mengetik). */
export function useDebounced<T>(value: T, delayMs = 400): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}
