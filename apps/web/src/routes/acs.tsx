/**
 * Menu NOC › Perangkat ACS: semua ONT yang dikenal GenieACS (TR-069), perangkat yang belum tertaut ke layanan
 * (tautkan manual), dan perangkat dengan inform basi. Data disalin berkala dari NBI oleh worker; halaman ini
 * hanya membaca database. Aksi per pelanggan (segarkan, reboot, WiFi) ada di profil pelanggan.
 *
 * Hanya admin, NOC, super admin dan owner (sama dengan API); peran lain melihat ForbiddenState tanpa permintaan.
 * Strip mode menyebut mode tugas tulis GenieACS. Tautkan/lepas tautan hanya mengubah data ERP, tidak menulis ke ONT.
 */
import { ACS_LINK_SOURCE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Link2, RefreshCw, Router as RouterIcon, Unlink } from "lucide-react";
import { useState } from "react";
import { AcsRunDialog } from "../components/acs/run-view";
import { acsModeEntry } from "../components/acs/modes";
import { Page } from "../components/layout/app-shell";
import {
  Button,
  type Column,
  DataTable,
  DeviceNotice,
  Dialog,
  EmptyState,
  ErrorBlock,
  ErrorState,
  Field,
  FilterBar,
  ForbiddenState,
  Input,
  LoadingState,
  ModeStrip,
  PageHeader,
  StatusTag,
  TabPanel,
  Tabs,
  TAP_LINK,
  type TabItem,
} from "../components/ui";
import { useConfirm } from "../components/ui/confirm-dialog";
import { api } from "../lib/api";
import { ACS_KEYS, acsDevicesQuery, acsLinkCandidatesQuery, acsStatusQuery, type AcsDeviceListItem, type AcsRun, type AcsScope } from "../lib/acs";
import { meQuery, useApiMutation } from "../lib/queries";
import { useDebounced } from "../lib/use-debounced";
import { formatDateTime, formatNumber } from "../lib/utils";

const ID_BASE = "acs";

const TABS: TabItem<AcsScope>[] = [
  { key: "all", label: "Semua perangkat" },
  { key: "unlinked", label: "Belum tertaut" },
  { key: "stale", label: "Inform basi" },
  { key: "linked", label: "Tertaut" },
];

function deviceName(d: Pick<AcsDeviceListItem, "manufacturer" | "productClass">): string {
  return [d.manufacturer, d.productClass].filter(Boolean).join(" ") || "ONT";
}

