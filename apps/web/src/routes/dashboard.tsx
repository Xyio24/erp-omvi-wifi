import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Map as MapIcon, Network, RadioTower, Users } from "lucide-react";
import { Page } from "../components/layout/app-shell";
import { Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "../components/ui";
import { areasQuery, meQuery, packagesQuery } from "../lib/queries";
import { formatNumber } from "../lib/utils";
import { LowStockWidget } from "./inventory/low-stock-widget";

function Stat({ label, value, icon: Icon, hint }: { label: string; value: string; icon: typeof Users; hint?: string }) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4">
        <div className="flex size-11 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
          <Icon className="size-5" />
        </div>
        <div>
          <p className="text-sm text-slate-500">{label}</p>
          <p className="text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
          {hint && <p className="text-xs text-slate-400">{hint}</p>}
        </div>
      </CardContent>
    </Card>
  );
}

export function DashboardPage() {
  const me = useQuery(meQuery);
  const areas = useQuery(areasQuery);
  const pkgs = useQuery(packagesQuery);

  const totals = (areas.data ?? []).reduce(
    (acc, a) => ({
      rk: acc.rk + a.rkCount,
      odp: acc.odp + a.odpCount,
      customers: acc.customers + a.customerCount,
      capacity: acc.capacity + a.capacity,
    }),
    { rk: 0, odp: 0, customers: 0, capacity: 0 },
  );

  return (
    <Page>
      <PageHeader title={`Halo, ${me.data?.name ?? ""}`} description="Ringkasan jaringan & layanan OMVI NET." />

      {areas.isPending ? (
        <LoadingBlock />
      ) : areas.isError ? (
        <ErrorBlock error={areas.error} onRetry={() => void areas.refetch()} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Area / PON aktif" value={formatNumber(areas.data.length)} icon={RadioTower} />
            <Stat label="RK" value={formatNumber(totals.rk)} icon={Network} hint="maks. 2 per area (splitter 1:2)" />
            <Stat label="ODP" value={formatNumber(totals.odp)} icon={MapIcon} />
            <Stat
              label="Port pelanggan terpakai"
              value={`${formatNumber(totals.customers)} / ${formatNumber(totals.capacity)}`}
              icon={Users}
              hint="kapasitas 128 per PON"
            />
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle>Utilisasi PON per area</CardTitle>
                <Link to="/topology" className="text-sm font-medium text-brand-700 hover:underline">
                  Kelola topologi
                </Link>
              </CardHeader>
              <CardContent>
                {areas.data.length === 0 ? (
                  <EmptyState title="Belum ada area">
                    Mulai dari menu <b>Topologi FTTH</b>: tambah OLT &amp; PON port, lalu area, RK, dan ODP.
                  </EmptyState>
                ) : (
                  <ul className="space-y-4">
                    {areas.data.map((a) => {
                      const pct = a.capacity ? Math.round((a.customerCount / a.capacity) * 100) : 0;
                      return (
                        <li key={a.id}>
                          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                            <Link to="/topology/areas/$areaId" params={{ areaId: a.id }} className="font-medium text-slate-800 hover:underline">
                              {a.name} <span className="font-mono text-xs text-slate-500">{a.portCode ?? "belum ada PON"}</span>
                            </Link>
                            <span className="tabular-nums text-slate-600">
                              {a.customerCount}/{a.capacity} · {a.rkCount} RK · {a.odpCount} ODP
                            </span>
                          </div>
                          <div
                            className="h-2 overflow-hidden rounded-full bg-slate-100"
                            role="meter"
                            aria-valuenow={pct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`Utilisasi ${a.name}`}
                          >
                            <div
                              className={pct >= 90 ? "h-full bg-red-500" : pct >= 70 ? "h-full bg-amber-500" : "h-full bg-brand-600"}
                              style={{ width: `${Math.max(pct, a.customerCount ? 2 : 0)}%` }}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Paket layanan</CardTitle>
              </CardHeader>
              <CardContent>
                {pkgs.data ? (
                  <ul className="divide-y divide-slate-100 text-sm">
                    {pkgs.data.map((p) => (
                      <li key={p.id} className="flex items-center justify-between py-2">
                        <span className="font-medium text-slate-800">{p.name}</span>
                        <span className="tabular-nums text-slate-600">Rp {formatNumber(p.price)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <LoadingBlock label="Memuat paket…" />
                )}
                <p className="mt-3 text-xs text-slate-400">Statistik billing, isolir & pendapatan menyusul di Fase 3.</p>
              </CardContent>
            </Card>
          </div>
          <div className="mt-6 grid gap-6 lg:grid-cols-3">
            <LowStockWidget />
          </div>
        </>
      )}
    </Page>
  );
}
