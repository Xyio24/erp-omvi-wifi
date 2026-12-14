import { keepPreviousData, queryOptions, useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, errorMessage } from "./api";
import type {
  AreaSummary,
  AreaTree,
  CodePreview,
  CustomerListResponse,
  CustomerProfile,
  FeatureCollection,
  Lead,
  LeadBoard,
  LeadDetail,
  LeadHistoryEntry,
  LeadList,
  LeadSource,
  LeadStatus,
  Me,
  MessageFilters,
  MessageList,
  MessageTemplate,
  NearestOdp,
  Olt,
  Package,
  Settings,
  StaffMember,
  TemplateVariable,
  WaTarget,
  WhatsappStatus,
  WoBoard,
  WoDetail,
  WoList,
  WoOptions,
} from "./types";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => api<Me>("/me"),
  staleTime: 5 * 60_000,
  retry: false,
});

export const oltsQuery = queryOptions({ queryKey: ["topology", "olts"], queryFn: () => api<Olt[]>("/topology/olts") });
export const areasQuery = queryOptions({
  queryKey: ["topology", "areas"],
  queryFn: () => api<AreaSummary[]>("/topology/areas"),
});
export const areaTreeQuery = (areaId: string) =>
  queryOptions({ queryKey: ["topology", "areas", areaId, "tree"], queryFn: () => api<AreaTree>(`/topology/areas/${areaId}/tree`) });

export const mapFeaturesQuery = queryOptions({
  queryKey: ["topology", "map"],
  queryFn: () => api<FeatureCollection>("/map/features"),
});

export const packagesQuery = queryOptions({ queryKey: ["packages"], queryFn: () => api<Package[]>("/packages") });
export const templatesQuery = queryOptions({
  queryKey: ["message-templates"],
  queryFn: () => api<MessageTemplate[]>("/message-templates"),
});
export const templateVariablesQuery = queryOptions({
  queryKey: ["message-templates", "variables"],
  queryFn: () => api<TemplateVariable[]>("/message-templates/variables"),
  staleTime: Infinity,
});
export const settingsQuery = queryOptions({ queryKey: ["settings"], queryFn: () => api<Settings>("/settings") });
export const staffQuery = queryOptions({ queryKey: ["staff"], queryFn: () => api<StaffMember[]>("/staff") });

