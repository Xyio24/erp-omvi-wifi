/** Parameter URL halaman Penagihan (dipisah dari halaman yang dimuat lazy). */
export const BILLING_TABS = ["isolasi", "reminder", "cabut", "riwayat"] as const;
export type BillingTab = (typeof BILLING_TABS)[number];

export interface BillingSearch {
  tab: BillingTab;
}

export function parseBillingSearch(s: Record<string, unknown>): BillingSearch {
  const tab = BILLING_TABS.find((t) => t === s.tab);
  return { tab: tab ?? "isolasi" };
}
