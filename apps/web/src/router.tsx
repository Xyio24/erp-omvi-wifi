import type { QueryClient } from "@tanstack/react-query";
import { lazy } from "react";
import { createRootRouteWithContext, createRoute, createRouter, lazyRouteComponent, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "./components/layout/app-shell";
import { BareNotFound, NotFoundPage, RouteError, RoutePending } from "./components/layout/route-states";
import { isUnauthorized } from "./lib/api";
import { parseHelpSearch } from "./lib/help-path";
import { parseMapSearch } from "./lib/map-search";
import { meQuery } from "./lib/queries";
import { requireTechnicianSession } from "./pwa/session";
import { CustomersPage, parseCustomerListSearch } from "./routes/customers/index";
import { NewCustomerPage } from "./routes/customers/new";
import { CustomerProfilePage, parseProfileSearch } from "./routes/customers/profile";
import { DashboardPage } from "./routes/dashboard";
import { parseInventorySearch } from "./routes/inventory/search";
import { parseFinanceSearch } from "./routes/finance/search";
import { parseBillingSearch } from "./routes/billing/search";
import { parseReportsSearch } from "./routes/reports/search";
import { parseHotspotPrintSearch } from "./routes/hotspot/print-search";
import { parseCashierSearch, parsePaymentHistorySearch, parseReceiptSearch, parseRecapSearch } from "./routes/kasir/search";
import { LeadDetailPage } from "./routes/leads/detail";
import { LeadsPage } from "./routes/leads/index";
import { LeadQuickPage } from "./routes/leads/quick";
import { parseLeadSearch } from "./routes/leads/shared";
import { LoginPage } from "./routes/login";
import { ReconciliationPage } from "./routes/network/reconciliation";
import { RoutersPage } from "./routes/network/routers";
import { SettingsPage } from "./routes/settings";
import { StaffPage } from "./routes/staff";
import { GoLivePage } from "./routes/go-live";
import { SystemPage } from "./routes/system";
import { WorkOrderDetailPage } from "./routes/work-orders/detail";
import { WorkOrdersPage } from "./routes/work-orders/index";
import { MyTasksPage } from "./routes/work-orders/my-tasks";
import { ValidationQueuePage } from "./routes/work-orders/validation-queue";
import { NewWorkOrderPage } from "./routes/work-orders/new";
import { parseNewWoSearch, parseWoSearch } from "./routes/work-orders/shared";
import { TemplatesPage } from "./routes/templates";
import { TicketDetailPage } from "./routes/tickets/detail";
import { TicketsPage } from "./routes/tickets/index";
import { parseTicketSearch } from "./routes/tickets/shared";
import { InboxPage } from "./routes/inbox/index";
import { AreaPage } from "./routes/topology/area";
import { TopologyPage } from "./routes/topology/index";

// Halaman teknisi yang menerima parameter: dimuat terpisah lewat lazy()
const TeknisiWoDetail = lazy(() => import("./routes/teknisi/wo-detail").then((m) => ({ default: m.WoDetailPage })));
const HotspotPrintLazy = lazy(() => import("./routes/hotspot/print").then((m) => ({ default: m.HotspotPrintPage })));
const TeknisiWoForm = lazy(() => import("./routes/teknisi/form").then((m) => ({ default: m.WoFormPage })));

interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: BareNotFound,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (s: Record<string, unknown>): { redirect?: string } => (typeof s.redirect === "string" ? { redirect: s.redirect } : {}),
  component: function LoginRoute() {
    const { redirect: to } = loginRoute.useSearch();
    return <LoginPage redirectTo={to} />;
  },
});

/** Wajib sesi aktif; tanpa sesi diarahkan ke halaman login. */
async function requireSession({ context, location }: { context: RouterContext; location: { href: string } }) {
  try {
    await context.queryClient.ensureQueryData(meQuery);
  } catch (e) {
    if (isUnauthorized(e)) throw redirect({ to: "/login", search: { redirect: location.href } });
    throw e;
  }
}

