/**
 * Rekonsiliasi MikroTik: bandingkan /ppp/secret & /ppp/active di router dengan layanan ERP.
 * Membaca router hanya saat tombol "Baca router" ditekan (perintah baca boleh walau dry-run,
 * hanya ke router yang terdaftar). Perbaikan per baris lewat antrean aksi jaringan.
 */
import { RECONCILE_ISSUE_KINDS, RECONCILE_ISSUE_LABELS, SUBSCRIPTION_STATUS_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, RefreshCw, Wrench } from "lucide-react";
import { useState } from "react";
import { Page } from "../../components/layout/app-shell";
import { Badge, Button, buttonClass, Card, EmptyState, ErrorBlock, Field, LoadingBlock, PageHeader, Select } from "../../components/ui";
import { reconciliationQuery, routersQuery } from "../../lib/queries";
import type { NetworkJobAction, ReconcileIssue, ReconcileIssueKind } from "../../lib/types";
import { cn, formatDateTime, formatNumber } from "../../lib/utils";
import { NETWORK_ACTION_TEXT, NetworkActionDialog } from "./action-dialog";
import { useNetworkPermissions } from "./routers";

const KIND_TONES: Record<ReconcileIssueKind, "amber" | "red" | "blue" | "purple" | "slate"> = {
  secret_without_customer: "slate",
  customer_without_secret: "amber",
  profile_mismatch: "blue",
  disabled_secret: "purple",
  terminated_online: "red",
  unmanaged_secret: "purple",
  duplicate_secret: "red",
  tag_mismatch: "amber",
};

function IssueRow({ issue, onFix }: { issue: ReconcileIssue; onFix: (action: NetworkJobAction, issue: ReconcileIssue) => void }) {
  const sub = issue.subscription;
  return (
    <tr className="align-top">
      <td className="px-4 py-3">
        <Badge tone={KIND_TONES[issue.kind]}>{RECONCILE_ISSUE_LABELS[issue.kind]}</Badge>
      </td>
      <td className="px-4 py-3 font-mono text-xs">{issue.username}</td>
      <td className="px-4 py-3">
        {sub ? (
          <>
            <Link to="/customers/$customerId" params={{ customerId: sub.customerId }} search={{ tab: "layanan" }} className="font-medium text-brand-700 hover:underline">
              {sub.customerCode}
            </Link>
            <span className="block text-xs text-slate-600">{sub.customerName}</span>
            <span className="text-xs text-slate-500">{SUBSCRIPTION_STATUS_LABELS[sub.status]}</span>
          </>
        ) : (
          <span className="text-slate-400">–</span>
        )}
      </td>
      <td className="px-4 py-3 text-xs text-slate-600">
        {issue.secret && (
          <span className="block">
            Profil <span className="font-mono">{issue.secret.profile}</span>
            {issue.secret.disabled && <Badge className="ml-1">disabled</Badge>}
            <Badge className="ml-1">{issue.secret.managedCode ? "dikelola ERP" : "belum dikelola"}</Badge>
          </span>
        )}
        {issue.expectedProfile && issue.expectedProfile !== issue.secret?.profile && (
          <span className="block">
            Seharusnya <span className="font-mono">{issue.expectedProfile}</span>
          </span>
        )}
        {issue.session && (
          <span className="block">
            Online{issue.session.address ? ` · ${issue.session.address}` : ""}
            {issue.session.uptime ? ` · ${issue.session.uptime}` : ""}
          </span>
        )}
        <span className="mt-0.5 block text-slate-500">{issue.detail}</span>
      </td>
      <td className="px-4 py-3 text-right">
        {issue.fix && sub ? (
          <Button size="sm" variant="outline" onClick={() => onFix(issue.fix!, issue)}>
            <Wrench className="size-3.5" /> {NETWORK_ACTION_TEXT[issue.fix].label}
          </Button>
        ) : issue.kind === "terminated_online" && sub ? (
          <Button size="sm" variant="outline" onClick={() => onFix("kick_session", issue)}>
            <Wrench className="size-3.5" /> {NETWORK_ACTION_TEXT.kick_session.label}
          </Button>
        ) : (
          <span className="text-xs text-slate-400">{sub ? "–" : "Periksa manual di router"}</span>
        )}
      </td>
    </tr>
  );
}

