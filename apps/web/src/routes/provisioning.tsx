/**
 * Menu NOC › Provisioning ONU: antrean PSB yang menunggu registrasi ONU, rotasi password PPPoE pelanggan hasil
 * migrasi (per baris, tanpa rotasi massal otomatis), riwayat aksi OLT, dan status/saklar live tiap OLT.
 * Semua aksi tulis dry-run sampai owner mengaktifkan live (Pengaturan › OLT ZTE + saklar live per OLT).
 */
import { OLT_ACTION_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { KeyRound, PlugZap, Power, RefreshCw, Server } from "lucide-react";
import { useState } from "react";
import { OnuRemotePanel } from "../components/olt/onu-remote-panel";
import { RotationBadge } from "../components/olt/onu-remote-panel";
import { ModeBanner, ProvisionFlow } from "../components/olt/provision-flow";
import { ModeBadge, RunDialog, RunStatusBadge } from "../components/olt/run-view";
import { HelpLink } from "../components/help-link";
import { Page } from "../components/layout/app-shell";
import { Badge, Button, Card, CardContent, Dialog, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Tabs, type TabItem } from "../components/ui";
import { api } from "../lib/api";
import { OLT_KEYS, oltOpsQuery, oltRunsQuery, provisionQueueQuery, rotationsQuery, type OltOps, type OltRun, type ProvisionQueueItem, type RotationRow } from "../lib/olt";
import { usePppoeMode } from "../lib/pppoe";
import { meQuery, useApiMutation } from "../lib/queries";
import { formatDate, formatDateTime } from "../lib/utils";

type TabKey = "antrean" | "rotasi" | "riwayat" | "olt";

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
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) {
    return (
      <EmptyState icon={<PlugZap className="size-8" />} title="Tidak ada PSB yang menunggu registrasi ONU">
        Work order PSB yang sudah ditugaskan dan belum punya nomor ONU akan muncul di sini.
      </EmptyState>
    );
  }
  return (
    <>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Work order</th>
                <th className="px-4 py-2.5">Pelanggan</th>
                <th className="px-4 py-2.5">PON / OLT</th>
                <th className="px-4 py-2.5">SN (tahap 1)</th>
                <th className="px-4 py-2.5">Aksi terakhir</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.data.map((r) => (
                <tr key={r.workOrderId} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <Link to="/work-orders/$woId" params={{ woId: r.workOrderId }} className="font-medium text-brand-700 hover:underline">{r.workOrderCode}</Link>
                    <p className="text-xs text-slate-500">{r.scheduledDate ? formatDate(r.scheduledDate) : "tanpa jadwal"} · {r.workOrderStatus}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">{r.customerName}</p>
                    <p className="font-mono text-xs text-slate-500">{r.customerCode}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    {r.ponCode ? <><span className="font-mono">{r.ponCode}</span> <span className="text-slate-500">· {r.oltName}</span></> : <Badge tone="amber">belum ada PON</Badge>}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs">{r.ontSn ?? "–"}</td>
                  <td className="px-4 py-2.5">
                    {r.lastRunStatus ? <><RunStatusBadge status={r.lastRunStatus} /> <span className="text-xs text-slate-500">{r.lastRunAction ? OLT_ACTION_LABELS[r.lastRunAction] : ""}</span></> : <span className="text-slate-400">–</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Button size="sm" disabled={!r.oltId || !r.hasPppoePassword} title={!r.hasPppoePassword ? "Layanan belum punya password PPPoE buatan sistem" : undefined} onClick={() => setItem(r)}>
                      <PlugZap className="size-4" /> Proses
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Dialog open={item !== null} onClose={() => setItem(null)} size="lg" title={`Provisioning ONU · ${item?.customerName ?? ""}`} description={item ? `${item.workOrderCode} · ${item.customerCode}` : undefined}>
        {item && <ProvisionFlow subscriptionId={item.subscriptionId} workOrderId={item.workOrderId} initialSn={item.ontSn} canReveal={canReveal} onDone={() => setItem(null)} />}
      </Dialog>
    </>
  );
}

// ---------------------------------------------------------------------------
// Rotasi password PPPoE
// ---------------------------------------------------------------------------
function RotationTab({ canReveal }: { canReveal: boolean }) {
  const [scope, setScope] = useState<"pending" | "all">("pending");
  const [search, setSearch] = useState("");
  const q = useQuery(rotationsQuery(scope, search.trim()));
  const [target, setTarget] = useState<RotationRow | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input placeholder="Cari ID, nama, atau username PPPoE" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xs" />
        <Button size="sm" variant={scope === "pending" ? "primary" : "outline"} onClick={() => setScope("pending")}>Belum dirotasi</Button>
        <Button size="sm" variant={scope === "all" ? "primary" : "outline"} onClick={() => setScope("all")}>Semua layanan</Button>
        <p className="text-xs text-slate-500">Pelanggan hasil migrasi masih memakai password lama bersama. Rotasi dilakukan per pelanggan, tidak ada rotasi massal otomatis.</p>
      </div>
      {q.isPending ? (
        <LoadingBlock />
      ) : q.isError ? (
        <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.length === 0 ? (
        <EmptyState icon={<KeyRound className="size-8" />} title="Tidak ada layanan yang perlu dirotasi" />
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Pelanggan</th>
                  <th className="px-4 py-2.5">PPPoE</th>
                  <th className="px-4 py-2.5">ONU</th>
                  <th className="px-4 py-2.5">Password</th>
                  <th className="px-4 py-2.5">Rotasi</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {q.data.map((r) => (
                  <tr key={r.subscriptionId} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <p className="font-medium text-slate-900">{r.customerName}</p>
                      <p className="font-mono text-xs text-slate-500">{r.customerCode}</p>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.pppoeUsername}</td>
                    <td className="px-4 py-2.5 text-xs">{r.ponCode ? <><span className="font-mono">{r.ponCode}:{r.onuIndex ?? "?"}</span> · {r.oltName}</> : <Badge tone="amber">belum ada PON</Badge>}</td>
                    <td className="px-4 py-2.5">{r.rotatedAt ? <Badge tone="green">Dirotasi {formatDate(r.rotatedAt)}</Badge> : <Badge tone="amber">Password lama</Badge>}</td>
                    <td className="px-4 py-2.5">
                      {r.rotationStatus ? <RotationBadge rotation={{ status: r.rotationStatus }} /> : <span className="text-slate-400">–</span>}
                      {r.rotationError && <p className="mt-0.5 max-w-xs truncate text-xs text-red-600" title={r.rotationError}>{r.rotationError}</p>}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button size="sm" variant={["onu_done", "failed", "onu_unsure"].includes(r.rotationStatus ?? "") ? "danger" : "outline"} disabled={!r.onuIndex} onClick={() => setTarget(r)}>
                        {["onu_done", "failed", "onu_unsure"].includes(r.rotationStatus ?? "") ? <><RefreshCw className="size-3.5" /> Tangani</> : <><KeyRound className="size-3.5" /> Rotasi</>}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <Dialog open={target !== null} onClose={() => setTarget(null)} size="lg" title={`Rotasi password · ${target?.customerName ?? ""}`} description={target ? `${target.customerCode} · ${target.pppoeUsername}` : undefined}>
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
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <EmptyState icon={<Server className="size-8" />} title="Belum ada aksi OLT" />;
  return (
    <>
      <Card>
        <ul className="divide-y divide-slate-100">
          {q.data.map((r: OltRun) => (
            <li key={r.id}>
              <button type="button" onClick={() => setRunId(r.id)} className="flex w-full flex-wrap items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-slate-50">
                <span className="font-medium text-slate-900">{r.label}</span>
                <RunStatusBadge status={r.status} />
                <ModeBadge mode={r.mode} />
                {r.error && <span className="max-w-md truncate text-xs text-red-600">{r.error}</span>}
                <span className="ml-auto text-xs text-slate-500">{r.actorLabel} · {formatDateTime(r.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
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
  const [confirmLive, setConfirmLive] = useState<OltOps | null>(null);
  const test = useApiMutation({ fn: (id: string) => api<OltRun>(`/olt/olts/${id}/test`, { method: "POST" }), invalidate: [...OLT_KEYS], onSuccess: (r) => setRunId(r.id) });
  const setLive = useApiMutation({
    fn: (v: { id: string; live: boolean }) => api(`/olt/olts/${v.id}/live`, { method: "PUT", body: { live: v.live } }),
    invalidate: [...OLT_KEYS, ["topology"]],
    success: "Mode OLT diperbarui",
    onSuccess: () => setConfirmLive(null),
  });
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <EmptyState icon={<Server className="size-8" />} title="Belum ada OLT">Tambahkan OLT di menu Topologi.</EmptyState>;
  return (
    <div className="space-y-3">
      {q.data.map((o) => (
        <Card key={o.id}>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium text-slate-900">{o.name} <span className="text-sm font-normal text-slate-500">· ZTE {o.model}</span></p>
                <p className="text-xs text-slate-500">
                  {o.mgmtHost ?? "IP belum diisi"} · {(o.cliProtocol ?? "telnet").toUpperCase()}:{o.cliPort ?? (o.cliProtocol === "ssh" ? 22 : 23)} · {o.cliUsername ?? "username belum diisi"}
                  {o.hasCliPassword ? " · password tersimpan" : " · password belum diisi"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" disabled={Boolean(o.cliProblem)} loading={test.isPending} onClick={() => test.mutate(o.id)}>
                  <Power className="size-4" /> Tes koneksi
                </Button>
                {isSuper && (
                  <Button size="sm" variant={o.liveMode ? "danger" : "outline"} onClick={() => (o.liveMode ? setLive.mutate({ id: o.id, live: false }) : setConfirmLive(o))}>
                    {o.liveMode ? "Matikan live" : "Aktifkan live"}
                  </Button>
                )}
              </div>
            </div>
            {o.cliProblem && <p className="text-sm text-amber-700">Kredensial CLI belum lengkap: {o.cliProblem}. Isi di Topologi › OLT.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <ModeBadge mode={o.effective.mode} />
              <Badge tone={o.liveMode ? "red" : "slate"}>Saklar OLT: {o.liveMode ? "live" : "mati"}</Badge>
              <Badge tone={o.effective.zteDryRun ? "amber" : "green"}>Pengaturan OLT ZTE: {o.effective.zteDryRun ? "dry-run" : "live"}</Badge>
              <Badge tone={o.effective.provisioningDryRun ? "amber" : "green"}>Pengaturan provisioning: {o.effective.provisioningDryRun ? "dry-run" : "live"}</Badge>
            </div>
            <ModeBanner effective={o.effective} oltName={o.name} />
          </CardContent>
        </Card>
      ))}
      {runId && <RunDialog runId={runId} onClose={() => setRunId(null)} />}
      <Dialog
        open={confirmLive !== null}
        onClose={() => setConfirmLive(null)}
        title={`Aktifkan mode live untuk ${confirmLive?.name ?? ""}?`}
        description="Perintah provisioning, reboot, WiFi, hapus ONU, dan rotasi password akan benar-benar dikirim ke OLT ini (bila pengaturan global OLT ZTE juga live)."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmLive(null)}>Batal</Button>
            <Button variant="danger" loading={setLive.isPending} onClick={() => confirmLive && setLive.mutate({ id: confirmLive.id, live: true })}>Aktifkan live</Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">Tindakan tercatat di audit log. Dry-run global di Pengaturan selalu menang dan bisa dinyalakan kembali kapan saja.</p>
      </Dialog>
    </div>
  );
}

export function ProvisioningPage() {
  const [tab, setTab] = useState<TabKey>("antrean");
  const { canReveal, isSuper } = useRoles();
  // Mode password bersama (#40a): rotasi password PPPoE per layanan dinonaktifkan
  const sharedPassword = usePppoeMode() === "shared";
  const tabs = sharedPassword ? TABS.filter((t) => t.key !== "rotasi") : TABS;
  const activeTab: TabKey = sharedPassword && tab === "rotasi" ? "antrean" : tab;
  return (
    <Page>
      <PageHeader title="Provisioning ONU" description={`Registrasi ONU${sharedPassword ? "" : ", rotasi password PPPoE"}, dan riwayat aksi OLT. Semua perubahan ke OLT dry-run sampai owner mengaktifkan live.`} actions={<HelpLink target="provisioning" />} />
      <Tabs items={tabs} value={activeTab} onChange={setTab} className="mb-5" />
      {activeTab === "antrean" && <QueueTab canReveal={canReveal} />}
      {activeTab === "rotasi" && <RotationTab canReveal={canReveal} />}
      {activeTab === "riwayat" && <HistoryTab />}
      {activeTab === "olt" && <OltTab isSuper={isSuper} />}
    </Page>
  );
}
