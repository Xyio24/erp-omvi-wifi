/**
 * Tipe & query voucher hotspot (API: /api/hotspot/*).
 */
import type { HotspotAction, HotspotPermissions, HotspotRunStatus, NetworkMode, VoucherStatus } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api } from "./api";

export interface HotspotMeta {
  permissions: HotspotPermissions;
  settings: { allowSaleUnsynced: boolean; resellerCommissionPercent: number; hasLoginUrl: boolean; defaultRouterId: string | null };
  statuses: Record<VoucherStatus, string>;
}

export interface HotspotOptions {
  cashAccounts: { id: string; name: string; type: "cash" | "bank" | "ewallet" }[];
  routers: { id: string; name: string; liveMode: boolean }[];
  resellers: { id: string; name: string }[];
}

export interface HotspotProfile {
  id: string;
  routerId: string;
  routerName: string;
  name: string;
  mikrotikProfile: string;
  serverName: string | null;
  uptimeLimit: string | null;
  uptimeLabel: string;
  quotaBytes: number | null;
  quotaLabel: string;
  sharedUsers: number;
  rateLimit: string | null;
  price: number;
  validityDays: number | null;
  active: boolean;
  notes: string | null;
}

export interface HotspotRun {
  id: string;
  action: HotspotAction;
  actionLabel: string;
  routerId: string;
  batchId: string | null;
  mode: NetworkMode | null;
  status: HotspotRunStatus;
  commands: string[];
  result: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
  actorLabel: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface VoucherBatch {
  id: string;
  code: string;
  profileId: string;
  profileName: string;
  routerId: string;
  count: number;
  prefix: string;
  codeLength: number;
  status: "active" | "cancelled";
  notes: string | null;
  createdByLabel: string;
  createdAt: string;
  statusCounts: Partial<Record<VoucherStatus, number>>;
}

export interface VoucherBatchDetail extends VoucherBatch {
  profile: { id: string; name: string; price: number };
  routerName: string;
  runs: HotspotRun[];
}

export interface VoucherItem {
  id: string;
  batchId: string;
  batchCode: string;
  profileId: string;
  profileName: string;
  seq: number;
  codeMasked: string;
  status: VoucherStatus;
  price: number;
  soldAt: string | null;
  syncedAt: string | null;
  syncError: string | null;
  retireRequestedAt: string | null;
  firstUsedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  usedUptimeSec: number;
  usedBytes: number;
}

export interface VoucherList {
  items: VoucherItem[];
  total: number;
}

export interface HotspotSale {
  id: string;
  voucherCount: number;
  total: number;
  soldByLabel: string;
  resellerName: string | null;
  commissionAmount: number;
  notes: string | null;
  soldAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface SaleReport {
  from: string;
  to: string;
  totals: { sales: number; vouchers: number; revenue: number; commission: number };
  byDay: { day: string; vouchers: number; revenue: number }[];
  bySeller: { seller: string; vouchers: number; revenue: number }[];
  byProfile: { profile: string; vouchers: number; revenue: number }[];
}

export interface VoucherCard {
  id: string;
  seq: number;
  code: string;
  codeGrouped: string;
  profileName: string;
  price: number;
  duration: string;
  quota: string;
  validity: string;
  batchCode: string;
  loginLink: string | null;
}

export interface PrintSheet {
  company: string;
  ssid: string;
  ssidWarnings: string[];
  dnsName: string;
  note: string;
  hasQr: boolean;
  cards: VoucherCard[];
}

export const hotspotMetaQuery = queryOptions({ queryKey: ["hotspot", "meta"], queryFn: () => api<HotspotMeta>("/hotspot/meta"), staleTime: 60_000 });
export const hotspotOptionsQuery = queryOptions({ queryKey: ["hotspot", "options"], queryFn: () => api<HotspotOptions>("/hotspot/options"), staleTime: 60_000 });
export const hotspotProfilesQuery = queryOptions({ queryKey: ["hotspot", "profiles"], queryFn: () => api<HotspotProfile[]>("/hotspot/profiles") });
export const voucherBatchesQuery = queryOptions({
  queryKey: ["hotspot", "batches"],
  queryFn: () => api<VoucherBatch[]>("/hotspot/batches"),
  // Status kirim ke router berubah di worker: segarkan berkala selama halaman terbuka
  refetchInterval: 15_000,
});
export const voucherBatchQuery = (id: string) =>
  queryOptions({ queryKey: ["hotspot", "batch", id], queryFn: () => api<VoucherBatchDetail>(`/hotspot/batches/${id}`), refetchInterval: 10_000 });

export interface VoucherFilters {
  batchId?: string;
  status?: VoucherStatus | "";
  code?: string;
  page: number;
  pageSize: number;
}
export const vouchersQuery = (f: VoucherFilters) => {
  const params = new URLSearchParams({ limit: String(f.pageSize), offset: String((f.page - 1) * f.pageSize) });
  if (f.batchId) params.set("batchId", f.batchId);
  if (f.status) params.set("status", f.status);
  if (f.code) params.set("code", f.code);
  return queryOptions({
    queryKey: ["hotspot", "vouchers", f],
    queryFn: () => api<VoucherList>(`/hotspot/vouchers?${params.toString()}`),
    refetchInterval: 20_000,
  });
};
export const hotspotSalesQuery = (from: string, to: string) =>
  queryOptions({ queryKey: ["hotspot", "sales", from, to], queryFn: () => api<HotspotSale[]>(`/hotspot/sales?from=${from}&to=${to}`) });
export const saleReportQuery = (from: string, to: string) =>
  queryOptions({ queryKey: ["hotspot", "report", from, to], queryFn: () => api<SaleReport>(`/hotspot/sales/report?from=${from}&to=${to}`) });
export const hotspotRunsQuery = queryOptions({
  queryKey: ["hotspot", "runs"],
  queryFn: () => api<HotspotRun[]>("/hotspot/runs"),
  refetchInterval: 15_000,
});

export function printSheetQuery(params: { batchId?: string; from?: number; to?: number; ids?: string }) {
  const q = new URLSearchParams();
  if (params.batchId) q.set("batchId", params.batchId);
  if (params.from) q.set("from", String(params.from));
  if (params.to) q.set("to", String(params.to));
  if (params.ids) q.set("ids", params.ids);
  return queryOptions({
    queryKey: ["hotspot", "print", params],
    queryFn: () => api<PrintSheet>(`/hotspot/print?${q.toString()}`),
    // Kode voucher: jangan disimpan di cache lama
    gcTime: 0,
    staleTime: 0,
  });
}

/** Kunci idempoten per percobaan jual (dibuat ulang setelah berhasil / dialog dibuka lagi). */
export function newIdempotencyKey(): string {
  return `jual-${crypto.randomUUID()}`;
}

export const RUN_STATUS_TONE: Record<HotspotRunStatus, "slate" | "green" | "amber" | "red" | "blue"> = {
  queued: "slate",
  running: "blue",
  ok: "green",
  partial: "amber",
  failed: "red",
  skipped: "slate",
  dry_run: "amber",
};

export const VOUCHER_STATUS_TONE: Record<VoucherStatus, "slate" | "green" | "amber" | "red" | "blue" | "purple"> = {
  generated: "slate",
  synced: "blue",
  sold: "green",
  active: "purple",
  used: "slate",
  expired: "amber",
  disabled: "red",
};
