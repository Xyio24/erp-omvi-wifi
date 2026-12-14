/**
 * Pembungkus IndexedDB tipis (tanpa dependensi): draf per WO, antrean kirim, foto lokal (Blob), dan metadata kecil.
 * Dipakai halaman & service worker (Background Sync), jadi tidak menyentuh DOM/window.
 */
export const DB_NAME = "omvi-teknisi";
export const DB_VERSION = 1;
export const STORES = ["drafts", "outbox", "photos", "meta"] as const;
export type StoreName = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    };
    req.onsuccess = () => {
      const db = req.result;
      // Ditutup dari tab lain (upgrade) -> buka ulang pada pemakaian berikutnya
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error ?? new Error("IndexedDB tidak bisa dibuka"));
    };
  });
  return opening;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Operasi IndexedDB gagal"));
  });
}

async function store(name: StoreName, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const db = await openDb();
  return db.transaction(name, mode).objectStore(name);
}

export async function idbGet<T>(name: StoreName, key: string): Promise<T | undefined> {
  return (await wrap((await store(name, "readonly")).get(key))) as T | undefined;
}

export async function idbPut(name: StoreName, key: string, value: unknown): Promise<void> {
  await wrap((await store(name, "readwrite")).put(value, key));
}

export async function idbDelete(name: StoreName, key: string): Promise<void> {
  await wrap((await store(name, "readwrite")).delete(key));
}

export async function idbAll<T>(name: StoreName): Promise<{ key: string; value: T }[]> {
  const s = await store(name, "readonly");
  const [keys, values] = await Promise.all([wrap(s.getAllKeys()), wrap(s.getAll())]);
  return keys.map((k, i) => ({ key: String(k), value: values[i] as T }));
}

export async function idbClear(name: StoreName): Promise<void> {
  await wrap((await store(name, "readwrite")).clear());
}

/** Hapus semua data teknisi di perangkat ini (dipakai saat keluar akun). */
export async function idbClearAll(): Promise<void> {
  for (const name of STORES) await idbClear(name);
}