export function ReconciliationPage() {
  const perms = useNetworkPermissions();
  const routers = useQuery({ ...routersQuery, enabled: perms.canNetwork });
  const [routerId, setRouterId] = useState<string>("");
  // Hanya membaca router setelah diminta
  const [requested, setRequested] = useState(false);
  const recon = useQuery({ ...reconciliationQuery(routerId || undefined), enabled: perms.canNetwork && requested });
  const [kind, setKind] = useState<ReconcileIssueKind | "">("");
  const [fix, setFix] = useState<{ action: NetworkJobAction; issue: ReconcileIssue } | null>(null);

  if (!perms.canNetwork) {
    return (
      <Page>
        <EmptyState title="Tidak punya akses">Rekonsiliasi MikroTik hanya untuk admin, NOC, super admin & owner.</EmptyState>
      </Page>
    );
  }

  const data = recon.data;
  const issues = data ? data.issues.filter((i) => !kind || i.kind === kind) : [];

  return (
    <Page>
      <PageHeader
        title="Rekonsiliasi MikroTik"
        description="Bandingkan secret & sesi PPPoE di router dengan layanan pelanggan di ERP."
        actions={
          <Link to="/network/routers" className={buttonClass("outline")}>
            Router MikroTik
          </Link>
        }
      />

      <Card className="mb-4 flex flex-wrap items-end gap-3 px-5 py-4">
        <Field label="Router" className="w-full sm:w-72">
          {(id) => (
            <Select id={id} value={routerId} onChange={(e) => setRouterId(e.target.value)}>
              <option value="">Router PPPoE bawaan</option>
              {(routers.data ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.host}){r.active ? "" : " · nonaktif"}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button
          loading={recon.isFetching}
          onClick={() => {
            if (requested) void recon.refetch();
            else setRequested(true);
          }}
        >
          <RefreshCw className="size-4" /> Baca router
        </Button>
        <p className="text-xs text-slate-500">Hanya membaca /ppp/secret & /ppp/active (tidak mengubah router).</p>
      </Card>

      {!requested ? (
        <EmptyState title="Belum dibaca">Pilih router lalu tekan "Baca router".</EmptyState>
      ) : recon.isPending ? (
        <LoadingBlock label="Membaca router…" />
      ) : recon.isError ? (
        <ErrorBlock error={recon.error} onRetry={() => void recon.refetch()} />
      ) : (
        <>
          <div className="mb-4 space-y-2">
            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
              <span className="font-medium text-slate-800">{data!.router.name}</span>
              <span className="font-mono text-xs">({data!.router.host})</span>· dibaca {formatDateTime(data!.fetchedAt)} ·
              {data!.mode === "dry_run" ? <Badge tone="amber">Dry-run: perbaikan hanya dicatat</Badge> : <Badge tone="red">Live: perbaikan mengubah router</Badge>}
            </p>
            {data!.multipleRouters && (
              <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                <AlertTriangle className="mt-px size-4 shrink-0" />
                Ada lebih dari satu router PPPoE: pelanggan yang secret-nya di router lain ikut tampil sebagai "tanpa secret".
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              <Stat label="Secret PPPoE" value={formatNumber(data!.summary.routerSecrets)} />
              <Stat label="Sesi online" value={formatNumber(data!.summary.onlineSessions)} />
              <Stat label="Layanan hidup (ERP)" value={formatNumber(data!.summary.liveSubscriptions)} />
              <Stat label="Cocok" value={formatNumber(data!.summary.matched)} />
              <Stat label="Temuan" value={formatNumber(data!.issues.length)} highlight={data!.issues.length > 0} />
            </div>
          </div>

          <div className="mb-3 flex flex-wrap gap-1.5">
            <FilterChip active={kind === ""} onClick={() => setKind("")}>
              Semua ({data!.issues.length})
            </FilterChip>
            {RECONCILE_ISSUE_KINDS.map((k) => (
              <FilterChip key={k} active={kind === k} onClick={() => setKind(k)}>
                {RECONCILE_ISSUE_LABELS[k]} ({data!.summary.byKind[k]})
              </FilterChip>
            ))}
          </div>

          {issues.length === 0 ? (
            <EmptyState title="Tidak ada temuan">{kind ? "Tidak ada temuan untuk jenis ini." : "Router & ERP sudah sesuai."}</EmptyState>
          ) : (
            <Card className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Temuan</th>
                    <th className="px-4 py-2 font-medium">Username</th>
                    <th className="px-4 py-2 font-medium">Pelanggan</th>
                    <th className="px-4 py-2 font-medium">Keterangan</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {issues.map((i) => (
                    <IssueRow key={`${i.kind}:${i.username}`} issue={i} onFix={(action, issue) => setFix({ action, issue })} />
                  ))}
                </tbody>
              </table>
            </Card>
          )}
          <p className="mt-2 text-xs text-slate-500">Setelah perbaikan dijalankan worker, tekan "Baca router" lagi untuk memeriksa hasilnya.</p>
        </>
      )}

      {fix?.issue.subscription && (
        <NetworkActionDialog
          subscriptionId={fix.issue.subscription.id}
          action={fix.action}
          subject={`${fix.issue.subscription.customerCode} · ${fix.issue.subscription.customerName} · PPPoE ${fix.issue.username}`}
          onClose={() => setFix(null)}
        />
      )}
    </Page>
  );
}

function Stat({ label, value, highlight }: { label: string; value: string; highlight?: boolean }) {
  return (
    <div className={cn("rounded-md border px-3 py-2", highlight ? "border-amber-200 bg-amber-50" : "border-slate-200 bg-white")}>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-lg font-semibold text-slate-900">{value}</p>
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset",
        active ? "bg-brand-700 text-white ring-brand-700" : "bg-white text-slate-700 ring-slate-200 hover:bg-slate-50",
      )}
    >
      {children}
    </button>
  );
}
