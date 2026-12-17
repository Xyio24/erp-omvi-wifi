/** Tipe respons & query modul Inventaris (dicerminkan dari apps/api/src/routes/inventory.ts & onu-assets.ts). */
import type { OnuStatus, PurchaseRequestStatus, StockLevel, StockMovementType } from "@omvi/core";
import { keepPreviousData, queryOptions, type QueryKey } from "@tanstack/react-query";
import { api } from "./api";
import type { SubscriptionStatus } from "./types";

export type { OnuStatus, PurchaseRequestStatus, StockLevel, StockMovementType };

/** Semua data inventaris memakai prefix ["inventory"] supaya mudah disegarkan setelah mutasi. */
export const INVENTORY_KEYS: QueryKey[] = [["inventory"]];

export interface InventoryItem {
  id: string;
  sku: string | null;
  name: string;
  category: string;
  brand: string | null;
  unit: string;
  minStock: number;
  isSerialized: boolean;
  active: boolean;
  notes: string | null;
  balance: number;
  level: StockLevel;
  createdAt: string;
  updatedAt: string;
}

export type MovementRefType = "work_order" | "purchase" | "manual" | "migration";

export interface StockMovement {
  id: string;
  itemId: string;
  itemName: string;
  itemUnit: string;
  itemSku: string | null;
  type: StockMovementType;
  qty: number;
  refType: MovementRefType | null;
  refId: string | null;
  refCode: string | null;
  staffId: string | null;
  staffName: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  movedAt: string;
  notes: string | null;
  createdByName: string | null;
  balanceAfter: number;
}

export interface MovementList {
  items: StockMovement[];
  total: number;
  page: number;
  pageSize: number;
}

export interface MyItems {
  staffId: string | null;
  items: {
    itemId: string;
    name: string;
    sku: string | null;
    unit: string;
    category: string;
    issued: number;
    returned: number;
    outstanding: number;
    lastMovedAt: string | null;
  }[];
  movements: {
    id: string;
    itemId: string;
    itemName: string;
    itemUnit: string;
    type: StockMovementType;
    qty: number;
    refType: MovementRefType | null;
    refCode: string | null;
    customerCode: string | null;
    customerName: string | null;
    movedAt: string;
    notes: string | null;
  }[];
}

export interface Supplier {
  id: string;
  name: string;
  contact: string | null;
  url: string | null;
  notes: string | null;
  purchaseCount?: number;
}

export interface PurchaseRequestSummary {
  id: string;
  code: string;
  title: string;
  status: PurchaseRequestStatus;
  supplierId: string | null;
  supplierName: string | null;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  receivedAt: string | null;
  lineCount: number;
  total: number;
  qtyOrdered: number;
  qtyReceived: number;
}

export interface PurchaseLine {
  id: string;
  lineNo: number;
  itemId: string | null;
  itemSku: string | null;
  itemName: string;
  category: string | null;
  qty: number;
  unit: string | null;
  unitPrice: number;
  receivedQty: number;
  link: string | null;
  notes: string | null;
  subtotal: number;
}

export interface AuditEntry {
  id: number;
  at: string;
  actorLabel: string | null;
  action: string;
  before: unknown;
  after: unknown;
}

export interface PurchaseRequestDetail {
  id: string;
  code: string;
  title: string;
  status: PurchaseRequestStatus;
  supplierId: string | null;
  supplierName: string | null;
  requestedByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  receivedAt: string | null;
  cancelReason: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  total: number;
  receivedTotal: number;
  allowedTransitions: PurchaseRequestStatus[];
  lines: PurchaseLine[];
  history: AuditEntry[];
  /** Batas persetujuan admin & apakah pengguna ini boleh menyetujui RAB ini (dihitung server). */
  approval: { adminLimit: number; canApprove: boolean; denyReason: string | null };
}

export interface OntModel {
  id: string;
  name: string;
  prefix: string;
  brand: string | null;
  category: string | null;
  lastNumber: number;
  provisioningTemplate: string | null;
  deviceCount: number;
  stockCount: number;
  installedCount: number;
}

