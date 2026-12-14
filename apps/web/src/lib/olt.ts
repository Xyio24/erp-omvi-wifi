/**
 * Tipe & query untuk provisioning ONU, aksi jarak jauh ONU, dan rotasi password PPPoE (API: /api/olt/*).
 */
import { isFinalOltRunStatus, type OltAction, type OltMode, type OltRunStatus, type PppoeRotationStatus } from "@omvi/core";
import { queryOptions } from "@tanstack/react-query";
import { api } from "./api";

export interface OltEffective {
  mode: OltMode;
  reason: string | null;
  zteDryRun: boolean;
  provisioningDryRun: boolean;
  oltLive: boolean;
}

export interface OltOps {
  id: string;
  name: string;
  model: string;
  mgmtHost: string | null;
  cliProtocol: "telnet" | "ssh" | null;
  cliPort: number | null;
  cliUsername: string | null;
  hasCliPassword: boolean;
  liveMode: boolean;
  cliProblem: string | null;
  effective: OltEffective;
}

export interface OltRun {
  id: string;
  action: OltAction;
  label: string;
  oltId: string;
  subscriptionId: string | null;
  workOrderId: string | null;
  rotationId: string | null;
  mode: OltMode | null;
  status: OltRunStatus;
  params: Record<string, unknown>;
  commands: string[];
  output: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  attempts: number;
  actorLabel: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ProvisionQueueItem {
  workOrderId: string;
  workOrderCode: string;
  type: string;
  workOrderStatus: string;
  scheduledDate: string | null;
  subscriptionId: string;
  subscriptionStatus: string;
  onuIndex: number | null;
  hasPppoePassword: boolean;
  customerCode: string;
  customerName: string;
  ponCode: string | null;
  oltId: string | null;
  oltName: string | null;
  oltLive: boolean | null;
  ontSn: string | null;
  lastRunStatus: OltRunStatus | null;
  lastRunAction: OltAction | null;
}

export interface ProvisionPreview {
  subscriptionId: string;
  oltId: string;
  oltName: string;
  ponCode: string;
  onuIndex: number;
  sn: string;
  onuName: string;
  templateSource: "default" | "override";
  templateModel: string | null;
  revealed: boolean;
  commands: string[];
  warnings: string[];
  effective: OltEffective;
}

export interface Rotation {
  id: string;
  subscriptionId: string;
  status: PppoeRotationStatus;
  dryRun: boolean;
  error: string | null;
  requestedByLabel: string;
  onuDoneAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  hasNewPassword: boolean;
  open: boolean;
}

export interface RotationRow {
  subscriptionId: string;
  status: string;
  pppoeUsername: string;
  rotatedAt: string | null;
  onuIndex: number | null;
  customerCode: string;
  customerName: string;
  ponCode: string | null;
  oltName: string | null;
  oltLive: boolean | null;
  rotationId: string | null;
  rotationStatus: PppoeRotationStatus | null;
  rotationError: string | null;
  rotationUpdatedAt: string | null;
}

export interface SubscriptionOlt {
  subscriptionId: string;
  status: string;
  ponCode: string | null;
  onuIndex: number | null;
  dismantleOrders: { id: string; code: string; status: string }[];
  olt: OltOps | null;
  rotation: Rotation | null;
  runs: OltRun[];
}

export interface ScanResult {
  pon: string;
  uncfg: { sn: string; model: string | null; state: string | null; tempIndex: number | null }[];
  usedIndexes: number[];
  nextFreeOnuIndex: number | null;
}

export const OLT_KEYS = [["olt"]] as const;

export const oltOpsQuery = queryOptions({ queryKey: ["olt", "olts"], queryFn: () => api<OltOps[]>("/olt/olts") });
export const provisionQueueQuery = queryOptions({ queryKey: ["olt", "queue"], queryFn: () => api<ProvisionQueueItem[]>("/olt/queue") });
export const rotationsQuery = (scope: "pending" | "all", q: string) =>
  queryOptions({
    queryKey: ["olt", "rotations", scope, q],
    queryFn: () => api<RotationRow[]>(`/olt/rotations?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  });
export const oltRunsQuery = (filters: { oltId?: string; subscriptionId?: string; workOrderId?: string; limit?: number } = {}) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== "") params.set(k, String(v));
  return queryOptions({ queryKey: ["olt", "runs", filters], queryFn: () => api<OltRun[]>(`/olt/runs?${params}`) });
};
export const subscriptionOltQuery = (subscriptionId: string) =>
  queryOptions({ queryKey: ["olt", "subscription", subscriptionId], queryFn: () => api<SubscriptionOlt>(`/olt/subscriptions/${subscriptionId}`) });

/** Pantau satu run sampai selesai (polling 1,5 detik selama masih menunggu/berjalan). */
export const oltRunQuery = (id: string | null) =>
  queryOptions({
    queryKey: ["olt", "run", id],
    enabled: id !== null,
    queryFn: () => api<OltRun>(`/olt/runs/${id}`),
    refetchInterval: (q) => (q.state.data && isFinalOltRunStatus(q.state.data.status) ? false : 1500),
  });
