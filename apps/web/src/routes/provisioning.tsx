/**
 * Menu NOC › Provisioning ONU: antrean PSB yang menunggu registrasi ONU, rotasi password PPPoE pelanggan hasil
 * migrasi (per baris, tanpa rotasi massal otomatis), riwayat aksi OLT, dan status/saklar live tiap OLT.
 * Semua aksi tulis simulasi sampai owner mengaktifkan live (Pengaturan › OLT ZTE + saklar live per OLT).
 *
 * Halaman kerja NOC (rencana bagian 6, "List"): judul ringkas, strip mode perangkat di bawahnya (mode efektif
 * tiap OLT dari GET /olt/olts, kueri yang sama dengan tab "OLT & mode"), lalu tab. Hanya admin, NOC, super admin
 * dan owner yang boleh membuka (sama dengan API); peran lain melihat ForbiddenState tanpa satu permintaan pun.
 */
import { OLT_ACTION_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound, PlugZap, Power, RefreshCw } from "lucide-react";
import { useState } from "react";
import { deviceLabel, oltModeEntry } from "../components/olt/modes";
import { OnuRemotePanel, RotationBadge } from "../components/olt/onu-remote-panel";
import { ProvisionFlow } from "../components/olt/provision-flow";
import { ModeBadge, RunDialog, RunStatusBadge } from "../components/olt/run-view";
import { HelpLink } from "../components/help-link";
import { Page } from "../components/layout/app-shell";
import {
  Button,
  Card,
  CardContent,
  DataTable,
  DeviceNotice,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  FactList,
  FilterBar,
  ForbiddenState,
  LoadingState,
  ModeChip,
  ModeStrip,
  PageHeader,
  SegmentedControl,
  StatusTag,
  TabPanel,
  Tabs,
  TAP_LINK,
  type Column,
  type TabItem,
} from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { api } from "../lib/api";
import { OLT_KEYS, oltOpsQuery, oltRunsQuery, provisionQueueQuery, rotationsQuery, type OltOps, type OltRun, type ProvisionQueueItem, type RotationRow } from "../lib/olt";
import { usePppoeMode } from "../lib/pppoe";
import { meQuery, useApiMutation } from "../lib/queries";
import { WO_STATUS } from "../lib/status";
import { useDebounced } from "../lib/use-debounced";
import { formatDate, formatDateTime } from "../lib/utils";

type TabKey = "antrean" | "rotasi" | "riwayat" | "olt";
const ID_BASE = "provisioning";

const TABS: TabItem<TabKey>[] = [
  { key: "antrean", label: "Antrean PSB" },
  { key: "rotasi", label: "Rotasi password PPPoE" },
  { key: "riwayat", label: "Riwayat aksi OLT" },
  { key: "olt", label: "OLT & mode" },
];

function useRoles() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  return {
    me,
    // Sama dengan canOperate di API (admin, noc; owner dan super admin selalu)
    canOperate: roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc"),
    canReveal: roles.some((r) => r === "owner" || r === "super_admin" || r === "noc"),
    isSuper: roles.some((r) => r === "owner" || r === "super_admin"),
  };
}