export interface OnuDevice {
  id: string;
  assetCode: string;
  gponSn: string;
  status: OnuStatus;
  modelId: string;
  modelName: string;
  modelPrefix: string;
  receivedAt: string | null;
  issuedAt: string | null;
  qcStaffId: string | null;
  qcStaffName: string | null;
  qcAt: string | null;
  qcLabel: string | null;
  qcNote: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  hasSuperadminCredentials: boolean;
  subscriptionId: string | null;
  subscriptionStatus: SubscriptionStatus | null;
  pppoeUsername: string | null;
  customerId: string | null;
  customerCode: string | null;
  customerName: string | null;
}

export interface OnuList {
  items: OnuDevice[];
  total: number;
  page: number;
  pageSize: number;
  statusCounts: Record<OnuStatus, number>;
}

export interface SubscriptionOption {
  id: string;
  status: SubscriptionStatus;
  pppoeUsername: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  packageName: string | null;
}

export interface OnuDeviceDetail extends Omit<OnuDevice, "subscriptionId" | "subscriptionStatus" | "pppoeUsername" | "customerId" | "customerCode" | "customerName"> {
  hasSuperadminUser: boolean;
  hasSuperadminPassword: boolean;
  subscription: (SubscriptionOption & { status: SubscriptionStatus }) | null;
  allowedTransitions: OnuStatus[];
  history: AuditEntry[];
}

export interface BulkPreview {
  preview: true;
  error?: string;
  max: number;
  rows: { line: number; gponSn: string; hasCredentials: boolean; exists: boolean }[];
  errors: { line: number; message: string }[];
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

function qs(params: object): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
}

export interface ItemFilters {
  q?: string;
  category?: string;
  low?: "1";
  active?: "1" | "0" | "all";
}
export const itemsQuery = (f: ItemFilters = {}) =>
  queryOptions({
    queryKey: ["inventory", "items", f],
    queryFn: () => api<InventoryItem[]>(`/inventory/items${qs(f)}`),
    placeholderData: keepPreviousData,
  });

export interface MovementFilters {
  itemId?: string;
  type?: StockMovementType;
  staffId?: string;
  refType?: MovementRefType;
  refId?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}
export const movementsQuery = (f: MovementFilters) =>
  queryOptions({
    queryKey: ["inventory", "movements", f],
    queryFn: () => api<MovementList>(`/inventory/movements${qs(f)}`),
    placeholderData: keepPreviousData,
  });

export const myItemsQuery = (staffId?: string) =>
  queryOptions({
    queryKey: ["inventory", "my-items", staffId ?? "me"],
    queryFn: () => api<MyItems>(`/inventory/my-items${qs({ staffId })}`),
  });

export const suppliersQuery = queryOptions({
  queryKey: ["inventory", "suppliers"],
  queryFn: () => api<Supplier[]>("/inventory/suppliers"),
});

export const purchaseRequestsQuery = (f: { status?: PurchaseRequestStatus; q?: string }) =>
  queryOptions({
    queryKey: ["inventory", "purchase-requests", f],
    queryFn: () => api<PurchaseRequestSummary[]>(`/inventory/purchase-requests${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const purchaseRequestQuery = (id: string) =>
  queryOptions({
    queryKey: ["inventory", "purchase-requests", "detail", id],
    queryFn: () => api<PurchaseRequestDetail>(`/inventory/purchase-requests/${id}`),
  });

export const ontModelsQuery = queryOptions({
  queryKey: ["inventory", "ont-models"],
  queryFn: () => api<OntModel[]>("/inventory/ont-models"),
});

export interface OnuFilters {
  q?: string;
  status?: OnuStatus;
  modelId?: string;
  page?: number;
  pageSize?: number;
}
export const onuDevicesQuery = (f: OnuFilters) =>
  queryOptions({
    queryKey: ["inventory", "onu-devices", f],
    queryFn: () => api<OnuList>(`/inventory/onu-devices${qs(f)}`),
    placeholderData: keepPreviousData,
  });
export const onuDeviceQuery = (id: string) =>
  queryOptions({
    queryKey: ["inventory", "onu-devices", "detail", id],
    queryFn: () => api<OnuDeviceDetail>(`/inventory/onu-devices/${id}`),
  });
export const subscriptionOptionsQuery = (q: string) =>
  queryOptions({
    queryKey: ["inventory", "subscription-options", q],
    queryFn: () => api<SubscriptionOption[]>(`/inventory/onu-devices/subscription-options${qs({ q })}`),
    placeholderData: keepPreviousData,
  });
