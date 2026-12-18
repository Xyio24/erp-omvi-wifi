/**
 * Rekonsiliasi MikroTik: bandingkan /ppp/secret & /ppp/active di router dengan layanan ERP.
 * Membaca router hanya saat tombol "Baca router" ditekan (perintah baca boleh walau dry-run,
 * hanya ke router yang terdaftar). Perbaikan per baris lewat antrean aksi jaringan.
 *
 * Strip mode di atas memakai daftar router + saklar global; setelah dibaca, mode router yang dibaca
 * (dari server) menggantikan perkiraan itu.
 */
import { RECONCILE_ISSUE_KINDS, RECONCILE_ISSUE_LABELS, SUBSCRIPTION_STATUS_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { RefreshCw, Wrench } from "lucide-react";
import { useState } from "react";
import { DeviceNotice, TAP_LINK } from "../../components/olt/device-notice";
import { deviceLabel, modeEntry } from "../../components/olt/modes";
import { Page } from "../../components/layout/app-shell";
import {
  Button,
  buttonClass,
  Card,
  type Column,
  DataTable,
  EmptyState,
  ErrorBlock,
  Field,
  FilterBar,
  ForbiddenState,
  LoadingState,
  ModeChip,
  ModeStrip,
  PageHeader,
  Select,
  Stat,
  StatRow,
  StatusTag,
} from "../../components/ui";
import { networkStatusQuery, reconciliationQuery, routersQuery } from "../../lib/queries";
import type { StatusMeta } from "../../lib/status";
import type { NetworkJobAction, ReconcileIssue, ReconcileIssueKind } from "../../lib/types";
import { formatDateTime, formatNumber } from "../../lib/utils";
import { NetworkActionDialog } from "./action-dialog";
import { NETWORK_ACTION_TEXT, routerModeEntries } from "./modes";
import { useNetworkPermissions } from "./routers";

/** Keluarga status per jenis temuan: bahaya = pelanggan bisa dapat layanan yang salah; peringatan = perlu dirapikan. */
const KIND_FAMILY: Record<ReconcileIssueKind, StatusMeta["family"]> = {
  secret_without_customer: "neutral",
  customer_without_secret: "warning",
  profile_mismatch: "warning",
  disabled_secret: "warning",
  terminated_online: "danger",
  unmanaged_secret: "neutral",
  duplicate_secret: "danger",
  tag_mismatch: "warning",
};

function kindMeta(kind: ReconcileIssueKind): StatusMeta {
  return { label: RECONCILE_ISSUE_LABELS[kind], family: KIND_FAMILY[kind] };
}

/** Aksi perbaikan baris: perbaikan dari server, atau putus sesi untuk layanan berhenti yang masih online. */
function rowFix(issue: ReconcileIssue): NetworkJobAction | null {
  if (!issue.subscription) return null;
  if (issue.fix) return issue.fix;
  return issue.kind === "terminated_online" ? "kick_session" : null;
}

function IssueDetail({ issue }: { issue: ReconcileIssue }) {
  return (
    <div className="space-y-0.5 text-xs text-ink">
      {issue.secret && (
        <p className="flex flex-wrap items-center gap-1">
          Profil <span className="font-mono">{issue.secret.profile}</span>
          {issue.secret.disabled && <StatusTag meta={{ label: "disabled", family: "neutral" }} />}
          <StatusTag meta={{ label: issue.secret.managedCode ? "dikelola ERP" : "belum dikelola", family: "neutral" }} />
        </p>
      )}
      {issue.expectedProfile && issue.expectedProfile !== issue.secret?.profile && (
        <p>
          Seharusnya <span className="font-mono">{issue.expectedProfile}</span>
        </p>
      )}
      {issue.session && (
        <p>
          Online{issue.session.address ? ` · ${issue.session.address}` : ""}
          {issue.session.uptime ? ` · ${issue.session.uptime}` : ""}
        </p>
      )}
      <p className="text-ink-muted">{issue.detail}</p>
    </div>
  );
}

export function ReconciliationPage() {
  const perms = useNetworkPermissions();
  const routers = useQuery({ ...routersQuery, enabled: perms.canNetwork });
  const status = useQuery({ ...networkStatusQuery, enabled: perms.canNetwork });
  const [routerId, setRouterId] = useState<string>("");
  // Hanya membaca router setelah diminta
  const [requested, setRequested] = useState(false);
  const recon = useQuery({ ...reconciliationQuery(routerId || undefined), enabled: perms.canNetwork && requested });
  const [kind, setKind] = useState<ReconcileIssueKind | "">("");
  const [fix, setFix] = useState<{ action: NetworkJobAction; issue: ReconcileIssue } | null>(null);

  const header = (
    <PageHeader
      title="Rekonsiliasi MikroTik"
      description="Bandingkan secret dan sesi PPPoE di router dengan layanan pelanggan di ERP."
      actions={
        perms.canNetwork ? (
          <Link to="/network/routers" className={buttonClass("outline")}>
            Router MikroTik
          </Link>
        ) : undefined
      }
    />
  );

  if (perms.me.isPending)
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  if (perms.me.isError)
    return (
      <Page>
        {header}
        <ErrorBlock error={perms.me.error} onRetry={() => void perms.me.refetch()} />
      </Page>
    );
  if (!perms.canNetwork) {
    return (
      <Page>
        {header}
        <ForbiddenState message="Rekonsiliasi MikroTik hanya untuk admin, NOC, super admin, dan owner." />
      </Page>
    );
  }

  const data = recon.data;
  const issues = data ? data.issues.filter((i) => !kind || i.kind === kind) : [];
  // Setelah dibaca: mode router yang dibaca menurut server. Sebelumnya: perkiraan dari daftar router.
  const modeDevices = data
    ? [modeEntry("Router", data.router.name, data.mode, data.mode === "dry_run" ? "Perbaikan hanya dicatat" : "Perbaikan mengubah router")]
    : routers.isError || status.isError
      ? undefined
      : routerModeEntries(routers.data, status.data);
  const modeLoading = !data && (routers.isPending || status.isPending);

  const columns: Column<ReconcileIssue>[] = [
    { key: "kind", header: "Temuan", mobile: "title", cell: (i) => <StatusTag meta={kindMeta(i.kind)} /> },
    { key: "username", header: "Username PPPoE", cell: (i) => <span className="font-mono text-xs">{i.username}</span> },
    {
      key: "customer",
      header: "Pelanggan",
      cell: (i) =>
        i.subscription ? (
          <div className="min-w-0">
            <Link
              to="/customers/$customerId"
              params={{ customerId: i.subscription.customerId }}
              search={{ tab: "layanan" }}
              className={TAP_LINK}
            >
              {i.subscription.customerCode}
            </Link>
            <span className="block text-xs text-ink">{i.subscription.customerName}</span>
            <span className="block text-xs text-ink-muted">{SUBSCRIPTION_STATUS_LABELS[i.subscription.status]}</span>
          </div>
        ) : (
          "–"
        ),
    },
    { key: "detail", header: "Keterangan", cell: (i) => <IssueDetail issue={i} /> },
    {
      key: "fix",
      header: <span className="sr-only">Perbaikan</span>,
      className: "text-right",
      cell: (i) => {
        const action = rowFix(i);
        if (action && i.subscription) {
          return (
            <Button size="sm" variant="outline" onClick={() => setFix({ action, issue: i })} aria-label={`${NETWORK_ACTION_TEXT[action].label} ${i.username}`}>
              <Wrench className="size-3.5" aria-hidden /> {NETWORK_ACTION_TEXT[action].label}
            </Button>
          );
        }
        return <span className="text-xs text-ink-muted">{i.subscription ? "Tidak ada perbaikan otomatis" : "Periksa manual di router"}</span>;
      },
    },
  ];

  return (
    <Page>
      {header}
      <div className="-mt-4 mb-5">{modeLoading ? <LoadingState label="Memuat mode router…" className="py-2" /> : <ModeStrip devices={modeDevices} />}</div>

      <Card className="mb-4 flex flex-wrap items-end gap-3 px-5 py-4">
        <Field label="Router" className="w-full sm:w-72">
          {(id) => (
            <Select id={id} value={routerId} onChange={(e) => setRouterId(e.target.value)} disabled={routers.isPending}>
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
          <RefreshCw className="size-4" aria-hidden /> Baca router
        </Button>
        <p className="text-xs text-ink-muted">Hanya membaca /ppp/secret dan /ppp/active (tidak mengubah router).</p>
        {routers.isError && (
          <p role="alert" className="w-full text-xs text-danger">
            Daftar router gagal dimuat; router bawaan tetap bisa dibaca.{" "}
            <button type="button" className={TAP_LINK} onClick={() => void routers.refetch()}>
              Coba lagi
            </button>
          </p>
        )}
      </Card>

      {!requested ? (
        <EmptyState title="Router belum dibaca">Pilih router lalu tekan "Baca router".</EmptyState>
      ) : recon.isPending ? (
        <LoadingState label="Membaca router…" rows={3} />
      ) : recon.isError ? (
        <ErrorBlock error={recon.error} onRetry={() => void recon.refetch()} />
      ) : (
        <>
          <div className="mb-4 space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-sm text-ink">
              <span className="font-medium">{data!.router.name}</span>
              <span className="font-mono text-xs text-ink-muted">({data!.router.host})</span>
              <span className="text-ink-muted">dibaca {formatDateTime(data!.fetchedAt)}</span>
              <ModeChip mode={data!.mode} device={deviceLabel("Router", data!.router.name)} />
            </p>
            {data!.multipleRouters && (
              <DeviceNotice tone="warning">Ada lebih dari satu router PPPoE: pelanggan yang secret-nya di router lain ikut tampil sebagai "tanpa secret".</DeviceNotice>
            )}
            <StatRow>
              <Stat label="Secret PPPoE" value={formatNumber(data!.summary.routerSecrets)} />
              <Stat label="Sesi online" value={formatNumber(data!.summary.onlineSessions)} />
              <Stat label="Layanan hidup (ERP)" value={formatNumber(data!.summary.liveSubscriptions)} />
              <Stat label="Cocok" value={formatNumber(data!.summary.matched)} />
              <Stat
                label="Temuan"
                value={formatNumber(data!.issues.length)}
                hint={data!.issues.length > 0 ? <StatusTag meta={{ label: "Perlu ditinjau", family: "warning" }} /> : undefined}
              />
            </StatRow>
          </div>

          <FilterBar
            className="mb-3"
            chips={[
              { key: "all", label: `Semua (${formatNumber(data!.issues.length)})`, pressed: kind === "", onToggle: () => setKind("") },
              ...RECONCILE_ISSUE_KINDS.map((k) => ({
                key: k,
                label: `${RECONCILE_ISSUE_LABELS[k]} (${formatNumber(data!.summary.byKind[k])})`,
                pressed: kind === k,
                onToggle: () => setKind(kind === k ? "" : k),
              })),
            ]}
            activeCount={kind ? 1 : 0}
            onClear={kind ? () => setKind("") : undefined}
          />

          <DataTable
            label="Temuan rekonsiliasi"
            columns={columns}
            rows={issues}
            rowKey={(i) => `${i.kind}:${i.username}`}
            empty={
              kind ? (
                <EmptyState title="Tidak ada temuan untuk jenis ini" onClearFilter={() => setKind("")} />
              ) : (
                <EmptyState title="Tidak ada temuan">Router dan ERP sudah sesuai.</EmptyState>
              )
            }
          />
          <p className="mt-2 text-xs text-ink-muted">Setelah perbaikan dijalankan worker, tekan "Baca router" lagi untuk memeriksa hasilnya.</p>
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
