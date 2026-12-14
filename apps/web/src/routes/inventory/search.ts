/** Parameter URL halaman Inventaris (?tab=). Dipisah dari halaman supaya halaman tetap dimuat terpisah (lazy). */
export const INVENTORY_TABS = ["barang", "saya", "mutasi", "aset", "model", "rab", "supplier"] as const;
export type InventoryTab = (typeof INVENTORY_TABS)[number];

export interface InventorySearch {
  tab?: InventoryTab;
}

export function parseInventorySearch(s: Record<string, unknown>): InventorySearch {
  const tab = INVENTORY_TABS.find((t) => t === s.tab);
  return tab ? { tab } : {};
}
