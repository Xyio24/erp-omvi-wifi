/**
 * Menu "NOC": ringkasan jaringan dari poller (status ONU, sesi PPPoE, status perangkat, perubahan
 * status ONU terbaru), tabel "ONU bermasalah" (RX di luar ambang atau turun dari baseline instalasi) dan
 * grafik redaman/traffic/status per pelanggan (klik baris).
 */
import { ONU_STATE_LABELS, OPTICAL_REASON_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Activity, RadioTower, Router as RouterIcon, ServerCog, Wifi, WifiOff } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import { Badge, Card, CardContent, CardHeader, CardTitle, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "../components/ui";
import { nocProblemOnusQuery, nocStateChangesQuery, nocSummaryQuery } from "../lib/queries";
import type { NocDevice, NocSummary, OnuStateKey, OpticalLevel } from "../lib/types";
import { SubscriptionNocPanel } from "./noc-charts";
import { cn, formatDateTime, formatNumber } from "../lib/utils";

type Tone = "slate" | "green" | "red" | "amber" | "blue" | "brand" | "purple";

const STATE_TONE: Record<OnuStateKey, Tone> = {
  working: "green",
  los: "red",
  dying_gasp: "amber",
  offline: "slate",
  sync_mib: "blue",
  logging: "blue",
  auth_failed: "purple",
  unknown: "slate",
};
/** Urutan tampilan: yang bermasalah dulu. */
const STATE_ORDER: OnuStateKey[] = ["los", "dying_gasp", "offline", "auth_failed", "sync_mib", "logging", "unknown", "working"];

const stateLabel = (s: string) => ONU_STATE_LABELS[s as OnuStateKey] ?? s;

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "–";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d} hari ${h} jam` : h > 0 ? `${h} jam ${m} menit` : `${m} menit`;
}

function Stat({ label, value, hint, tone = "slate", icon }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; icon?: ReactNode }) {
  const color = { slate: "text-slate-900", green: "text-green-700", red: "text-red-700", amber: "text-amber-700", blue: "text-blue-700", brand: "text-brand-800", purple: "text-purple-700" }[tone];
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
          <p className={cn("mt-1 text-2xl font-semibold tabular-nums", color)}>{value}</p>
          {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        </div>
        {icon && (
          <div className="text-ink-muted" aria-hidden>
            {icon}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Banner status poller: nonaktif / tidak berjalan / Valkey tidak terbaca. */
function PollerBanner({ poller }: { poller: NocSummary["poller"] }) {
  if (!poller.enabled) {
    return (
      <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p className="font-medium">Poller NOC nonaktif</p>
        <p className="mt-0.5">
          Belum ada data yang dikumpulkan dari OLT dan router. Aktifkan di <Link to="/settings" className="font-medium underline">Pengaturan &gt; Poller NOC</Link> setelah OID SNMP OLT diverifikasi
          (lihat docs/noc-verifikasi-snmp.md).
        </p>
      </div>
    );
  }
  if (poller.statusAvailable && !poller.running) {
    return (
      <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
        <p className="font-medium">Proses poller tidak berjalan</p>
        <p className="mt-0.5">Pengaturan aktif, tetapi tidak ada detak dari proses poller. Periksa service poller di server.</p>
      </div>
    );
  }
  if (!poller.statusAvailable) {
    return (
      <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        Status perangkat tidak terbaca (Valkey tidak dapat dihubungi). Data ONU dan PPPoE di bawah tetap dari database.
      </div>
    );
  }
  return null;
}

function OnuStates({ summary }: { summary: NocSummary }) {
  const { onu } = summary;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Status ONU</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Dari sampel terbaru tiap layanan · pembaruan terakhir {formatDateTime(onu.lastSampleAt)}
          </p>
        </div>
        <Badge tone="brand">{formatNumber(onu.total)} ONU</Badge>
      </CardHeader>
      <CardContent>
        {onu.total === 0 ? (
          <p className="text-sm text-slate-500">Belum ada data status ONU.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {STATE_ORDER.filter((s) => onu.byState[s] > 0 || s === "working" || s === "los").map((s) => (
              <li key={s} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2">
                <Badge tone={STATE_TONE[s]}>{stateLabel(s)}</Badge>
                <span className="text-lg font-semibold tabular-nums text-slate-900">{formatNumber(onu.byState[s])}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const LEVEL_TONE: Record<OpticalLevel, Tone> = { ok: "green", warning: "amber", high: "purple", critical: "red" };
const LEVEL_LABEL: Record<OpticalLevel, string> = { ok: "Normal", warning: "Peringatan", high: "Terlalu kuat", critical: "Kritis" };

function ProblemOnus() {
  const { data, isLoading, error, refetch } = useQuery(nocProblemOnusQuery);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>ONU bermasalah (redaman)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            {data
              ? `RX terakhir di bawah ${data.thresholds.rxWarnDbm} dBm, di atas ${data.thresholds.rxHighDbm} dBm, atau turun lebih dari ${data.thresholds.baselineDropDb} dB dari baseline instalasi. Klik baris untuk grafik.`
              : "RX terakhir di luar ambang atau turun dari baseline instalasi."}
          </p>
        </div>
        {data && <Badge tone={data.total > 0 ? "red" : "green"}>{formatNumber(data.total)} ONU</Badge>}
      </CardHeader>
      {isLoading ? (
        <LoadingBlock />
      ) : error || !data ? (
        <CardContent>
          <ErrorBlock error={error} onRetry={() => void refetch()} />
        </CardContent>
      ) : data.items.length === 0 ? (
        <CardContent>
          <p className="text-sm text-slate-500">
            {data.evaluated === 0 ? "Belum ada data redaman terbaru dari poller." : `Semua dari ${formatNumber(data.evaluated)} ONU terpantau dalam batas wajar.`}
          </p>
        </CardContent>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2 font-medium">Pelanggan</th>
                <th className="px-3 py-2 font-medium">Lokasi</th>
                <th className="px-3 py-2 text-right font-medium">RX ONU</th>
                <th className="px-3 py-2 text-right font-medium">Baseline</th>
                <th className="px-3 py-2 text-right font-medium">Selisih</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-5 py-2 font-medium">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((o) => (
                <ProblemRow key={o.subscriptionId} o={o} open={open === o.subscriptionId} onToggle={() => setOpen(open === o.subscriptionId ? null : o.subscriptionId)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function ProblemRow({ o, open, onToggle }: { o: import("../lib/types").ProblemOnu; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr className="cursor-pointer align-top hover:bg-slate-50" onClick={onToggle} aria-expanded={open}>
        <td className="px-5 py-3">
          <Link
            to="/customers/$customerId"
            params={{ customerId: o.customer.id }}
            search={{ tab: "jaringan" }}
            onClick={(e) => e.stopPropagation()}
            className="font-medium text-slate-900 hover:text-brand-700 hover:underline"
          >
            {o.customer.name}
          </Link>
          <p className="text-xs text-slate-500">{o.customer.code}</p>
        </td>
        <td className="px-3 py-3 text-slate-600">
          {o.areaName ?? "–"}
          {o.odpCode && <p className="text-xs text-slate-500">{o.odpCode}</p>}
        </td>
        <td className="px-3 py-3 text-right tabular-nums">{o.onuRxDbm.toFixed(2)} dBm</td>
        <td className="px-3 py-3 text-right tabular-nums text-slate-600">{o.baselineRxDbm === null ? "–" : `${o.baselineRxDbm.toFixed(2)} dBm`}</td>
        <td className="px-3 py-3 text-right tabular-nums text-slate-600">{o.dropDb === null ? "–" : `${o.dropDb > 0 ? "−" : "+"}${Math.abs(o.dropDb).toFixed(2)} dB`}</td>
        <td className="px-3 py-3">
          <Badge tone={LEVEL_TONE[o.level]}>{LEVEL_LABEL[o.level]}</Badge>
          {o.state && o.state !== "working" && <p className="mt-1 text-xs text-slate-500">{stateLabel(o.state)}</p>}
        </td>
        <td className="px-5 py-3 text-slate-600">
          {o.reasons.map((r) => OPTICAL_REASON_LABELS[r]).join("; ")}
          <p className="text-xs text-slate-500">Sampel {formatDateTime(o.sampleAt)}</p>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} className="bg-slate-50 px-5 py-4">
            <SubscriptionNocPanel subscriptionId={o.subscriptionId} />
          </td>
        </tr>
      )}
    </>
  );
}

function deviceStatus(d: NocDevice): { tone: Tone; label: string } {
  if (!d.configured) return { tone: "slate", label: "Belum dikonfigurasi" };
  if (!d.lastPoll) return { tone: "slate", label: "Belum pernah di-poll" };
  return d.lastPoll.status === "ok" ? { tone: "green", label: "Normal" } : { tone: "red", label: "Gagal" };
}

function DeviceTable({ devices }: { devices: NocDevice[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Perangkat</CardTitle>
      </CardHeader>
      {devices.length === 0 ? (
        <CardContent>
          <EmptyState icon={<ServerCog className="size-8" />} title="Belum ada perangkat">
            Isi alamat manajemen dan SNMP community OLT di Topologi, serta daftarkan router MikroTik, agar bisa dipantau.
          </EmptyState>
        </CardContent>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2 font-medium">Perangkat</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Poll terakhir</th>
                <th className="px-3 py-2 font-medium">Kesehatan</th>
                <th className="px-5 py-2 font-medium">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {devices.map((d) => {
                const st = deviceStatus(d);
                const h = d.health;
                return (
                  <tr key={`${d.kind}:${d.id}`} className="align-top">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2 font-medium text-slate-900">
                        {d.kind === "olt" ? <RadioTower className="size-4 text-slate-400" /> : <RouterIcon className="size-4 text-slate-400" />}
                        {d.name}
                      </div>
                      <p className="ml-6 text-xs text-slate-500">
                        {d.kind === "olt" ? "OLT ZTE" : "MikroTik"} · {d.host ?? "–"}
                      </p>
                    </td>
                    <td className="px-3 py-3">
                      <Badge tone={st.tone}>{st.label}</Badge>
                      {d.lastPoll && d.lastPoll.failures > 0 && <p className="mt-1 text-xs text-slate-500">{d.lastPoll.failures}× gagal berturut-turut</p>}
                    </td>
                    <td className="px-3 py-3 text-slate-600">
                      {d.lastPoll ? formatDateTime(d.lastPoll.at) : "–"}
                      {d.lastPoll?.status === "error" && d.lastPoll.lastOkAt && <p className="text-xs text-slate-500">Terakhir normal {formatDateTime(d.lastPoll.lastOkAt)}</p>}
                    </td>
                    <td className="px-3 py-3 text-slate-600">
                      {h ? (
                        <>
                          <p>Uptime {formatUptime(h.uptimeSeconds)}</p>
                          {h.version && <p className="text-xs text-slate-500">RouterOS {h.version}</p>}
                          {h.cpuLoad !== null && <p className="text-xs text-slate-500">CPU {h.cpuLoad}%</p>}
                          {h.description && <p className="max-w-xs truncate text-xs text-slate-500" title={h.description}>{h.description}</p>}
                        </>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      {d.lastPoll?.message ?? "–"}
                      {d.lastPoll?.retryAt && <p className="text-xs text-slate-500">Dicoba lagi {formatDateTime(d.lastPoll.retryAt)}</p>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function RecentChanges() {
  const { data, isLoading, error, refetch } = useQuery(nocStateChangesQuery);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Perubahan status ONU (24 jam terakhir)</CardTitle>
          <p className="mt-1 text-sm text-slate-500">Hanya perpindahan status, terbaru di atas.</p>
        </div>
      </CardHeader>
      {isLoading ? (
        <LoadingBlock />
      ) : error ? (
        <CardContent>
          <ErrorBlock error={error} onRetry={() => void refetch()} />
        </CardContent>
      ) : !data || data.length === 0 ? (
        <CardContent>
          <p className="text-sm text-slate-500">Tidak ada perubahan status dalam 24 jam terakhir.</p>
        </CardContent>
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.map((c) => (
            <li key={`${c.subscriptionId}-${c.time}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
              <div>
                <Link to="/customers/$customerId" params={{ customerId: c.customer.id }} className="font-medium text-slate-900 hover:text-brand-700 hover:underline">
                  {c.customer.name}
                </Link>
                <span className="ml-2 text-xs text-slate-500">{c.customer.code}</span>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={STATE_TONE[c.previousState] ?? "slate"}>{stateLabel(c.previousState)}</Badge>
                <span className="text-slate-400">→</span>
                <Badge tone={STATE_TONE[c.state] ?? "slate"}>{stateLabel(c.state)}</Badge>
                <span className="w-36 text-right text-xs text-slate-500">{formatDateTime(c.time)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function NocPage() {
  const { data, isLoading, error, refetch } = useQuery(nocSummaryQuery);
  return (
    <Page>
      <PageHeader title="NOC" description="Pemantauan ONU, sesi PPPoE, dan perangkat jaringan. Diperbarui otomatis tiap 30 detik." />
      {isLoading ? (
        <LoadingBlock />
      ) : error || !data ? (
        <ErrorBlock error={error} onRetry={() => void refetch()} />
      ) : (
        <div className="space-y-4">
          <PollerBanner poller={data.poller} />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="ONU online" value={formatNumber(data.onu.byState.working)} hint={`dari ${formatNumber(data.onu.total)} ONU terpantau`} tone="green" icon={<Wifi className="size-8" />} />
            <Stat
              label="ONU bermasalah"
              value={formatNumber(data.onu.total - data.onu.byState.working)}
              hint="LOS, dying gasp, offline, dll."
              tone={data.onu.total - data.onu.byState.working > 0 ? "red" : "slate"}
              icon={<WifiOff className="size-8" />}
            />
            <Stat
              label="PPPoE online"
              value={formatNumber(data.pppoe.online)}
              hint={`${formatNumber(data.pppoe.activeSubscriptions)} layanan aktif`}
              tone="brand"
              icon={<Activity className="size-8" />}
            />
            <Stat label="PPPoE offline" value={formatNumber(data.pppoe.offline)} hint={`pembaruan ${formatDateTime(data.pppoe.lastSampleAt)}`} icon={<WifiOff className="size-8" />} />
          </div>
          <OnuStates summary={data} />
          <ProblemOnus />
          <DeviceTable devices={data.devices} />
          <RecentChanges />
        </div>
      )}
    </Page>
  );
}
