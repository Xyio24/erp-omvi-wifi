import { keepPreviousData, queryOptions, useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError, errorMessage } from "./api";
import type {
  AreaSummary,
  AreaTree,
  FeatureCollection,
  Lead,
  LeadBoard,
  LeadHistoryEntry,
  LeadList,
  LeadSource,
  LeadStatus,
  Me,
  MessageTemplate,
  Olt,
  Package,
  Settings,
  StaffMember,
  TemplateVariable,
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
    queryFn: () => api<Lead>(`/leads/${id}`),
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