/** Layout ber-login: semua halaman di bawahnya wajib sesi aktif. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AppShell,
  beforeLoad: requireSession,
  notFoundComponent: NotFoundPage,
});

/** Alamat yang tidak dikenal untuk pengguna yang sudah masuk: 404 di dalam kerangka (menu tetap tampil). */
const appNotFoundRoute = createRoute({ getParentRoute: () => appRoute, path: "$", component: NotFoundPage });

/** Layout cetak (kuitansi): wajib login, tanpa menu & header aplikasi. */
const printRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "print",
  component: Outlet,
  beforeLoad: requireSession,
});

// PWA teknisi: layout & halaman sendiri (mobile-first, bisa offline), dimuat terpisah dari aplikasi desktop
const teknisiRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/teknisi",
  component: lazyRouteComponent(() => import("./routes/teknisi/layout"), "TeknisiLayout"),
  beforeLoad: requireTechnicianSession,
});
const teknisiTasksRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./routes/teknisi/tasks"), "TasksPage"),
});
const teknisiWoRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "wo/$woId",
  component: function TeknisiWoRoute() {
    const { woId } = teknisiWoRoute.useParams();
    return <TeknisiWoDetail woId={woId} />;
  },
});
const teknisiFormRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "wo/$woId/isi",
  component: function TeknisiFormRoute() {
    const { woId } = teknisiFormRoute.useParams();
    return <TeknisiWoForm woId={woId} />;
  },
});
const teknisiQueueRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "antrean",
  component: lazyRouteComponent(() => import("./routes/teknisi/queue"), "QueuePage"),
});
const teknisiAccountRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "akun",
  component: lazyRouteComponent(() => import("./routes/teknisi/account"), "AccountPage"),
});
/** Alamat /teknisi/* yang tidak ada: 404 di kerangka teknisi. Tanpa ini splat "$" kerangka kantor yang menangkapnya. */
const teknisiNotFoundRoute = createRoute({
  getParentRoute: () => teknisiRoute,
  path: "$",
  component: lazyRouteComponent(() => import("./routes/teknisi/not-found"), "NotFoundPage"),
});

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: DashboardPage });
// Peta (MapLibre ~1 MB) dimuat terpisah hanya saat dibuka.
const mapRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/map",
  // ?customer=<uuid> (profil pelanggan) atau ?lat=&lng=&radius=&odp= (fokus titik + radius coverage dari menu Lead)
  validateSearch: parseMapSearch,
  component: lazyRouteComponent(() => import("./routes/map"), "MapPage"),
});
const customersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/customers",
  validateSearch: parseCustomerListSearch,
  component: function CustomersRoute() {
    return <CustomersPage search={customersRoute.useSearch()} />;
  },
});
const newCustomerRoute = createRoute({ getParentRoute: () => appRoute, path: "/customers/new", component: NewCustomerPage });
const customerRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/customers/$customerId",
  validateSearch: parseProfileSearch,
  component: function CustomerRoute() {
    const { customerId } = customerRoute.useParams();
    const { tab } = customerRoute.useSearch();
    return <CustomerProfilePage customerId={customerId} tab={tab ?? "ringkasan"} />;
  },
});
const topologyRoute = createRoute({ getParentRoute: () => appRoute, path: "/topology", component: TopologyPage });
const areaRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/topology/areas/$areaId",
  component: function AreaRoute() {
    const { areaId } = areaRoute.useParams();
    return <AreaPage areaId={areaId} />;
  },
});
const leadsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/leads",
  validateSearch: parseLeadSearch,
  component: function LeadsRoute() {
    return <LeadsPage search={leadsRoute.useSearch()} />;
  },
});
const leadQuickRoute = createRoute({ getParentRoute: () => appRoute, path: "/leads/new", component: LeadQuickPage });
const leadDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/leads/$leadId",
  component: function LeadDetailRoute() {
    const { leadId } = leadDetailRoute.useParams();
    return <LeadDetailPage leadId={leadId} />;
  },
});
const workOrdersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/work-orders",
  validateSearch: parseWoSearch,
  component: function WorkOrdersRoute() {
    return <WorkOrdersPage search={workOrdersRoute.useSearch()} />;
  },
});
const newWorkOrderRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/work-orders/new",
  validateSearch: parseNewWoSearch,
  component: function NewWorkOrderRoute() {
    return <NewWorkOrderPage initialType={newWorkOrderRoute.useSearch().type} />;
  },
});
const validationQueueRoute = createRoute({ getParentRoute: () => appRoute, path: "/work-orders/validation", component: ValidationQueuePage });
const workOrderRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/work-orders/$woId",
  component: function WorkOrderRoute() {
    const { woId } = workOrderRoute.useParams();
    return <WorkOrderDetailPage woId={woId} />;
  },
});
const ticketsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets",
  validateSearch: parseTicketSearch,
  component: function TicketsRoute() {
    return <TicketsPage search={ticketsRoute.useSearch()} />;
  },
});
const ticketRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/tickets/$ticketId",
  component: function TicketRoute() {
    const { ticketId } = ticketRoute.useParams();
    return <TicketDetailPage ticketId={ticketId} />;
  },
});
const inboxRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/inbox",
  validateSearch: (s: Record<string, unknown>): { c?: string } => (typeof s.c === "string" && /^[0-9a-f-]{36}$/i.test(s.c) ? { c: s.c } : {}),
  component: function InboxRoute() {
    const { c } = inboxRoute.useSearch();
    const navigate = inboxRoute.useNavigate();
    return <InboxPage conversationId={c} onSelect={(id) => void navigate({ search: id ? { c: id } : {}, replace: true })} />;
  },
});
const myTasksRoute = createRoute({ getParentRoute: () => appRoute, path: "/my-tasks", component: MyTasksPage });
// Pesan WhatsApp dimuat terpisah saat dibuka
const messagesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/messages",
  component: lazyRouteComponent(() => import("./routes/messages"), "MessagesPage"),
});
// Inventaris (stok, aset ONT, RAB) dimuat terpisah saat dibuka
const inventoryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/inventory",
  validateSearch: parseInventorySearch,
  component: lazyRouteComponent(() => import("./routes/inventory/index"), "InventoryPage"),
});
// Kasir & pembayaran dimuat terpisah saat dibuka
const cashierRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/kasir",
  validateSearch: parseCashierSearch,
  component: lazyRouteComponent(() => import("./routes/kasir/index"), "CashierPage"),
});
// Penagihan (kandidat isolir, reminder, kandidat cabut, riwayat job) dimuat terpisah saat dibuka
const billingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/penagihan",
  validateSearch: parseBillingSearch,
  component: lazyRouteComponent(() => import("./routes/billing/index"), "BillingPage"),
});
// Laporan lanjutan & ekspor dimuat terpisah saat dibuka
const reportsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/laporan",
  validateSearch: parseReportsSearch,
  component: lazyRouteComponent(() => import("./routes/reports/index"), "ReportsPage"),
});
// Voucher hotspot dimuat terpisah saat dibuka
const hotspotRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/voucher-hotspot",
  component: lazyRouteComponent(() => import("./routes/hotspot/index"), "HotspotPage"),
});
const hotspotPrintRoute = createRoute({
  getParentRoute: () => printRoute,
  path: "/voucher-hotspot/cetak",
  validateSearch: parseHotspotPrintSearch,
  component: function HotspotPrintRoute() {
    const search = hotspotPrintRoute.useSearch();
    const Page = HotspotPrintLazy;
    return <Page search={search} onBack={() => (window.history.length > 1 ? window.history.back() : window.close())} />;
  },
});
const paymentHistoryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/kasir/riwayat",
  validateSearch: parsePaymentHistorySearch,
  component: lazyRouteComponent(() => import("./routes/kasir/history"), "PaymentHistoryPage"),
});
const paymentRecapRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/kasir/setoran",
  validateSearch: parseRecapSearch,
  component: lazyRouteComponent(() => import("./routes/kasir/recap"), "PaymentRecapPage"),
});
const receiptRoute = createRoute({
  getParentRoute: () => printRoute,
  path: "/kuitansi/$paymentId",
  validateSearch: parseReceiptSearch,
  component: lazyRouteComponent(() => import("./routes/kasir/receipt"), "ReceiptPage"),
});
// Halaman NOC dimuat terpisah (kelak berisi grafik)
const nocRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/noc",
  component: lazyRouteComponent(() => import("./routes/noc"), "NocPage"),
});
const alarmsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/noc/alarms",
  component: lazyRouteComponent(() => import("./routes/alarms/alarms-page"), "AlarmsPage"),
});
const provisioningRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/noc/provisioning",
  component: lazyRouteComponent(() => import("./routes/provisioning"), "ProvisioningPage"),
});
const acsDevicesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/noc/acs",
  component: lazyRouteComponent(() => import("./routes/acs"), "AcsDevicesPage"),
});
const templatesRoute = createRoute({ getParentRoute: () => appRoute, path: "/templates", component: TemplatesPage });
const staffRoute = createRoute({ getParentRoute: () => appRoute, path: "/staff", component: StaffPage });
const financeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/finance",
  validateSearch: parseFinanceSearch,
  component: lazyRouteComponent(() => import("./routes/finance/index"), "FinancePage"),
});
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings", component: SettingsPage });
const systemRoute = createRoute({ getParentRoute: () => appRoute, path: "/system", component: SystemPage });
const goLiveRoute = createRoute({ getParentRoute: () => appRoute, path: "/go-live", component: GoLivePage });
// Impor Data (impor export spreadsheet lama dari web) dimuat terpisah saat dibuka: hanya owner dan super admin yang
// punya menunya, jadi kodenya tidak ikut paket awal (R-40)
const imporDataRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/impor-data",
  component: lazyRouteComponent(() => import("./routes/impor-data/index"), "ImporDataPage"),
});
// Bantuan (panduan per peran, isi markdown dibundel) dimuat terpisah saat dibuka; ?p=<panduan>&b=<bagian>
const helpRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/bantuan",
  validateSearch: parseHelpSearch,
  component: lazyRouteComponent(() => import("./routes/help"), "HelpPage"),
});

