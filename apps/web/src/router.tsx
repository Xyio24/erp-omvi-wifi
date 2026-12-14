import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter, lazyRouteComponent, Link, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "./components/layout/app-shell";
import { isUnauthorized } from "./lib/api";
import { meQuery } from "./lib/queries";
import { CustomersPage, parseCustomerListSearch } from "./routes/customers/index";
import { NewCustomerPage } from "./routes/customers/new";
import { CustomerProfilePage, parseProfileSearch } from "./routes/customers/profile";
import { DashboardPage } from "./routes/dashboard";
import { LoginPage } from "./routes/login";
import { SettingsPage } from "./routes/settings";
import { StaffPage } from "./routes/staff";
import { TemplatesPage } from "./routes/templates";
import { AreaPage } from "./routes/topology/area";
import { TopologyPage } from "./routes/topology/index";

interface RouterContext {
  queryClient: QueryClient;
}

function NotFound() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <p className="text-lg font-semibold text-slate-800">Halaman tidak ditemukan</p>
      <Link to="/" className="text-sm text-brand-700 hover:underline">
        Kembali ke dashboard
      </Link>
    </div>
  );
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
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

/** Layout ber-login: semua halaman di bawahnya wajib sesi aktif. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AppShell,
  beforeLoad: async ({ context, location }) => {
    try {
      await context.queryClient.ensureQueryData(meQuery);
    } catch (e) {
      if (isUnauthorized(e)) throw redirect({ to: "/login", search: { redirect: location.href } });
      throw e;
    }
  },
});

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: "/", component: DashboardPage });
// Peta (MapLibre ~1 MB) dimuat terpisah hanya saat dibuka. ?customer=<id> = fokus ke rumah pelanggan.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mapRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/map",
  validateSearch: (s: Record<string, unknown>): { customer?: string } =>
    typeof s.customer === "string" && UUID_RE.test(s.customer) ? { customer: s.customer } : {},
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
const templatesRoute = createRoute({ getParentRoute: () => appRoute, path: "/templates", component: TemplatesPage });
const staffRoute = createRoute({ getParentRoute: () => appRoute, path: "/staff", component: StaffPage });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings", component: SettingsPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([
    dashboardRoute,
    mapRoute,
    topologyRoute,
    areaRoute,
    customersRoute,
    newCustomerRoute,
    customerRoute,
    templatesRoute,
    staffRoute,
    settingsRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    defaultPreloadStaleTime: 0,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