function LinkDialog({ device, onClose }: { device: AcsDeviceListItem; onClose: () => void }) {
  const [term, setTerm] = useState("");
  const q = useDebounced(term, 300);
  const candidates = useQuery(acsLinkCandidatesQuery(q));
  const searching = q.trim().length >= 2;
  const link = useApiMutation({
    fn: (subscriptionId: string) => api(`/acs/devices/${device.id}/link`, { method: "PUT", body: { subscriptionId } }),
    invalidate: [...ACS_KEYS],
    success: "Perangkat ditautkan ke layanan",
    onSuccess: onClose,
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Tautkan perangkat ke layanan"
      description={`${device.productClass ?? "ONT"} · SN ${device.serialNumber ?? "–"}`}
      footer={
        <Button variant="outline" onClick={onClose}>
          Batal
        </Button>
      }
    >
      <div className="space-y-3">
        {device.linkConflict && <DeviceNotice tone="warning">{device.linkConflict}</DeviceNotice>}
        {device.wanUsernames.length > 0 && (
          <p className="text-xs text-ink-muted">
            Username PPPoE di ONT: <span className="font-mono">{device.wanUsernames.join(", ")}</span>
          </p>
        )}
        <Field label="Cari layanan" hint="ID pelanggan, nama, atau username PPPoE (minimal 2 huruf).">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} type="search" data-autofocus value={term} onChange={(e) => setTerm(e.target.value)} />}
        </Field>
        {!searching ? null : candidates.isPending ? (
          <LoadingState label="Mencari layanan…" className="py-3" />
        ) : candidates.isError ? (
          <ErrorState title="Pencarian layanan gagal" error={candidates.error} onRetry={() => void candidates.refetch()} />
        ) : candidates.data.length === 0 ? (
          <p role="status" className="text-sm text-ink-muted">
            Tidak ada layanan yang cocok (atau layanannya sudah punya perangkat ACS).
          </p>
        ) : (
          <ul aria-label="Layanan yang cocok" className="divide-y divide-outline rounded-control border border-outline text-sm">
            {candidates.data.map((c) => (
              <li key={c.subscriptionId} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0">
                  <span className="font-medium text-ink">{c.customerName}</span>
                  <span className="ml-2 font-mono text-xs text-ink-muted">{c.customerCode}</span>
                  <span className="block font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{c.pppoeUsername}</span>
                </span>
                <Button size="sm" loading={link.isPending && link.variables === c.subscriptionId} disabled={link.isPending} onClick={() => link.mutate(c.subscriptionId)} aria-label={`Tautkan ke ${c.customerName} (${c.customerCode})`}>
                  Tautkan
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function DevicesTable({ scope, term, onClearFilter }: { scope: AcsScope; term: string; onClearFilter: () => void }) {
  const q = useQuery(acsDevicesQuery(scope, term));
  const [linking, setLinking] = useState<AcsDeviceListItem | null>(null);
  const { confirm } = useConfirm();
  const unlink = useApiMutation({
    fn: (id: string) => api(`/acs/devices/${id}/link`, { method: "DELETE" }),
    invalidate: [...ACS_KEYS],
    success: "Tautan dilepas",
  });

  async function askUnlink(d: AcsDeviceListItem) {
    const ok = await confirm({
      title: `Lepas tautan ${deviceName(d)} (SN ${d.serialNumber ?? d.acsId})?`,
      message: `${d.customer ? `Perangkat tidak lagi tampil di profil ${d.customer.name} (${d.customer.code}). ` : ""}Hanya data ERP yang berubah; ONT tidak diubah. Perangkat bisa ditautkan lagi kapan saja.`,
      confirmLabel: "Lepas tautan",
      destructive: true,
    });
    if (ok) unlink.mutate(d.id);
  }

  const columns: Column<AcsDeviceListItem>[] = [
    {
      key: "device",
      header: "Perangkat",
      mobile: "title",
      cell: (d) => (
        <div className="min-w-0">
          <p className="font-medium text-ink">{deviceName(d)}</p>
          <p className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{d.serialNumber ?? d.acsId}</p>
          <p className="text-xs text-ink-muted">{d.softwareVersion ?? "–"}</p>
        </div>
      ),
    },
    {
      key: "customer",
      header: "Pelanggan",
      cell: (d) =>
        d.customer ? (
          <div className="min-w-0">
            <Link to="/customers/$customerId" params={{ customerId: d.customer.id }} className={TAP_LINK}>
              {d.customer.name}
            </Link>
            <p className="font-mono text-xs text-ink-muted">{d.customer.code}</p>
            {d.linkSource && <p className="text-xs text-ink-muted">{ACS_LINK_SOURCE_LABELS[d.linkSource]}</p>}
          </div>
        ) : (
          <div className="min-w-0">
            <StatusTag meta={{ label: "Belum tertaut", family: "warning" }} />
            {d.linkConflict && <p className="mt-1 max-w-xs text-xs text-ink">{d.linkConflict}</p>}
          </div>
        ),
    },
    {
      key: "inform",
      header: "Inform terakhir",
      cell: (d) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>{d.lastInformAt ? formatDateTime(d.lastInformAt) : "belum pernah"}</span>
          {d.stale && <StatusTag meta={{ label: "Basi", family: "danger" }} />}
        </div>
      ),
    },
    {
      key: "wifi",
      header: "WiFi / klien",
      cell: (d) => (
        <div className="text-xs text-ink">
          <p className="[overflow-wrap:anywhere]">{d.ssids.length ? d.ssids.join(", ") : "–"}</p>
          <p className="text-ink-muted tabular-nums">{formatNumber(d.hostCount)} klien</p>
        </div>
      ),
    },
    {
      key: "wan",
      header: "WAN",
      cell: (d) =>
        d.wanConnected === null ? "–" : <StatusTag meta={{ label: d.wanConnected ? "Terhubung" : "Terputus", family: d.wanConnected ? "success" : "danger" }} />,
    },
    {
      key: "action",
      header: <span className="sr-only">Aksi</span>,
      className: "text-right",
      cell: (d) =>
        d.subscriptionId ? (
          <Button
            size="sm"
            variant="ghost"
            loading={unlink.isPending && unlink.variables === d.id}
            disabled={unlink.isPending}
            onClick={() => void askUnlink(d)}
            aria-label={`Lepas tautan ${d.serialNumber ?? d.acsId}`}
          >
            <Unlink className="size-4" aria-hidden /> Lepas tautan
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setLinking(d)} aria-label={`Tautkan ${d.serialNumber ?? d.acsId}`}>
            <Link2 className="size-4" aria-hidden /> Tautkan
          </Button>
        ),
    },
  ];

  return (
    <>
      <DataTable
        label="Perangkat ACS"
        columns={columns}
        rows={q.data}
        rowKey={(d) => d.id}
        loading={q.isPending}
        error={q.isError ? q.error : undefined}
        onRetry={() => void q.refetch()}
        empty={
          term ? (
            <EmptyState title="Tidak ada perangkat yang cocok" onClearFilter={onClearFilter} />
          ) : (
            <EmptyState icon={<RouterIcon className="size-8" aria-hidden />} title="Tidak ada perangkat">
              {scope === "all" ? "Belum ada ONT yang tersalin dari GenieACS. Tekan Sinkron sekarang setelah integrasi aktif." : "Tidak ada perangkat pada tab ini."}
            </EmptyState>
          )
        }
      />
      {linking && <LinkDialog device={linking} onClose={() => setLinking(null)} />}
    </>
  );
}

function AcsWorkspace({ isSuper }: { isSuper: boolean }) {
  const [scope, setScope] = useState<AcsScope>("all");
  const [term, setTerm] = useState("");
  const q = useDebounced(term, 300);
  const [runId, setRunId] = useState<string | null>(null);
  const status = useQuery(acsStatusQuery);
  const sync = useApiMutation({ fn: () => api<AcsRun>("/acs/sync", { method: "POST" }), invalidate: [...ACS_KEYS], onSuccess: (r) => setRunId(r.id) });
  const s = status.data;
  const tabs = TABS.map((t) => ({
    ...t,
    badge: s ? formatNumber(t.key === "all" ? s.counts.total : t.key === "unlinked" ? s.counts.unlinked : t.key === "stale" ? s.counts.stale : s.counts.linked) : undefined,
  }));

  return (
    <>
      <PageHeader
        title="Perangkat ACS"
        description="ONT yang dikenal GenieACS (TR-069). Data disalin berkala dari server ACS; aksi per pelanggan ada di profil pelanggan."
        actions={
          <Button variant="outline" disabled={!s?.settings.enabled} loading={sync.isPending} onClick={() => sync.mutate(undefined)}>
            <RefreshCw className="size-4" aria-hidden /> Sinkron sekarang
          </Button>
        }
      />
      <div className="-mt-4 mb-5 space-y-2">
        {status.isPending ? (
          <LoadingState label="Memuat status GenieACS…" className="py-2" />
        ) : status.isError ? (
          // Hanya ErrorState, tanpa strip "Mode tidak diketahui": strip menambah ~56px tinggi (tab dan tabel turun 145px,
          // CLS lab 0.103 di 360px; gerbang v2b F2) dan tidak memberi informasi di samping galatnya.
          <ErrorState title="Status GenieACS gagal dimuat" error={status.error} onRetry={() => void status.refetch()} />
        ) : (
          <>
            {/* Integrasi nonaktif: tidak ada perintah yang bisa terkirim, jadi tidak ada mode untuk ditampilkan. Pemberitahuan
                "Integrasi GenieACS belum diaktifkan" di bawah yang menjelaskan; strip mode yang netral terbaca seperti galat. */}
            {s!.settings.enabled && <ModeStrip devices={[acsModeEntry(s!.writeMode)]} />}
            {s!.settings.enabled && (
              <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                <span>
                  Sinkron terakhir: {s!.sync.lastSyncAt ? formatDateTime(s!.sync.lastSyncAt) : "belum pernah"}
                  {s!.sync.lastStatus === "failed" && s!.sync.lastError ? ` · gagal: ${s!.sync.lastError}` : ""}
                </span>
                {s!.counts.conflicts > 0 && <StatusTag meta={{ label: `${formatNumber(s!.counts.conflicts)} konflik penautan`, family: "warning" }} />}
              </p>
            )}
          </>
        )}
      </div>

      {s && !s.settings.enabled ? (
        <DeviceNotice tone="info">
          Integrasi GenieACS belum diaktifkan.{" "}
          {isSuper ? (
            <>
              Aktifkan di{" "}
              <Link to="/settings" className={TAP_LINK}>
                Pengaturan
              </Link>{" "}
              (panduan: docs/genieacs.md).
            </>
          ) : (
            "Minta owner mengaktifkannya di Pengaturan (panduan: docs/genieacs.md)."
          )}
        </DeviceNotice>
      ) : (
        <div className="space-y-4">
          <Tabs items={tabs} value={scope} onChange={setScope} idBase={ID_BASE} label="Kelompok perangkat ACS" />
          <TabPanel idBase={ID_BASE} tabKey={scope} className="space-y-3">
            <FilterBar
              search={{ label: "Cari perangkat ACS", placeholder: "SN, model, atau PPPoE", value: term, onChange: setTerm }}
              activeCount={term ? 1 : 0}
              onClear={term ? () => setTerm("") : undefined}
            />
            <DevicesTable scope={scope} term={q} onClearFilter={() => setTerm("")} />
          </TabPanel>
        </div>
      )}
      {runId && <AcsRunDialog runId={runId} onClose={() => setRunId(null)} />}
    </>
  );
}

export function AcsDevicesPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles ?? [];
  // Sama dengan canOperate di API (admin, noc; owner dan super admin selalu)
  const canOperate = roles.some((r) => r === "owner" || r === "super_admin" || r === "admin" || r === "noc");
  const isSuper = roles.some((r) => r === "owner" || r === "super_admin");

  if (me.isPending)
    return (
      <Page>
        <LoadingState label="Memuat…" />
      </Page>
    );
  if (me.isError)
    return (
      <Page>
        <PageHeader title="Perangkat ACS" />
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      </Page>
    );
  if (!canOperate)
    return (
      <Page>
        <PageHeader title="Perangkat ACS" />
        <ForbiddenState message="Perangkat ACS hanya untuk admin, NOC, super admin, dan owner." />
      </Page>
    );
  return (
    <Page>
      <AcsWorkspace isSuper={isSuper} />
    </Page>
  );
}
