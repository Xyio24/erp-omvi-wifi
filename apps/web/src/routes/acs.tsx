/**
 * Menu NOC › Perangkat ACS: semua ONT yang dikenal GenieACS (TR-069), perangkat yang belum tertaut ke layanan
 * (tautkan manual), dan perangkat dengan inform basi. Data disalin berkala dari NBI oleh worker; halaman ini
 * hanya membaca database. Aksi per pelanggan (segarkan, reboot, WiFi) ada di profil pelanggan.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FlaskConical, Link2, RefreshCw, Router as RouterIcon, Unlink } from "lucide-react";
import { useState } from "react";
import { AcsRunDialog } from "../components/acs/run-view";
import { Page } from "../components/layout/app-shell";
import { Badge, Button, Card, CardContent, Dialog, EmptyState, ErrorBlock, Input, LoadingBlock, PageHeader, Tabs, type TabItem } from "../components/ui";
import { api } from "../lib/api";
import { ACS_KEYS, acsDevicesQuery, acsLinkCandidatesQuery, acsStatusQuery, type AcsDeviceListItem, type AcsRun, type AcsScope } from "../lib/acs";
import { useApiMutation } from "../lib/queries";
import { useDebounced } from "../lib/use-debounced";
import { formatDateTime } from "../lib/utils";
import { ACS_LINK_SOURCE_LABELS } from "@omvi/core";

const TABS: TabItem<AcsScope>[] = [
  { key: "all", label: "Semua perangkat" },
  { key: "unlinked", label: "Belum tertaut" },
  { key: "stale", label: "Inform basi" },
  { key: "linked", label: "Tertaut" },
];

function LinkDialog({ device, onClose }: { device: AcsDeviceListItem; onClose: () => void }) {
  const [term, setTerm] = useState("");
  const q = useDebounced(term, 300);
  const candidates = useQuery(acsLinkCandidatesQuery(q));
  const link = useApiMutation({
    fn: (subscriptionId: string) => api(`/acs/devices/${device.id}/link`, { method: "PUT", body: { subscriptionId } }),
    invalidate: [...ACS_KEYS],
    success: "Perangkat ditautkan ke layanan",
    onSuccess: onClose,
  });
  return (
    <Dialog open onClose={onClose} title="Tautkan perangkat ke layanan" description={`${device.productClass ?? "ONT"} · SN ${device.serialNumber ?? "–"}`} footer={<Button variant="outline" onClick={onClose}>Batal</Button>}>
      <div className="space-y-3">
        {device.linkConflict && <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{device.linkConflict}</p>}
        {device.wanUsernames.length > 0 && (
          <p className="text-xs text-slate-500">
            Username PPPoE di ONT: <span className="font-mono">{device.wanUsernames.join(", ")}</span>
          </p>
        )}
        <Input autoFocus placeholder="Cari ID pelanggan, nama, atau username PPPoE (min. 2 huruf)" value={term} onChange={(e) => setTerm(e.target.value)} />
        {candidates.isFetching && <LoadingBlock label="Mencari…" />}
        {candidates.data && candidates.data.length === 0 && <p className="text-sm text-slate-500">Tidak ada layanan yang cocok (atau sudah punya perangkat ACS).</p>}
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm empty:hidden">
          {(candidates.data ?? []).map((c) => (
            <li key={c.subscriptionId} className="flex items-center justify-between gap-3 px-3 py-2">
              <span>
                <span className="font-medium text-slate-900">{c.customerName}</span>
                <span className="ml-2 font-mono text-xs text-slate-500">{c.customerCode}</span>
                <span className="block font-mono text-xs text-slate-400">{c.pppoeUsername}</span>
              </span>
              <Button size="sm" loading={link.isPending} onClick={() => link.mutate(c.subscriptionId)}>
                Tautkan
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

function DevicesTable({ scope, term }: { scope: AcsScope; term: string }) {
  const q = useQuery(acsDevicesQuery(scope, term));
  const [linking, setLinking] = useState<AcsDeviceListItem | null>(null);
  const unlink = useApiMutation({
    fn: (id: string) => api(`/acs/devices/${id}/link`, { method: "DELETE" }),
    invalidate: [...ACS_KEYS],
    success: "Tautan dilepas",
  });
  if (q.isPending) return <LoadingBlock />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) {
    return (
      <EmptyState icon={<RouterIcon className="size-8" />} title="Tidak ada perangkat">
        {scope === "all" ? "Belum ada ONT yang tersalin dari GenieACS. Aktifkan integrasi lalu tekan Sinkron sekarang." : "Tidak ada perangkat pada filter ini."}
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
                <th className="px-4 py-2.5">Perangkat</th>
                <th className="px-4 py-2.5">Pelanggan</th>
                <th className="px-4 py-2.5">Inform terakhir</th>
                <th className="px-4 py-2.5">WiFi / klien</th>
                <th className="px-4 py-2.5">WAN</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.data.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-slate-900">{[d.manufacturer, d.productClass].filter(Boolean).join(" ") || "ONT"}</p>
                    <p className="font-mono text-xs text-slate-500">{d.serialNumber ?? d.acsId}</p>
                    <p className="text-xs text-slate-400">{d.softwareVersion ?? "–"}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    {d.customer ? (
                      <>
                        <Link to="/customers/$customerId" params={{ customerId: d.customer.id }} className="font-medium text-brand-700 hover:underline">{d.customer.name}</Link>
                        <p className="font-mono text-xs text-slate-500">{d.customer.code}</p>
                        {d.linkSource && <p className="text-xs text-slate-400">{ACS_LINK_SOURCE_LABELS[d.linkSource]}</p>}
                      </>
                    ) : (
                      <>
                        <Badge tone="amber">Belum tertaut</Badge>
                        {d.linkConflict && <p className="mt-1 max-w-xs text-xs text-amber-800">{d.linkConflict}</p>}
                      </>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <p>{d.lastInformAt ? formatDateTime(d.lastInformAt) : "belum pernah"}</p>
                    {d.stale && <Badge tone="red">basi</Badge>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    <p>{d.ssids.length ? d.ssids.join(", ") : "–"}</p>
                    <p className="text-slate-400">{d.hostCount} klien</p>
                  </td>
                  <td className="px-4 py-2.5">
                    {d.wanConnected === null ? <span className="text-slate-400">–</span> : <Badge tone={d.wanConnected ? "green" : "red"}>{d.wanConnected ? "Terhubung" : "Terputus"}</Badge>}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {d.subscriptionId ? (
                      <Button size="sm" variant="ghost" loading={unlink.isPending} onClick={() => unlink.mutate(d.id)} title="Lepas tautan">
                        <Unlink className="size-4" />
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setLinking(d)}>
                        <Link2 className="size-4" /> Tautkan
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {linking && <LinkDialog device={linking} onClose={() => setLinking(null)} />}
    </>
  );
}

export function AcsDevicesPage() {
  const [scope, setScope] = useState<AcsScope>("all");
  const [term, setTerm] = useState("");
  const q = useDebounced(term, 300);
  const [runId, setRunId] = useState<string | null>(null);
  const status = useQuery(acsStatusQuery);
  const sync = useApiMutation({ fn: () => api<AcsRun>("/acs/sync", { method: "POST" }), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });
  const s = status.data;
  const tabs = TABS.map((t) => ({
    ...t,
    badge: s ? (t.key === "all" ? s.counts.total : t.key === "unlinked" ? s.counts.unlinked : t.key === "stale" ? s.counts.stale : s.counts.linked) : undefined,
  }));

  return (
    <Page>
      <PageHeader
        title="Perangkat ACS"
        description="ONT yang dikenal GenieACS (TR-069). Data disalin berkala dari server ACS; aksi per pelanggan ada di profil pelanggan."
        actions={
          <Button variant="outline" disabled={!s?.settings.enabled} loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
            <RefreshCw className="size-4" /> Sinkron sekarang
          </Button>
        }
      />
      {status.isError ? (
        <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
      ) : s && !s.settings.enabled ? (
        <Card>
          <CardContent className="py-6 text-sm text-slate-700">
            Integrasi GenieACS belum diaktifkan. Owner dapat mengaktifkannya di <Link to="/settings" className="text-brand-700 underline">Pengaturan</Link> (panduan: docs/genieacs.md).
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {s && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
              {s.writeMode === "live" ? <Badge tone="red">Tugas tulis LIVE</Badge> : <Badge tone="amber"><FlaskConical className="mr-1 inline size-3" />Tugas tulis dry-run</Badge>}
              <span>
                Sinkron terakhir: {s.sync.lastSyncAt ? formatDateTime(s.sync.lastSyncAt) : "belum pernah"}
                {s.sync.lastStatus === "failed" && s.sync.lastError ? ` · gagal: ${s.sync.lastError}` : ""}
              </span>
              {s.counts.conflicts > 0 && <Badge tone="amber">{s.counts.conflicts} konflik penautan</Badge>}
            </div>
          )}
          <Tabs items={tabs} value={scope} onChange={setScope} />
          <Input aria-label="Cari perangkat ACS" placeholder="Cari SN, model, ID/nama pelanggan, atau username PPPoE" value={term} onChange={(e) => setTerm(e.target.value)} className="max-w-md" />
          <DevicesTable scope={scope} term={q} />
        </div>
      )}
      {runId && <AcsRunDialog runId={runId} onClose={() => setRunId(null)} />}
    </Page>
  );
}
