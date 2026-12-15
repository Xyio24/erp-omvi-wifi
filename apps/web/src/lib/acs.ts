/**
 * Tipe & query untuk GenieACS (TR-069) pada ONT (API: /api/acs/*). Snapshot perangkat tidak pernah memuat password.
 */
import { isFinalAcsRunStatus, type AcsAction, type AcsLinkSource, type AcsMode, type AcsRunStatus, type AcsSnapshot, type GenieacsSettings } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api } from "./api";

export interface AcsStatus {
  settings: GenieacsSettings;
  hasCredentials: boolean;
  /** Saran alamat NBI dari server (GENIEACS_NBI_URL), bukan nilai tersimpan. */
  defaultNbiUrl: string | null;
  sync: { lastSyncAt: string | null; lastStatus: string | null; lastError: string | null; deviceCount: number | null };
  counts: { total: number; linked: number; unlinked: number; conflicts: number; stale: number };
  /** Mode efektif tugas tulis: dry_run sampai liveWrites menyala; null bila integrasi mati. */
  writeMode: AcsMode | null;
  wifiViaAcs: boolean;
}

export interface AcsDevice {
  id: string;
  acsId: string;
  manufacturer: string | null;
  productClass: string | null;
  serialNumber: string | null;
  softwareVersion: string | null;
  hardwareVersion: string | null;
  lastInformAt: string | null;
  stale: boolean;
  subscriptionId: string | null;
  linkSource: AcsLinkSource | null;
  linkConflict: string | null;
  linkedAt: string | null;
  refreshedAt: string;
  snapshot: AcsSnapshot | null;
}

export interface AcsDeviceListItem extends Omit<AcsDevice, "snapshot"> {
  ssids: string[];
  hostCount: number;
  wanConnected: boolean | null;
  wanUsernames: string[];
  dataModel: string | null;
  customer: { id: string; code: string; name: string; pppoeUsername: string } | null;
}

export interface AcsRun {
  id: string;
  action: AcsAction;
  label: string;
  deviceId: string | null;
  subscriptionId: string | null;
  mode: AcsMode | null;
  status: AcsRunStatus;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
  actorLabel: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface SubscriptionAcs {
  enabled: boolean;
  wifiViaAcs: boolean;
  writeMode: AcsMode | null;
  device: AcsDevice | null;
  runs: AcsRun[];
}

export interface LinkCandidate {
  subscriptionId: string;
  customerCode: string;
  customerName: string;
  pppoeUsername: string;
  status: string;
}

export type AcsScope = "all" | "linked" | "unlinked" | "stale";

export const ACS_KEYS = [["acs"]] as const;

export const acsStatusQuery = queryOptions({ queryKey: ["acs", "status"], queryFn: () => api<AcsStatus>("/acs/status"), refetchInterval: 30_000 });
export const acsDevicesQuery = (scope: AcsScope, q: string) =>
  queryOptions({
    queryKey: ["acs", "devices", scope, q],
    queryFn: () => api<AcsDeviceListItem[]>(`/acs/devices?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  });
export const acsSubscriptionQuery = (subscriptionId: string) =>
  queryOptions({ queryKey: ["acs", "subscription", subscriptionId], queryFn: () => api<SubscriptionAcs>(`/acs/subscriptions/${subscriptionId}`) });
export const acsLinkCandidatesQuery = (q: string) =>
  queryOptions({
    queryKey: ["acs", "link-candidates", q],
    enabled: q.trim().length >= 2,
    queryFn: () => api<LinkCandidate[]>(`/acs/link-candidates?q=${encodeURIComponent(q.trim())}`),
  });

/** Pantau satu run sampai selesai (polling 1,5 detik selama masih menunggu/berjalan). */
export const acsRunQuery = (id: string | null) =>
  queryOptions({
    queryKey: ["acs", "run", id],
    enabled: id !== null,
    queryFn: () => api<AcsRun>(`/acs/runs/${id}`),
    refetchInterval: (q) => (q.state.data && isFinalAcsRunStatus(q.state.data.status) ? false : 1500),
  });

export function formatUptime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return "–";
  const d = Math.floor(sec / 86_400);
  const h = Math.floor((sec % 86_400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} hari ${h} jam`;
  if (h > 0) return `${h} jam ${m} menit`;
  return `${m} menit`;
}