/** Parameter daftar pelanggan (sama dengan query string GET /customers). */
export interface CustomerListParams {
  q?: string;
  status?: string;
  areaId?: string;
  due?: "overdue" | "soon";
  fasum?: "0" | "1";
  sort?: "code" | "name" | "createdAt" | "nextDueDate" | "status";
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

/** Filter daftar lead (sama dengan query string GET /api/leads). */
export interface LeadQueryFilters {
  status?: LeadStatus;
  source?: LeadSource;
  closingByStaffId?: string;
  dateField?: "submitted" | "install";
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

function toQueryString(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
  return qs.toString();
}

/** Semua data pelanggan memakai prefix ["customers"] supaya mudah disegarkan setelah mutasi. */
export const customersQuery = (params: CustomerListParams) =>
  queryOptions({
    queryKey: ["customers", "list", params],
    queryFn: () => api<CustomerListResponse>(`/customers?${toQueryString({ ...params })}`),
    placeholderData: keepPreviousData,
  });

export const customerQuery = (id: string) =>
  queryOptions({ queryKey: ["customers", "detail", id], queryFn: () => api<CustomerProfile>(`/customers/${id}`) });

export const codePreviewQuery = (odpPortId: string) =>
  queryOptions({
    queryKey: ["customers", "code-preview", odpPortId],
    queryFn: () => api<CodePreview>(`/customers/code-preview?odpPortId=${encodeURIComponent(odpPortId)}`),
    staleTime: 0,
  });

export const nearestOdpsQuery = (lat: number, lng: number) =>
  queryOptions({
    queryKey: ["topology", "nearest", lat, lng],
    queryFn: () => api<NearestOdp[]>(`/topology/odps/nearest?${toQueryString({ lat, lng, limit: 3 })}`),
    staleTime: 60_000,
  });

/** Setelah data pelanggan berubah: daftar/profil + okupansi port (topologi & peta). */
export const CUSTOMER_KEYS: QueryKey[] = [["customers"], ["topology"]];
function queryString(params: object): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export const leadListQuery = (filters: LeadQueryFilters) =>
  queryOptions({
    queryKey: ["leads", "list", filters],
    queryFn: () => api<LeadList>(`/leads${queryString(filters)}`),
    placeholderData: keepPreviousData,
  });
export const leadBoardQuery = (filters: Omit<LeadQueryFilters, "status" | "page" | "pageSize">) =>
  queryOptions({
    queryKey: ["leads", "board", filters],
    queryFn: () => api<LeadBoard>(`/leads/board${queryString(filters)}`),
    placeholderData: keepPreviousData,
  });
export const leadQuery = (id: string) =>
  queryOptions({
    queryKey: ["leads", "detail", id],
    queryFn: () => api<LeadDetail>(`/leads/${id}`),
    // 404 (lead dihapus / milik sales lain) tidak perlu dicoba ulang
    retry: (count, e) => !(e instanceof ApiError && (e.status === 401 || e.status === 404)) && count < 2,
  });
export const leadHistoryQuery = (id: string) =>
  queryOptions({ queryKey: ["leads", "detail", id, "history"], queryFn: () => api<LeadHistoryEntry[]>(`/leads/${id}/history`) });

/**
 * Mutasi standar: toast sukses/gagal lalu segarkan query terkait.
 * `invalidate` berisi prefix query key yang perlu dimuat ulang.
 */
export function useApiMutation<TInput, TResult = unknown>(opts: {
  fn: (input: TInput) => Promise<TResult>;
  invalidate?: QueryKey[];
  success?: string | ((r: TResult) => string);
  onSuccess?: (r: TResult) => void;
}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: opts.fn,
    onSuccess: async (r) => {
      await Promise.all((opts.invalidate ?? []).map((queryKey) => qc.invalidateQueries({ queryKey })));
      if (opts.success) toast.success(typeof opts.success === "function" ? opts.success(r) : opts.success);
      opts.onSuccess?.(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

// ---------------------------------------------------------------------------
// Pesan WhatsApp
// ---------------------------------------------------------------------------
export const messagesQuery = (f: MessageFilters) => {
  const params = new URLSearchParams({ page: String(f.page), pageSize: String(f.pageSize) });
  if (f.status) params.set("status", f.status);
  if (f.templateKey) params.set("templateKey", f.templateKey);
  if (f.target) params.set("target", f.target);
  if (f.q) params.set("q", f.q);
  return queryOptions({
    queryKey: ["messages", "list", f],
    queryFn: ({ signal }) => api<MessageList>(`/messages?${params.toString()}`, { signal }),
    // Status antrean berubah di worker: segarkan berkala selama halaman terbuka
    refetchInterval: 15_000,
  });
};
export const waTargetsQuery = queryOptions({ queryKey: ["wa-targets"], queryFn: () => api<WaTarget[]>("/wa-targets") });
export const whatsappStatusQuery = queryOptions({
  queryKey: ["whatsapp", "status"],
  queryFn: () => api<WhatsappStatus>("/whatsapp/status"),
  refetchInterval: 30_000,
  retry: false,
});

// ---------------------------------------------------------------------------
// Work order
// ---------------------------------------------------------------------------

/** Filter daftar/papan WO (sama dengan query string GET /api/work-orders). */
export interface WoQueryFilters {
  type?: string;
  status?: string;
  assigneeId?: string;
  areaId?: string;
  dateField?: "created" | "scheduled";
  from?: string;
  to?: string;
  q?: string;
  mine?: "1";
  page?: number;
  pageSize?: number;
}

export const woListQuery = (filters: WoQueryFilters) =>
  queryOptions({
    queryKey: ["work-orders", "list", filters],
    queryFn: () => api<WoList>(`/work-orders${queryString(filters)}`),
    placeholderData: keepPreviousData,
  });
export const woBoardQuery = (filters: Omit<WoQueryFilters, "page" | "pageSize">) =>
  queryOptions({
    queryKey: ["work-orders", "board", filters],
    queryFn: () => api<WoBoard>(`/work-orders/board${queryString(filters)}`),
    placeholderData: keepPreviousData,
  });
export const woDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["work-orders", "detail", id],
    queryFn: () => api<WoDetail>(`/work-orders/${id}`),
    retry: (count, e) => !(e instanceof ApiError && (e.status === 401 || e.status === 404)) && count < 2,
  });
export const woOptionsQuery = queryOptions({
  queryKey: ["work-orders", "options"],
  queryFn: () => api<WoOptions>("/work-orders/options"),
  staleTime: 60_000,
});

/** Setelah WO berubah: WO, lead, pelanggan, topologi (port ODP terpakai/bebas) & pesan WA. */
export const WO_KEYS: QueryKey[] = [["work-orders"], ["leads"], ["customers"], ["topology"], ["messages"]];