// ---------------------------------------------------------------------------
// Antrean PSB
// ---------------------------------------------------------------------------
function QueueTab({ canReveal }: { canReveal: boolean }) {
  const q = useQuery(provisionQueueQuery);
  const [item, setItem] = useState<ProvisionQueueItem | null>(null);
  const columns: Column<ProvisionQueueItem>[] = [
    {
      key: "wo",
      header: "Work order",
      mobile: "title",
      cell: (r) => (
        <div className="min-w-0">
          <Link to="/work-orders/$woId" params={{ woId: r.workOrderId }} className={`${TAP_LINK} font-mono`}>
            {r.workOrderCode}
          </Link>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            <StatusTag map={WO_STATUS} value={r.workOrderStatus} />
            {r.scheduledDate ? formatDate(r.scheduledDate) : "tanpa jadwal"}
          </p>
        </div>
      ),
    },
    {
      key: "customer",
      header: "Pelanggan",
      mobile: "title",
      // Selalu di baris sendiri di bawah kode WO: tanpa ini nama pendek ikut sebaris dan nama panjang turun, kartu tidak seragam
      mobileClassName: "basis-full",
      cell: (r) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{r.customerName}</p>
          <p className="font-mono text-xs text-ink-muted">{r.customerCode}</p>
        </div>
      ),
    },
    {
      key: "pon",
      header: "PON / OLT",
      cell: (r) =>
        r.ponCode ? (
          <span>
            <span className="font-mono">{r.ponCode}</span> <span className="text-ink-muted">· {r.oltName}</span>
          </span>
        ) : (
          <StatusTag meta={{ label: "Belum ada PON", family: "warning" }} />
        ),
    },
    { key: "sn", header: "SN (tahap 1)", cell: (r) => <span className="font-mono text-xs">{r.ontSn ?? "–"}</span> },
    {
      key: "last",
      header: "Aksi terakhir",
      cell: (r) =>
        r.lastRunStatus ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <RunStatusBadge status={r.lastRunStatus} />
            <span className="text-xs text-ink-muted">{r.lastRunAction ? OLT_ACTION_LABELS[r.lastRunAction] : ""}</span>
          </span>
        ) : (
          <span className="text-ink-muted">Belum ada</span>
        ),
    },
    {
      key: "action",
      header: <span className="sr-only">Aksi</span>,
      className: "text-right",
      cell: (r) => {
        const blocked = !r.oltId ? "PON belum terhubung ke OLT" : !r.hasPppoePassword ? "Belum ada password PPPoE buatan sistem" : null;
        return (
          <div className="flex flex-col items-end gap-1">
            <Button size="sm" disabled={Boolean(blocked)} onClick={() => setItem(r)} aria-label={`Proses provisioning ${r.customerName}`}>
              <PlugZap className="size-4" aria-hidden /> Proses
            </Button>
            {blocked && <span className="text-xs text-ink-muted">{blocked}</span>}
          </div>
        );
      },
    },
  ];
  return (
    <>
      <DataTable
        label="Antrean PSB menunggu ONU"
        columns={columns}
        rows={q.data}
        rowKey={(r) => r.workOrderId}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        empty={
          <EmptyState title="Tidak ada PSB yang menunggu registrasi ONU">
            Work order PSB yang sudah ditugaskan dan belum punya nomor ONU akan muncul di sini.
          </EmptyState>
        }
      />
      <Dialog
        open={item !== null}
        onClose={() => setItem(null)}
        size="lg"
        title={`Provisioning ONU · ${item?.customerName ?? ""}`}
        description={item ? `${item.workOrderCode} · ${item.customerCode}` : undefined}
      >
        {item && <ProvisionFlow subscriptionId={item.subscriptionId} workOrderId={item.workOrderId} initialSn={item.ontSn} canReveal={canReveal} onDone={() => setItem(null)} />}
      </Dialog>
    </>
  );
}

// ---------------------------------------------------------------------------
// Rotasi password PPPoE
// ---------------------------------------------------------------------------
const NEEDS_HANDLING = new Set(["onu_done", "failed", "onu_unsure"]);

