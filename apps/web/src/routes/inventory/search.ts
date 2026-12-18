/**
 * Parameter URL halaman Inventaris (?tab=, plus ?onu= / ?rab= untuk detail yang sedang dibuka). Detail di URL
 * membuat baris tabel menjadi tautan sungguhan (bisa dibuka di tab baru, tombol Kembali menutup detail).
 * Dipisah dari halaman supaya halaman tetap dimuat terpisah (lazy).
 */
export const INVENTORY_TABS = ["barang", "saya", "mutasi", "aset", "model", "rab", "supplier"] as const;
export type InventoryTab = (typeof INVENTORY_TABS)[number];

export interface InventorySearch {
  tab?: InventoryTab;
  /** Id aset ONT yang detailnya terbuka. */
  onu?: string;
  /** Id RAB yang detailnya terbuka. */
  rab?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseInventorySearch(s: Record<string, unknown>): InventorySearch {
  const tab = INVENTORY_TABS.find((t) => t === s.tab);
  const id = (v: unknown) => (typeof v === "string" && UUID_RE.test(v) ? v : undefined);
  const onu = id(s.onu);
  const rab = id(s.rab);
  return { ...(tab ? { tab } : {}), ...(onu ? { onu } : {}), ...(rab ? { rab } : {}) };
}
