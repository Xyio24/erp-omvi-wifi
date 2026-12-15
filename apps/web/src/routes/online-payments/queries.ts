import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { qs } from "../finance/shared";
import type { GatewayConfig, GatewaySummary, OnlineCharge, OnlineChargeList, ReconciliationRun, ReviewQueue } from "./types";

/** Semua query pembayaran online memakai prefix ["gateway"] supaya mudah disegarkan setelah mutasi. */
export const GATEWAY_KEYS = [["gateway"], ["finance"]];

export interface ChargeFilters {
  status?: string;
  provider?: string;
  channel?: string;
  from?: string;
  to?: string;
  q?: string;
  page: number;
  pageSize: number;
}

export const chargesQuery = (f: ChargeFilters) =>
  queryOptions({
    queryKey: ["gateway", "charges", f],
    queryFn: () => api<OnlineChargeList>(`/payment-gateway/charges${qs(f)}`),
    placeholderData: keepPreviousData,
    // Status berubah lewat webhook: segarkan berkala selama halaman terbuka
    refetchInterval: 30_000,
  });

export const reviewQuery = queryOptions({ queryKey: ["gateway", "review"], queryFn: () => api<ReviewQueue>("/payment-gateway/review"), refetchInterval: 30_000 });
export const gatewaySummaryQuery = queryOptions({ queryKey: ["gateway", "summary"], queryFn: () => api<GatewaySummary>("/payment-gateway/summary"), refetchInterval: 60_000 });
export const gatewayConfigQuery = queryOptions({ queryKey: ["gateway", "config"], queryFn: () => api<GatewayConfig>("/payment-gateway/config") });
export const publicSettingsQuery = queryOptions({
  queryKey: ["gateway", "public-settings"],
  queryFn: () => api<{ enabled: boolean; channels: ("qris" | "va")[]; banks: { code: string; name: string }[] }>("/payment-gateway/public-settings"),
});
export const reconciliationsQuery = queryOptions({
  queryKey: ["gateway", "reconciliations"],
  queryFn: () => api<{ items: ReconciliationRun[] }>("/payment-gateway/reconciliations"),
});
export const reconciliationQuery = (id: string) =>
  queryOptions({ queryKey: ["gateway", "reconciliations", id], queryFn: () => api<ReconciliationRun>(`/payment-gateway/reconciliations/${id}`) });
/** Tagihan online yang masih menunggu bayar untuk satu layanan (peringatan kasir). */
export const pendingChargesQuery = (subscriptionId: string) =>
  queryOptions({
    queryKey: ["gateway", "pending", subscriptionId],
    queryFn: () => api<{ items: OnlineCharge[] }>(`/payment-gateway/pending${qs({ subscriptionId })}`),
  });