function RotationTab({ canReveal }: { canReveal: boolean }) {
  const [scope, setScope] = useState<"pending" | "all">("pending");
  const [search, setSearch] = useState("");
  const term = useDebounced(search.trim(), 300);
  const q = useQuery(rotationsQuery(scope, term));
  const [target, setTarget] = useState<RotationRow | null>(null);
  const filtered = scope !== "pending" || term !== "";
  const columns: Column<RotationRow>[] = [
    {
      key: "customer",
      header: "Pelanggan",
      mobile: "title",
      cell: (r) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{r.customerName}</p>
          <p className="font-mono text-xs text-ink-muted">{r.customerCode}</p>
        </div>
      ),
    },
    { key: "pppoe", header: "PPPoE", cell: (r) => <span className="font-mono text-xs [overflow-wrap:anywhere]">{r.pppoeUsername}</span> },
    {
      key: "onu",
      header: "ONU",
      cell: (r) =>
        r.ponCode ? (
          <span className="text-xs">
            <span className="font-mono">
              {r.ponCode}:{r.onuIndex ?? "?"}
            </span>{" "}
            · {r.oltName}
          </span>
        ) : (
          <StatusTag meta={{ label: "Belum ada PON", family: "warning" }} />
        ),
    },
    {
      key: "password",
      header: "Password",
      cell: (r) =>
        r.rotatedAt ? (
          <StatusTag meta={{ label: `Dirotasi ${formatDate(r.rotatedAt)}`, family: "success" }} />
        ) : (
          <StatusTag meta={{ label: "Password lama", family: "warning" }} />
        ),
    },
    {
      key: "rotation",
      header: "Rotasi",
      cell: (r) => (
        <div className="min-w-0">
          {r.rotationStatus ? <RotationBadge rotation={{ status: r.rotationStatus }} /> : <span className="text-ink-muted">Belum ada</span>}
          {r.rotationError && <p className="mt-0.5 max-w-xs text-xs text-danger [overflow-wrap:anywhere]">{r.rotationError}</p>}
        </div>
      ),
    },
    {
      key: "action",
      header: <span className="sr-only">Aksi</span>,
      className: "text-right",
      cell: (r) => {
        const handle = NEEDS_HANDLING.has(r.rotationStatus ?? "");
        return (
          <div className="flex flex-col items-end gap-1">
            <Button size="sm" variant={handle ? "primary" : "outline"} disabled={!r.onuIndex} onClick={() => setTarget(r)} aria-label={`${handle ? "Tangani rotasi" : "Rotasi password"} ${r.customerName}`}>
              {handle ? <RefreshCw className="size-3.5" aria-hidden /> : <KeyRound className="size-3.5" aria-hidden />} {handle ? "Tangani" : "Rotasi"}
            </Button>
            {!r.onuIndex && <span className="text-xs text-ink-muted">Nomor ONU belum ada</span>}
          </div>
        );
      },
    },
  ];
  return (
    <div className="space-y-3">
      <FilterBar
        search={{ label: "Cari layanan untuk rotasi", value: search, onChange: setSearch, placeholder: "ID, nama, atau PPPoE" }}
        filters={
          <SegmentedControl
            label="Cakupan layanan"
            size="sm"
            value={scope}
            onChange={setScope}
            options={[
              { value: "pending", label: "Belum dirotasi" },
              { value: "all", label: "Semua layanan" },
            ]}
          />
        }
        activeCount={scope === "all" ? 1 : 0}
        resultCount={q.data ? `${q.data.length} layanan` : undefined}
        onClear={() => {
          setScope("pending");
          setSearch("");
        }}
      />
      <p className="text-sm text-ink-muted">Pelanggan hasil migrasi masih memakai password lama bersama. Rotasi dilakukan per pelanggan, tidak ada rotasi massal otomatis.</p>
      <DataTable
        label="Layanan untuk rotasi password PPPoE"
        columns={columns}
        rows={q.data}
        rowKey={(r) => r.subscriptionId}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        empty={
          filtered ? (
            <EmptyState
              title="Tidak ada hasil untuk filter ini"
              onClearFilter={() => {
                setScope("pending");
                setSearch("");
              }}
            />
          ) : (
            <EmptyState title="Tidak ada layanan yang perlu dirotasi">Semua layanan sudah memakai password PPPoE buatan sistem.</EmptyState>
          )
        }
      />
      <Dialog
        open={target !== null}
        onClose={() => setTarget(null)}
        size="lg"
        title={`Rotasi password · ${target?.customerName ?? ""}`}
        description={target ? `${target.customerCode} · ${target.pppoeUsername}` : undefined}
      >
        {target && <OnuRemotePanel subscriptionId={target.subscriptionId} customerCode={target.customerCode} canReveal={canReveal} />}
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Riwayat
// ---------------------------------------------------------------------------
function HistoryTab() {
  const q = useQuery(oltRunsQuery({ limit: 100 }));
  const [runId, setRunId] = useState<string | null>(null);
  if (q.isPending) return <LoadingState label="Memuat riwayat aksi OLT…" rows={4} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <EmptyState title="Belum ada aksi OLT">Scan, provisioning, reboot, dan aksi OLT lain tercatat di sini.</EmptyState>;
  return (
    <>
      <ul aria-label="Riwayat aksi OLT" className="divide-y divide-outline rounded-control border border-outline bg-surface">
        {q.data.map((r: OltRun) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => setRunId(r.id)}
              aria-label={`Lihat hasil: ${r.label}, ${formatDateTime(r.createdAt)}`}
              className="flex min-h-11 w-full flex-wrap items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-surface-raised"
            >
              <span className="font-medium text-ink">{r.label}</span>
              <RunStatusBadge status={r.status} />
              <ModeBadge mode={r.mode} status={r.status} />
              {r.error && <span className="max-w-md truncate text-xs text-danger">{r.error}</span>}
              <span className="ml-auto text-xs text-ink-muted">
                {r.actorLabel} · {formatDateTime(r.createdAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {runId && <RunDialog runId={runId} onClose={() => setRunId(null)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// OLT & mode
// ---------------------------------------------------------------------------
function OltTab({ isSuper }: { isSuper: boolean }) {
  const q = useQuery(oltOpsQuery);
  const [runId, setRunId] = useState<string | null>(null);
  const { confirm } = useConfirm();
  const test = useApiMutation({ fn: (id: string) => api<OltRun>(`/olt/olts/${id}/test`, { method: "POST" }), invalidate: [...OLT_KEYS], onSuccess: (r) => setRunId(r.id) });
  const setLive = useApiMutation({
    fn: (v: { id: string; live: boolean }) => api(`/olt/olts/${v.id}/live`, { method: "PUT", body: { live: v.live } }),
    invalidate: [...OLT_KEYS, ["topology"], ["system", "device-modes"]],
    success: "Mode OLT diperbarui",
  });

  /**
   * Menyalakan live adalah aksi bahaya (tombol merah + konfirmasi bermode). Chip di konfirmasi menulis mode
   * SETELAH saklar menyala: LIVE hanya bila saklar global OLT ZTE juga sudah mati.
   */
  async function enableLive(o: OltOps) {
    const ok = await confirm({
      title: `Aktifkan mode live untuk ${deviceLabel("OLT", o.name)}?`,
      message: o.effective.zteDryRun
        ? "Saklar OLT ini menyala, tetapi saklar global OLT ZTE di Pengaturan masih simulasi dan selalu menang: OLT belum diubah sampai saklar global dimatikan."
        : "Perintah provisioning, reboot, WiFi, hapus ONU, dan rotasi password akan benar-benar dikirim ke OLT ini. Tindakan tercatat di audit log.",
      confirmLabel: "Aktifkan live",
      destructive: true,
      mode: { live: !o.effective.zteDryRun, device: deviceLabel("OLT", o.name) },
    });
    if (ok) setLive.mutate({ id: o.id, live: true });
  }

  if (q.isPending) return <LoadingState label="Memuat daftar OLT…" rows={2} />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0)
    return (
      <EmptyState title="Belum ada OLT">
        Tambahkan OLT di menu{" "}
        <Link to="/topology" className={TAP_LINK}>
          Topologi FTTH
        </Link>
        .
      </EmptyState>
    );
  return (
    <div className="space-y-4">
      {q.data.map((o) => (
        <Card key={o.id}>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-semibold text-ink">
                  {o.name} <span className="text-sm font-normal text-ink-muted">· ZTE {o.model}</span>
                </h2>
                <p className="mt-0.5 text-xs text-ink-muted [overflow-wrap:anywhere]">
                  <span className="font-mono">{o.mgmtHost ?? "IP belum diisi"}</span> · {(o.cliProtocol ?? "telnet") === "ssh" ? "SSH" : "Telnet"}:
                  {o.cliPort ?? (o.cliProtocol === "ssh" ? 22 : 23)} · {o.cliUsername ?? "username belum diisi"}
                  {o.hasCliPassword ? " · password tersimpan" : " · password belum diisi"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={Boolean(o.cliProblem)} loading={test.isPending && test.variables === o.id} onClick={() => test.mutate(o.id)}>
                  <Power className="size-4" aria-hidden /> Tes koneksi
                </Button>
                {isSuper &&
                  (o.liveMode ? (
                    // Kembali ke simulasi selalu aman: tombol biasa tanpa konfirmasi
                    <Button size="sm" variant="outline" loading={setLive.isPending && setLive.variables?.id === o.id} onClick={() => setLive.mutate({ id: o.id, live: false })}>
                      Matikan live
                    </Button>
                  ) : (
                    <Button size="sm" variant="danger" loading={setLive.isPending && setLive.variables?.id === o.id} onClick={() => void enableLive(o)}>
                      Aktifkan live
                    </Button>
                  ))}
              </div>
            </div>
            {o.cliProblem && (
              <DeviceNotice tone="warning">
                Kredensial CLI belum lengkap: {o.cliProblem}. Isi di Topologi FTTH › OLT.
              </DeviceNotice>
            )}
            <FactList
              facts={[
                { label: "Mode efektif", value: <ModeChip mode={o.effective.mode} device={deviceLabel("OLT", o.name)} /> },
                { label: "Saklar live OLT ini", value: o.liveMode ? "Menyala (live diizinkan)" : "Mati" },
                { label: "Saklar global OLT ZTE", value: <ModeChip mode={o.effective.zteDryRun ? "dry_run" : "live"} device="Pengaturan OLT ZTE" /> },
              ]}
            />
            <p className="text-sm text-ink-muted">
              {o.effective.mode === "live"
                ? "Perintah tulis dikirim ke OLT ini dan konfigurasi disimpan (write)."
                : `Simulasi${o.effective.reason ? ` karena ${o.effective.reason}` : ""}: perintah dicatat, OLT tidak diubah. Saklar global di Pengaturan selalu menang.`}
            </p>
          </CardContent>
        </Card>
      ))}
      {runId && <RunDialog runId={runId} onClose={() => setRunId(null)} />}
    </div>
  );
}

/** Strip mode semua OLT di bawah judul halaman (kueri sama dengan tab "OLT & mode", jadi tanpa permintaan tambahan). */
function OltModeStrip() {
  const q = useQuery(oltOpsQuery);
  if (q.isPending) return <LoadingState label="Memuat mode OLT…" className="py-2" />;
  if (q.isError) return <ErrorState title="Mode OLT gagal dimuat" error={q.error} onRetry={() => void q.refetch()} />;
  return <ModeStrip devices={q.data.length ? q.data.map(oltModeEntry) : undefined} />;
}

export function ProvisioningPage() {
  const [tab, setTab] = useState<TabKey>("antrean");
  const { me, canOperate, canReveal, isSuper } = useRoles();
  // Mode password bersama (#40a): rotasi password PPPoE per layanan dinonaktifkan
  const sharedPassword = usePppoeMode() === "shared";
  const tabs = sharedPassword ? TABS.filter((t) => t.key !== "rotasi") : TABS;
  const activeTab: TabKey = sharedPassword && tab === "rotasi" ? "antrean" : tab;
  const header = (
    <PageHeader
      title="Provisioning ONU"
      description={`Registrasi ONU${sharedPassword ? "" : ", rotasi password PPPoE"}, dan riwayat aksi OLT. Semua perubahan ke OLT disimulasikan sampai owner mengaktifkan live.`}
      actions={<HelpLink target="provisioning" />}
    />
  );

  if (me.isPending)
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  if (me.isError)
    return (
      <Page>
        {header}
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      </Page>
    );
  if (!canOperate)
    return (
      <Page>
        {header}
        <ForbiddenState message="Provisioning ONU hanya untuk admin, NOC, super admin, dan owner." />
      </Page>
    );

  return (
    <Page>
      {header}
      <div className="-mt-4 mb-5">
        <OltModeStrip />
      </div>
      <Tabs items={tabs} value={activeTab} onChange={setTab} idBase={ID_BASE} label="Bagian provisioning" className="mb-5" />
      <TabPanel idBase={ID_BASE} tabKey={activeTab}>
        {activeTab === "antrean" && <QueueTab canReveal={canReveal} />}
        {activeTab === "rotasi" && <RotationTab canReveal={canReveal} />}
        {activeTab === "riwayat" && <HistoryTab />}
        {activeTab === "olt" && <OltTab isSuper={isSuper} />}
      </TabPanel>
    </Page>
  );
}
