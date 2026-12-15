import { groupChecks, READINESS_STATUS_LABELS, type ReadinessCheck, type ReadinessStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, Circle, ExternalLink, RefreshCw, Rocket } from "lucide-react";
import { Page } from "../components/layout/app-shell";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, ErrorBlock, LoadingBlock, PageHeader } from "../components/ui";
import { goLiveQuery } from "../lib/queries";
import { cn, formatDateTime } from "../lib/utils";

const STATUS_TONE: Record<ReadinessStatus, "green" | "amber" | "slate"> = { ok: "green", warning: "amber", pending: "slate" };

function StatusIcon({ status }: { status: ReadinessStatus }) {
  if (status === "ok") return <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-green-600" aria-hidden />;
  if (status === "warning") return <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" aria-hidden />;
  return <Circle className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />;
}

function CheckRow({ check }: { check: ReadinessCheck }) {
  return (
    <li className="flex gap-3 border-b border-slate-100 py-3 last:border-0">
      <StatusIcon status={check.status} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium text-slate-800">{check.label}</p>
          <Badge tone={STATUS_TONE[check.status]}>{READINESS_STATUS_LABELS[check.status]}</Badge>
          {check.optional && <Badge tone="blue">Opsional</Badge>}
          {!check.optional && !check.required && <Badge>Disarankan</Badge>}
        </div>
        <p className="mt-0.5 text-sm text-slate-600">{check.detail}</p>
        {check.at && <p className="mt-0.5 text-xs text-slate-500">Terakhir: {formatDateTime(check.at)}</p>}
        {check.link && check.status !== "ok" && (
          <Link to={check.link.to as never} className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
            {check.link.label} <ExternalLink className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
      {check.link && check.status === "ok" && (
        <Link to={check.link.to as never} className="hidden shrink-0 self-start text-xs text-slate-500 hover:text-brand-700 hover:underline sm:block">
          Buka
        </Link>
      )}
    </li>
  );
}

export function GoLivePage() {
  const { data, error, isLoading, isFetching, refetch } = useQuery(goLiveQuery);
  const summary = data?.summary;
  const groups = data ? groupChecks(data.checks) : [];

  return (
    <Page>
      <PageHeader
        title="Kesiapan Go-Live"
        description="Pemeriksaan konfigurasi sebelum ERP dipakai penuh. Halaman ini hanya membaca: tidak menghubungi router, OLT, WhatsApp, atau layanan luar. Langkah cutover lengkap ada di docs/cutover.md."
        actions={
          <Button variant="outline" loading={isFetching} onClick={() => void refetch()}>
            <RefreshCw className="size-4" aria-hidden /> Periksa ulang
          </Button>
        }
      />
      {isLoading && <LoadingBlock />}
      {error && <ErrorBlock error={error} onRetry={() => void refetch()} />}
      {data && summary && (
        <div className="space-y-5">
          <Card className={cn(summary.ready ? "border-green-200" : "border-amber-200")}>
            <CardContent className="flex flex-wrap items-center gap-4">
              <Rocket className={cn("size-8", summary.ready ? "text-green-600" : "text-amber-600")} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-lg font-semibold text-slate-900">
                  {summary.ready ? "Semua pemeriksaan wajib sudah siap" : `${summary.blockers} pemeriksaan wajib belum siap`}
                </p>
                <p className="text-sm text-slate-600">
                  {summary.ok} dari {summary.required} pemeriksaan wajib siap, {summary.warning} peringatan. Fitur opsional tidak ikut dihitung. Diperiksa{" "}
                  {formatDateTime(data.checkedAt)}.
                </p>
              </div>
              <div className="flex gap-2">
                <Badge tone="green">{summary.ok} siap</Badge>
                <Badge tone="amber">{summary.warning} peringatan</Badge>
                <Badge>{summary.pending} belum</Badge>
              </div>
            </CardContent>
          </Card>

          {groups.map((g) => (
            <Card key={g.group}>
              <CardHeader className="flex items-center justify-between gap-3">
                <CardTitle>{g.label}</CardTitle>
                <span className="text-xs text-slate-500">
                  {g.checks.filter((c) => c.status === "ok").length}/{g.checks.length} siap
                </span>
              </CardHeader>
              <CardContent className="py-1">
                <ul>
                  {g.checks.map((c) => (
                    <CheckRow key={c.key} check={c} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
