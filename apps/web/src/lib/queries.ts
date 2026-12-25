import { keepPreviousData, partialMatchKey, queryOptions, useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { GoLiveReport } from "@omvi/core";
import { toast } from "sonner";
import { api, errorMessage, shouldRetryQuery } from "./api";
import type {
  AreaSummary,
  BillingDismantleList,
  BillingIsolationList,
  BillingJobRuns,
  BillingOverview,
  BillingReminderList,
  AreaTree,
  CableCollection,
  CableSummary,
  CashAccountOption,
  CashierCustomer,
  CashierLookup,
  CodePreview,
  CustomerListResponse,
  CustomerProfile,
  Dashboard,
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
  NetworkJobAction,
  NetworkPreview,
  NetworkStatus,
  NocStateChange,
  OnuStateHistory,
  OpticalHistory,
  ProblemOnuList,
  TrafficHistory,
  NocSummary,
  Olt,
  Package,
  ReconciliationResult,
  RouterDevice,
  PaymentDetail,
  PaymentFilters,
  PaymentList,
  PaymentRecap,
  Settings,
  StaffMember,
  QueueStatusReport,
  SystemStatus,
  TicketBoard,
  TicketDetail,
  TicketList,
  TicketOptions,
  TicketSummary,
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

/** Layer peta jaringan; jalur kabel dimuat terpisah lewat cablesQuery (bisa diedit di peta). */
export const mapFeaturesQuery = queryOptions({
  queryKey: ["topology", "map"],
  queryFn: () => api<FeatureCollection>("/map/features?layers=areas,olts,rks,odps,customers,links"),
});

/** Titik OLT/RK/ODP saja (orientasi di pemilih koordinat). */
export const mapNodesQuery = queryOptions({
  queryKey: ["topology", "map", "nodes"],
  queryFn: () => api<FeatureCollection>("/map/features?layers=olts,rks,odps"),
  staleTime: 60_000,
});

/** Di bawah prefix ["topology"] supaya ikut segar saat RK/ODP berubah (label ujung kabel). */
export const CABLE_KEYS: QueryKey[] = [["topology", "cables"]];
export const cablesQuery = queryOptions({
  queryKey: ["topology", "cables", "list"],
  queryFn: () => api<CableCollection>("/cables"),
});
export const cableSummaryQuery = queryOptions({
  queryKey: ["topology", "cables", "summary"],
  queryFn: () => api<CableSummary>("/cables/summary"),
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
    retry: shouldRetryQuery,
  });
export const leadHistoryQuery = (id: string) =>
  queryOptions({ queryKey: ["leads", "detail", id, "history"], queryFn: () => api<LeadHistoryEntry[]>(`/leads/${id}/history`) });

/**
 * Murni (diuji): query yang ikut disegarkan, yaitu semua di bawah prefix `invalidate` kecuali prefix `skip`.
 * Dipakai untuk detail rekaman yang baru dihapus: menyegarkannya selagi dialog atau halamannya masih terpasang
 * hanya menghasilkan 404 dan galat konsol sebelum ditutup.
 */
export function refetchUnless(skip: readonly QueryKey[] = []) {
  return (query: { queryKey: QueryKey }) => !skip.some((key) => partialMatchKey(query.queryKey, key));
}

/**
 * Mutasi standar: toast sukses/gagal lalu segarkan query terkait.
 * `invalidate` berisi prefix query key yang perlu dimuat ulang; `skipRefetch` prefix di dalamnya yang dilewati.
 */
export function useApiMutation<TInput, TResult = unknown>(opts: {
  fn: (input: TInput) => Promise<TResult>;
  invalidate?: QueryKey[];
  skipRefetch?: QueryKey[];
  success?: string | ((r: TResult) => string);
  onSuccess?: (r: TResult) => void;
}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: opts.fn,
    onSuccess: async (r) => {
      const predicate = refetchUnless(opts.skipRefetch);
      await Promise.all((opts.invalidate ?? []).map((queryKey) => qc.invalidateQueries({ queryKey, predicate })));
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
// Status server (backup ke NAS, reboot setelah update kernel)
// ---------------------------------------------------------------------------
export const goLiveQuery = queryOptions({
  queryKey: ["go-live"],
  queryFn: () => api<GoLiveReport & { checkedAt: string }>("/go-live"),
  // Hanya dibaca saat dibuka atau diperiksa ulang; tidak perlu polling
  staleTime: 0,
  retry: false,
});

export const systemStatusQuery = queryOptions({
  queryKey: ["system", "status"],
  queryFn: () => api<SystemStatus>("/system/status"),
  // Banner reboot harus cepat muncul; pemantau host menulis status tiap 5 menit
  refetchInterval: 60_000,
  retry: false,
});

export const queueStatusQuery = queryOptions({
  queryKey: ["system", "queues"],
  queryFn: () => api<QueueStatusReport>("/system/queues"),
  refetchInterval: 30_000,
  retry: false,
});

// ---------------------------------------------------------------------------
// MikroTik: router, aksi jaringan, rekonsiliasi
// ---------------------------------------------------------------------------
/** Semua data jaringan memakai prefix ["network"]. */
export const routersQuery = queryOptions({ queryKey: ["network", "routers"], queryFn: () => api<RouterDevice[]>("/network/routers") });
export const networkStatusQuery = queryOptions({
  queryKey: ["network", "status"],
  queryFn: () => api<NetworkStatus>("/network/status"),
  staleTime: 30_000,
});
/** fromRouter: membaca router terdaftar (hanya perintah baca) supaya selisih sesuai keadaan sebenarnya. */
export const networkPreviewQuery = (subscriptionId: string, action: NetworkJobAction, fromRouter = true) =>
  queryOptions({
    queryKey: ["network", "preview", subscriptionId, action, fromRouter],
    queryFn: () => api<NetworkPreview>(`/network/subscriptions/${subscriptionId}/preview?action=${action}${fromRouter ? "&fromRouter=true" : ""}`),
    staleTime: 0,
    retry: false,
  });
/** Rekonsiliasi membaca router langsung: hanya dijalankan saat diminta (tombol), tanpa retry otomatis. */
export const reconciliationQuery = (routerId: string | undefined) =>
  queryOptions({
    queryKey: ["network", "reconciliation", routerId ?? "default"],
    queryFn: () => api<ReconciliationResult>(`/network/reconciliation${routerId ? `?routerId=${routerId}` : ""}`),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

// ---------------------------------------------------------------------------
// Kasir & pembayaran (prefix ["payments"] & ["cashier"])
// ---------------------------------------------------------------------------
export const cashierLookupQuery = (q: string) =>
  queryOptions({
    queryKey: ["cashier", "lookup", q],
    queryFn: ({ signal }) => api<CashierLookup>(`/cashier/lookup${queryString({ q })}`, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
export const cashierCustomerQuery = (customerId: string) =>
  queryOptions({
    queryKey: ["cashier", "customer", customerId],
    queryFn: () => api<CashierCustomer & { today: string }>(`/cashier/customers/${customerId}`),
  });
export const cashAccountsQuery = queryOptions({
  queryKey: ["cashier", "cash-accounts"],
  queryFn: () => api<CashAccountOption[]>("/cashier/cash-accounts"),
  staleTime: 5 * 60_000,
});
export const paymentsQuery = (filters: PaymentFilters) =>
  queryOptions({
    queryKey: ["payments", "list", filters],
    queryFn: ({ signal }) => api<PaymentList>(`/payments${queryString(filters)}`, { signal }),
    placeholderData: keepPreviousData,
  });
export const paymentQuery = (id: string) =>
  queryOptions({
    queryKey: ["payments", "detail", id],
    queryFn: () => api<PaymentDetail>(`/payments/${id}`),
    retry: shouldRetryQuery,
  });
export const paymentRecapQuery = (date: string) =>
  queryOptions({ queryKey: ["payments", "recap", date], queryFn: () => api<PaymentRecap>(`/payments/recap${queryString({ date })}`) });

/** Setelah pembayaran dicatat / dibatalkan: kasir, riwayat & profil pelanggan ikut disegarkan. */
export const PAYMENT_KEYS: QueryKey[] = [["payments"], ["cashier"], ["customers"]];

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
    retry: shouldRetryQuery,
  });
export const woOptionsQuery = queryOptions({
  queryKey: ["work-orders", "options"],
  queryFn: () => api<WoOptions>("/work-orders/options"),
  staleTime: 60_000,
});

/** Setelah WO berubah: WO, lead, pelanggan, topologi (port ODP terpakai/bebas) & pesan WA. */
export const WO_KEYS: QueryKey[] = [["work-orders"], ["leads"], ["customers"], ["topology"], ["messages"]];

// ---------------------------------------------------------------------------
// NOC (data poller)
// ---------------------------------------------------------------------------
/** Halaman NOC: data dari poller, diperbarui otomatis tiap 30 detik. */
export const nocSummaryQuery = queryOptions({
  queryKey: ["noc", "summary"],
  queryFn: () => api<NocSummary>("/noc/summary"),
  refetchInterval: 30_000,
});
export const nocStateChangesQuery = queryOptions({
  queryKey: ["noc", "state-changes"],
  queryFn: () => api<NocStateChange[]>("/noc/state-changes?hours=24&limit=30"),
  refetchInterval: 30_000,
});

// ---------------------------------------------------------------------------
// Dashboard & grafik NOC
// ---------------------------------------------------------------------------
export const dashboardQuery = (months = 12) =>
  queryOptions({
    queryKey: ["dashboard", months],
    queryFn: () => api<Dashboard>(`/dashboard?months=${months}`),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });

export const nocProblemOnusQuery = queryOptions({
  queryKey: ["noc", "problem-onus"],
  queryFn: () => api<ProblemOnuList>("/noc/problem-onus?limit=100"),
  refetchInterval: 60_000,
});

/** Rentang riwayat NOC dalam jam; dihitung saat query dijalankan (bukan di queryKey). */
export const nocOpticalQuery = (subscriptionId: string, hours: number) =>
  queryOptions({
    queryKey: ["noc", "optical", subscriptionId, hours],
    queryFn: () => api<OpticalHistory>(`/noc/subscriptions/${subscriptionId}/optical?${rangeQuery(hours)}`),
    staleTime: 30_000,
  });

export const nocTrafficQuery = (subscriptionId: string, hours: number) =>
  queryOptions({
    queryKey: ["noc", "traffic", subscriptionId, hours],
    queryFn: () => api<TrafficHistory>(`/noc/subscriptions/${subscriptionId}/traffic?${rangeQuery(hours)}`),
    staleTime: 30_000,
  });

export const nocStateQuery = (subscriptionId: string, hours: number) =>
  queryOptions({
    queryKey: ["noc", "state", subscriptionId, hours],
    queryFn: () => api<OnuStateHistory>(`/noc/subscriptions/${subscriptionId}/state?${rangeQuery(hours)}`),
    staleTime: 30_000,
  });

function rangeQuery(hours: number): string {
  const to = new Date();
  const from = new Date(to.getTime() - hours * 3_600_000);
  return `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
}

// ---------------------------------------------------------------------------
// Helpdesk / tiket
// ---------------------------------------------------------------------------

/** Filter daftar/papan tiket (sama dengan query string GET /api/tickets). */
export interface TicketQueryFilters {
  status?: string;
  priority?: string;
  category?: string;
  assigneeId?: string;
  customerId?: string;
  workOrderId?: string;
  mine?: "1";
  unassigned?: "1";
  breached?: "1";
  q?: string;
  sort?: "newest" | "sla";
  page?: number;
  pageSize?: number;
}

export const ticketListQuery = (filters: TicketQueryFilters, enabled = true) =>
  queryOptions({
    queryKey: ["tickets", "list", filters],
    queryFn: () => api<TicketList>(`/tickets${queryString(filters)}`),
    placeholderData: keepPreviousData,
    enabled,
  });
export const ticketBoardQuery = (filters: Omit<TicketQueryFilters, "page" | "pageSize" | "sort">) =>
  queryOptions({
    queryKey: ["tickets", "board", filters],
    queryFn: () => api<TicketBoard>(`/tickets/board${queryString(filters)}`),
    placeholderData: keepPreviousData,
  });
export const ticketDetailQuery = (id: string) =>
  queryOptions({
    queryKey: ["tickets", "detail", id],
    queryFn: () => api<TicketDetail>(`/tickets/${id}`),
    retry: shouldRetryQuery,
  });
export const ticketOptionsQuery = queryOptions({
  queryKey: ["tickets", "options"],
  queryFn: () => api<TicketOptions>("/tickets/options"),
  staleTime: 60_000,
});
/** Lencana menu Tiket & dashboard: tiket berjalan / terlambat; disegarkan berkala. */
export const ticketSummaryQuery = (enabled = true) =>
  queryOptions({
    queryKey: ["tickets", "summary"],
    queryFn: () => api<TicketSummary>("/tickets/summary"),
    refetchInterval: 60_000,
    enabled,
    retry: false,
  });

/** Setelah tiket berubah: tiket, WO (tiket bisa membuat WO), pelanggan & pesan WA. */
export const TICKET_KEYS: QueryKey[] = [["tickets"], ["work-orders"], ["customers"], ["messages"]];

// ---------------------------------------------------------------------------
// Penagihan (kandidat isolir, reminder hari ini, kandidat cabut, riwayat job)
// ---------------------------------------------------------------------------
export const billingOverviewQuery = queryOptions({
  queryKey: ["billing", "overview"],
  queryFn: () => api<BillingOverview>("/billing/overview"),
  refetchInterval: 60_000,
});
export const billingIsolationQuery = queryOptions({
  queryKey: ["billing", "isolation"],
  queryFn: () => api<BillingIsolationList>("/billing/isolation-candidates"),
});
export const billingRemindersQuery = queryOptions({
  queryKey: ["billing", "reminders"],
  queryFn: () => api<BillingReminderList>("/billing/reminders"),
  // Status pesan berubah di worker / saat dikirim manual
  refetchInterval: 30_000,
});
export const billingDismantleQuery = queryOptions({
  queryKey: ["billing", "dismantle"],
  queryFn: () => api<BillingDismantleList>("/billing/dismantle-candidates"),
});
export const billingJobRunsQuery = queryOptions({
  queryKey: ["billing", "job-runs"],
  queryFn: () => api<BillingJobRuns>("/billing/job-runs"),
  refetchInterval: 15_000,
});
/** Setelah isolir / tunda isolir / WO dismantle: semua daftar penagihan + pelanggan dimuat ulang. */
export const BILLING_KEYS: QueryKey[] = [["billing"], ["customers"], ["work-orders"], ["messages"]];