const routersRoute = createRoute({ getParentRoute: () => appRoute, path: "/network/routers", component: RoutersPage });
const reconciliationRoute = createRoute({ getParentRoute: () => appRoute, path: "/network/reconciliation", component: ReconciliationPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  teknisiRoute.addChildren([teknisiTasksRoute, teknisiWoRoute, teknisiFormRoute, teknisiQueueRoute, teknisiAccountRoute, teknisiNotFoundRoute]),
  appRoute.addChildren([
    dashboardRoute,
    mapRoute,
    topologyRoute,
    areaRoute,
    routersRoute,
    reconciliationRoute,
    customersRoute,
    newCustomerRoute,
    customerRoute,
    leadsRoute,
    leadQuickRoute,
    leadDetailRoute,
    financeRoute,
    workOrdersRoute,
    newWorkOrderRoute,
    validationQueueRoute,
    workOrderRoute,
    myTasksRoute,
    ticketsRoute,
    ticketRoute,
    inboxRoute,
    messagesRoute,
    inventoryRoute,
    cashierRoute,
    billingRoute,
    reportsRoute,
    hotspotRoute,
    paymentHistoryRoute,
    paymentRecapRoute,
    nocRoute,
    alarmsRoute,
    provisioningRoute,
    acsDevicesRoute,
    templatesRoute,
    staffRoute,
    settingsRoute,
    systemRoute,
    goLiveRoute,
    imporDataRoute,
    helpRoute,
    appNotFoundRoute,
  ]),
  printRoute.addChildren([receiptRoute, hotspotPrintRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
    // R-27 tingkat rute: penanda memuat bila halaman (chunk) belum siap setelah 300 ms, galat berbahasa Indonesia
    // dengan "Muat ulang" (chunk lama setelah rilis: muat ulang sekali otomatis)
    defaultPendingComponent: RoutePending,
    defaultPendingMs: 300,
    defaultErrorComponent: RouteError,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
