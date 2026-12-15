/** Tipe & query alarm NOC (berdiri sendiri supaya lib/queries.ts dan lib/types.ts tidak perlu diubah). */
import type { AlarmScopeType, AlarmSeverity, AlarmType } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api";

export interface AlarmItem {
  id: string;
  scopeType: AlarmScopeType;
  scopeId: string;
  scopeLabel: string | null;
  type: AlarmType;
  severity: AlarmSeverity;
  title: string;
  detail: string | null;
  affectedCount: number;
  parentAlarmId: string | null;
  ticket: { id: string; code: string | null; status: string | null } | null;
  startedAt: string;
  clearedAt: string | null;
  ackAt: string | null;
  ackBy: string | null;
  ackNote: string | null;
  notifiedAt: string | null;
  childCount: number;
}

export interface AlarmList {
  items: AlarmItem[];
  total: number;
}

export interface AffectedCustomer {
  subscriptionId: string;
  customerId: string;
  code: string;
  name: string;
  odpCode: string | null;
  state: string | null;
}

export interface AlarmDetail {
  alarm: AlarmItem & { ackByName: string | null };
  parent: AlarmItem | null;
  children: AlarmItem[];
  affectedCustomers: AffectedCustomer[];
  affectedTotal: number;
}

export interface AlarmCount {
  open: number;
  unacked: number;
  bySeverity: Record<AlarmSeverity, number>;
  topSeverity: AlarmSeverity | null;
}

export interface MapAlarm {
  alarmId: string;
  scopeId: string;
  type: AlarmType;
  severity: AlarmSeverity;
  title: string;
  affectedCount: number;
  isChild: boolean;
}
export interface AlarmMapState {
  odps: MapAlarm[];
  rks: MapAlarm[];
  pons: MapAlarm[];
  olts: MapAlarm[];
  subscriptions: (MapAlarm & { customerId: string | null })[];
}

export interface SubscriptionAlarms {
  active: AlarmItem[];
  upstream: AlarmItem[];
  recent: AlarmItem[];
}

export interface MaintenanceWindowItem {
  id: string;
  scopeType: AlarmScopeType;
  scopeId: string;
  scopeLabel: string | null;
  startsAt: string;
  endsAt: string;
  reason: string;
  active: boolean;
}

export interface AlarmFilters {
  scopeType?: string;
  severity?: string;
  type?: string;
  areaId?: string;
}

const params = (f: AlarmFilters, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams(extra);
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** Daftar alarm segar sendiri: polling tiap 15 detik selama halaman terbuka. */
const POLL_MS = 15_000;

export const alarmsQuery = (f: AlarmFilters) =>
  queryOptions({
    queryKey: ["alarms", "active", f],
    queryFn: ({ signal }) => api<AlarmList>(`/alarms${params(f)}`, { signal }),
    refetchInterval: POLL_MS,
  });

export const alarmHistoryQuery = (f: AlarmFilters, offset: number, limit = 30) =>
  queryOptions({
    queryKey: ["alarms", "history", f, offset, limit],
    queryFn: ({ signal }) => api<AlarmList>(`/alarms/history${params(f, { offset: String(offset), limit: String(limit) })}`, { signal }),
  });

export const alarmDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["alarms", "detail", id],
    queryFn: ({ signal }) => api<AlarmDetail>(`/alarms/${id}`, { signal }),
    refetchInterval: POLL_MS,
  });

export const alarmCountQuery = queryOptions({
  queryKey: ["alarms", "count"],
  queryFn: () => api<AlarmCount>("/alarms/count"),
  refetchInterval: 30_000,
  retry: false,
});

/** Peran yang boleh membaca alarm (sama dengan requireRole("noc", "admin") di API; owner & super admin selalu lolos). */
export function canViewAlarms(roles: readonly string[]): boolean {
  return roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
}

/** Status alarm untuk peta; `enabled` false untuk peran tanpa akses supaya tidak memanggil API (pasti 403) tiap 30 detik. */
export const alarmMapQuery = (enabled: boolean) =>
  queryOptions({
    queryKey: ["alarms", "map"],
    queryFn: () => api<AlarmMapState>("/alarms/map"),
    refetchInterval: 30_000,
    retry: false,
    enabled,
  });

export const subscriptionAlarmsQuery = (subscriptionId: string) =>
  queryOptions({
    queryKey: ["alarms", "subscription", subscriptionId],
    queryFn: ({ signal }) => api<SubscriptionAlarms>(`/alarms/by-subscription/${subscriptionId}`, { signal }),
    refetchInterval: 30_000,
    retry: false,
  });

export const maintenanceQuery = queryOptions({
  queryKey: ["alarms", "maintenance"],
  queryFn: () => api<{ items: MaintenanceWindowItem[] }>("/alarms/maintenance"),
});

export const SEVERITY_TONE: Record<AlarmSeverity, "red" | "amber" | "blue" | "slate"> = { critical: "red", major: "red", minor: "amber", info: "slate" };
