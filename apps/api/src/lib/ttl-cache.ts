/**
 * Cache hasil singkat (dalam proses) untuk pembacaan berat yang sering dibuka banyak orang dan hanya berubah
 * mengikuti siklus poller. Permintaan yang datang bersamaan (dalam TTL) berbagi satu perhitungan; galat tidak
 * disimpan. TTL 0 (tes) mematikannya. Jumlah kunci dibatasi supaya parameter yang beragam tidak menumpuk memori.
 */
export interface TtlCache<T> {
  get(key: string, compute: () => Promise<T>): Promise<T>;
  clear(): void;
}

export function createTtlCache<T>(ttlMs: number, maxKeys = 32): TtlCache<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key, compute) {
      if (ttlMs <= 0) return compute();
      const now = Date.now();
      const hit = entries.get(key);
      if (hit && now - hit.at <= ttlMs) return hit.value;
      const entry = { at: now, value: compute() };
      entries.delete(key);
      entries.set(key, entry);
      // Buang yang tertua bila kebanyakan kunci
      while (entries.size > maxKeys) entries.delete(entries.keys().next().value as string);
      entry.value.catch(() => {
        if (entries.get(key) === entry) entries.delete(key);
      });
      return entry.value;
    },
    clear: () => entries.clear(),
  };
}
