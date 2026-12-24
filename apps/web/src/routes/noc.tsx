/**
 * Menu "NOC" (rencana 6, NOC overview; dial ENERGY 2 / RHYTHM 1 / MOTION 1): titik fokus pita "Kondisi
 * jaringan" (Q6) dari alarm akar mayor/kritis dan jumlah ONU online poller, lalu baris angka, satu batang status
 * ONU berlabel, tabel "ONU bermasalah" (dengan panel grafik per pelanggan), tabel perangkat, dan perubahan status
 * ONU terbaru. Kisi tetap (RHYTHM 1): mata NOC tahu di mana setiap angka berada.
 *
 * Bila pembaruan gagal, data terakhir tetap tampil dan chip "data basi" muncul di baris meta kepala halaman
 * (slot tetap, tidak menggeser isi). Peran tanpa akses melihat ForbiddenState tanpa memanggil API.
 */
import { OPTICAL_REASON_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Page } from "../components/layout/app-shell";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  ErrorBlock,
  ErrorState,
  ForbiddenState,
  LoadingState,
  PageHeader,
  Stat,
  StatRow,
  StatusGlyph,
  StatusTag,
  type Column,
} from "../components/ui";
import { fmtClock } from "../components/chart/theme";
import { cn } from "../lib/cn";
import { meQuery, nocProblemOnusQuery, nocStateChangesQuery, nocSummaryQuery } from "../lib/queries";
import { POLLER_STATUS, type StatusMeta } from "../lib/status";
import type { NocDevice, NocSummary, ProblemOnu } from "../lib/types";
import { formatDateTime, formatNumber } from "../lib/utils";
import { alarmsQuery, canViewAlarms } from "./alarms/api";
import { useNow } from "./alarms/common";
import { networkBand } from "./dashboard-focus";
import { LegendItem, SegmentBar, SubscriptionNocPanel } from "./noc-charts";
import { isStale, ONU_STATE_STATUS, onuStateLabel, onuStateShares, onuStateSummary, OPTICAL_LEVEL_STATUS } from "./noc-model";

/** Selang polling ringkasan (sama dengan nocSummaryQuery). */
const SUMMARY_INTERVAL_MS = 30_000;

const clock = (iso: string | null | undefined) => (iso ? fmtClock(Date.parse(iso)) : null);

function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "–";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d} hari ${h} jam` : h > 0 ? `${h} jam ${m} menit` : `${m} menit`;
}

// ---------------------------------------------------------------------------
// Pita "Kondisi jaringan" (titik fokus)
// ---------------------------------------------------------------------------

function NetworkConditionBand({ summary }: { summary: NocSummary }) {
  const alarms = useQuery(alarmsQuery({ severity: "major,critical" }));
  let body: ReactNode;
  if (alarms.isPending) body = <LoadingState label="Memuat alarm aktif…" className="py-5" />;
  else if (alarms.isError) body = <ErrorState title="Alarm aktif gagal dimuat" error={alarms.error} onRetry={() => void alarms.refetch()} />;
  else {
    const onu = summary.onu.total > 0 ? { total: summary.onu.total, online: summary.onu.byState.working ?? 0 } : null;
    const band = networkBand(alarms.data.items, onu);
    body =
      band.kind === "normal" ? (
        // #34C759 dengan teks ink 7,99:1: satu-satunya pemakaian isian sukses (pita "Normal")
        <p className="flex min-h-16 items-center gap-3 rounded-control bg-success-fill px-5 py-4 text-xl font-semibold text-ink">
          <StatusGlyph shape="dot" className="size-4" /> {band.text}
        </p>
      ) : (
        <Link
          to="/noc/alarms"
          className="flex min-h-16 items-center gap-3 rounded-control bg-danger-tint px-5 py-4 text-xl font-semibold text-danger-strong hover:underline"
        >
          <StatusGlyph shape="square" className="size-4" />
          <span className="min-w-0 flex-1">{band.text}</span>
          <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium">
            Buka alarm <ChevronRight className="size-4" aria-hidden />
          </span>
        </Link>
      );
  }
  return (
    <section aria-labelledby="noc-kondisi" className="space-y-2">
      <h2 id="noc-kondisi" className="text-base font-semibold text-ink">
        Kondisi jaringan
      </h2>
      {body}
      <p className="text-xs text-ink-muted">
        Gangguan dihitung dari alarm akar mayor dan kritis yang masih aktif.{" "}
        {summary.onu.lastSampleAt ? `Status ONU dari sampel poller pukul ${clock(summary.onu.lastSampleAt)}.` : "Belum ada sampel status ONU dari poller."}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Pemberitahuan poller
// ---------------------------------------------------------------------------

function Notice({ family, title, children }: { family: "warning" | "danger"; title?: string; children: ReactNode }) {
  return (
    <div className={cn("rounded-control px-4 py-3 text-sm", family === "danger" ? "bg-danger-tint text-ink" : "bg-warning-tint text-ink")}>
      {title && (
        <p className={cn("flex items-center gap-2 font-semibold", family === "danger" ? "text-danger-strong" : "text-warning-strong")}>
          <StatusGlyph shape={family === "danger" ? "square" : "triangle"} /> {title}
        </p>
      )}
      <div className={cn(title && "mt-1")}>{children}</div>
    </div>
  );
}

/** Banner status poller: nonaktif / tidak berjalan / Valkey tidak terbaca. */
function PollerBanner({ poller }: { poller: NocSummary["poller"] }) {
  if (!poller.enabled) {
    return (
      <Notice family="warning" title="Poller NOC nonaktif">
        Belum ada data yang dikumpulkan dari OLT dan router. Aktifkan di{" "}
        {/* Tautan di tengah kalimat: tidak diberi min-h-11 (meregangkan tinggi baris, spasi antar baris jadi tidak rata);
            pengecualian target sentuh untuk tautan sebaris (WCAG 2.5.8) */}
        <Link to="/settings" hash="blok-noc" className="font-semibold text-primary-ink underline underline-offset-2">
          Pengaturan &gt; Poller NOC
        </Link>{" "}
        setelah OID SNMP OLT diverifikasi (lihat docs/noc-verifikasi-snmp.md).
      </Notice>
    );
  }
  if (poller.statusAvailable && !poller.running) {
    return (
      <Notice family="danger" title="Proses poller tidak berjalan">
        Pengaturan aktif, tetapi tidak ada detak dari proses poller{poller.lastBeatAt ? ` sejak ${formatDateTime(poller.lastBeatAt)}` : ""}. Periksa service poller di server.
      </Notice>
    );
  }
  if (!poller.statusAvailable) {
    return <Notice family="warning">Status perangkat tidak terbaca (Valkey tidak dapat dihubungi). Data ONU dan PPPoE di bawah tetap dari database.</Notice>;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Angka utama dan batang status ONU
// ---------------------------------------------------------------------------

function KeyNumbers({ summary }: { summary: NocSummary }) {
  const online = summary.onu.byState.working ?? 0;
  const problems = summary.onu.total - online;
  return (
    <section aria-label="Angka utama NOC">
      <StatRow className="rounded-control border border-outline bg-surface px-5 py-4">
        <Stat label="ONU online" value={formatNumber(online)} hint={`dari ${formatNumber(summary.onu.total)} ONU terpantau`} />
        <Stat
          label="ONU bermasalah"
          value={
            problems > 0 ? (
              <span className="inline-flex items-center gap-2 text-danger">
                <StatusGlyph shape="square" className="size-3" />
                {formatNumber(problems)}
              </span>
            ) : (
              formatNumber(problems)
            )
          }
          hint="LOS, dying gasp, offline, dan lainnya"
        />
        <Stat label="PPPoE online" value={formatNumber(summary.pppoe.online)} hint={`${formatNumber(summary.pppoe.activeSubscriptions)} layanan aktif`} />
        <Stat label="PPPoE offline" value={formatNumber(summary.pppoe.offline)} hint={summary.pppoe.lastSampleAt ? `pembaruan ${formatDateTime(summary.pppoe.lastSampleAt)}` : "belum ada sampel"} />
      </StatRow>
    </section>
  );
}

function OnuStates({ summary }: { summary: NocSummary }) {
  const { onu } = summary;
  const shares = onuStateShares(onu.byState, onu.total);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Status ONU</CardTitle>
          <p className="mt-1 text-sm text-ink-muted">
            Dari sampel terbaru tiap layanan{onu.lastSampleAt ? `, pembaruan terakhir ${formatDateTime(onu.lastSampleAt)}` : ""}.
          </p>
        </div>
        <span className="shrink-0 text-sm font-semibold text-ink tabular-nums">{formatNumber(onu.total)} ONU</span>
      </CardHeader>
      <CardContent>
        {onu.total === 0 ? (
          <p className="text-sm text-ink-muted">Belum ada data status ONU.</p>
        ) : (
          <SegmentBar
            summary={onuStateSummary(shares, onu.total)}
            segments={shares.map((s) => ({ key: s.state, fraction: s.fraction, meta: ONU_STATE_STATUS[s.state], title: `${onuStateLabel(s.state)}: ${formatNumber(s.count)}` }))}
            legend={
              <ul aria-label="Jumlah ONU per status" className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
                {shares.map((s) => (
                  <LegendItem key={s.state} meta={ONU_STATE_STATUS[s.state]}>
                    <span className="font-semibold text-ink tabular-nums">{formatNumber(s.count)}</span>
                  </LegendItem>
                ))}
              </ul>
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// ONU bermasalah
// ---------------------------------------------------------------------------

const CHART_PANEL_ID = "noc-grafik-pelanggan";

function ProblemOnus() {
  const { data, isPending, error, refetch } = useQuery(nocProblemOnusQuery);
  const [open, setOpen] = useState<ProblemOnu | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openId = open?.subscriptionId ?? null;

  // Panel grafik dibuka: pindahkan fokus ke judulnya (tanpa animasi gulir, MOTION 1)
  useEffect(() => {
    if (openId) headingRef.current?.focus();
  }, [openId]);

  const columns: Column<ProblemOnu>[] = [
    {
      key: "customer",
      header: "Pelanggan",
      mobile: "title",
      cell: (o) => (
        <div className="min-w-0">
          <Link
            to="/customers/$customerId"
            params={{ customerId: o.customer.id }}
            search={{ tab: "jaringan" }}
            className="font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
          >
            {o.customer.name}
          </Link>
          <p className="font-mono text-xs text-ink-muted">{o.customer.code}</p>
        </div>
      ),
    },
    {
      key: "location",
      header: "Lokasi",
      cell: (o) => (
        <>
          {o.areaName ?? "–"}
          {o.odpCode && <span className="block font-mono text-xs text-ink-muted">{o.odpCode}</span>}
        </>
      ),
    },
    { key: "rx", header: "RX ONU", numeric: true, cell: (o) => `${o.onuRxDbm.toFixed(2)} dBm` },
    { key: "baseline", header: "Baseline", numeric: true, cell: (o) => (o.baselineRxDbm === null ? "–" : `${o.baselineRxDbm.toFixed(2)} dBm`) },
    { key: "drop", header: "Selisih", numeric: true, cell: (o) => (o.dropDb === null ? "–" : `${o.dropDb > 0 ? "−" : "+"}${Math.abs(o.dropDb).toFixed(2)} dB`) },
    {
      key: "level",
      header: "Status",
      cell: (o) => (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatusTag meta={OPTICAL_LEVEL_STATUS[o.level]} />
          {o.state && o.state !== "working" && <span className="text-xs text-ink-muted">{onuStateLabel(o.state)}</span>}
        </span>
      ),
    },
    {
      key: "reason",
      header: "Keterangan",
      cell: (o) => (
        <>
          {o.reasons.map((r) => OPTICAL_REASON_LABELS[r]).join("; ")}
          <span className="block text-xs text-ink-muted">Sampel {formatDateTime(o.sampleAt)}</span>
        </>
      ),
    },
    {
      key: "chart",
      header: <span className="sr-only">Grafik</span>,
      cell: (o) => {
        const isOpen = openId === o.subscriptionId;
        return (
          <Button
            size="sm"
            variant={isOpen ? "secondary" : "outline"}
            aria-expanded={isOpen}
            aria-controls={isOpen ? CHART_PANEL_ID : undefined}
            aria-label={`${isOpen ? "Tutup grafik" : "Grafik"} ${o.customer.name}`}
            onClick={() => setOpen(isOpen ? null : o)}
          >
            {isOpen ? "Tutup grafik" : "Grafik"}
          </Button>
        );
      },
    },
  ];

  return (
    <>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>ONU bermasalah (redaman)</CardTitle>
            <p className="mt-1 text-sm text-ink-muted">
              {data
                ? `RX terakhir di bawah ${data.thresholds.rxWarnDbm} dBm, di atas ${data.thresholds.rxHighDbm} dBm, atau turun lebih dari ${data.thresholds.baselineDropDb} dB dari baseline instalasi. Tombol Grafik membuka riwayat pelanggan itu.`
                : "RX terakhir di luar ambang atau turun dari baseline instalasi."}
            </p>
          </div>
          {data && <StatusTag meta={data.total > 0 ? { label: `${formatNumber(data.total)} ONU`, family: "danger" } : { label: "0 ONU", family: "success" }} />}
        </CardHeader>
        <CardContent>
          <DataTable
            label="ONU bermasalah"
            columns={columns}
            rows={data?.items}
            rowKey={(o) => o.subscriptionId}
            loading={isPending}
            error={error}
            onRetry={() => void refetch()}
            isSelected={(o) => o.subscriptionId === openId}
            empty={
              <p className="py-2 text-sm text-ink-muted">
                {data && data.evaluated === 0 ? "Belum ada data redaman terbaru dari poller." : `Semua dari ${formatNumber(data?.evaluated ?? 0)} ONU terpantau dalam batas wajar.`}
              </p>
            }
          />
        </CardContent>
      </Card>
      {open && (
        <section id={CHART_PANEL_ID} aria-labelledby={`${CHART_PANEL_ID}-judul`} className="space-y-4 rounded-control bg-surface-raised p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id={`${CHART_PANEL_ID}-judul`} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-ink">
              Grafik {open.customer.name} <span className="font-mono text-sm font-normal text-ink-soft">{open.customer.code}</span>
            </h2>
            <Button size="sm" variant="outline" onClick={() => setOpen(null)}>
              Tutup grafik
            </Button>
          </div>
          <SubscriptionNocPanel subscriptionId={open.subscriptionId} headingAs="h3" />
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Perangkat
// ---------------------------------------------------------------------------

function deviceStatus(d: NocDevice): StatusMeta {
  if (!d.configured) return POLLER_STATUS.unconfigured!;
  if (!d.lastPoll) return POLLER_STATUS.never!;
  return d.lastPoll.status === "ok" ? POLLER_STATUS.ok! : POLLER_STATUS.failed!;
}

const DEVICE_COLUMNS: Column<NocDevice>[] = [
  {
    key: "device",
    header: "Perangkat",
    mobile: "title",
    cell: (d) => (
      <div className="min-w-0">
        <p className="font-medium text-ink">{d.name}</p>
        <p className="text-xs text-ink-muted">
          {d.kind === "olt" ? "OLT ZTE" : "MikroTik"} · <span className="font-mono">{d.host ?? "–"}</span>
        </p>
      </div>
    ),
  },
  {
    key: "status",
    header: "Status",
    mobile: "title",
    cell: (d) => (
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        <StatusTag meta={deviceStatus(d)} />
        {d.lastPoll && d.lastPoll.failures > 0 && <span className="text-xs text-ink-muted">{d.lastPoll.failures}× gagal berturut-turut</span>}
      </span>
    ),
  },
  {
    key: "lastPoll",
    header: "Poll terakhir",
    cell: (d) => (
      <>
        {d.lastPoll ? formatDateTime(d.lastPoll.at) : "–"}
        {d.lastPoll?.status === "error" && d.lastPoll.lastOkAt && <span className="block text-xs text-ink-muted">Terakhir normal {formatDateTime(d.lastPoll.lastOkAt)}</span>}
      </>
    ),
  },
  {
    key: "health",
    header: "Kesehatan",
    cell: (d) => {
      const h = d.health;
      if (!h) return "–";
      return (
        <>
          Uptime {formatUptime(h.uptimeSeconds)}
          {h.version && <span className="block text-xs text-ink-muted">RouterOS {h.version}</span>}
          {h.cpuLoad !== null && <span className="block text-xs text-ink-muted">CPU {h.cpuLoad}%</span>}
          {h.description && <span className="block max-w-xs text-xs [overflow-wrap:anywhere] text-ink-muted">{h.description}</span>}
        </>
      );
    },
  },
  {
    key: "message",
    header: "Keterangan",
    cell: (d) => (
      <>
        {d.lastPoll?.message ?? "–"}
        {d.lastPoll?.retryAt && <span className="block text-xs text-ink-muted">Dicoba lagi {formatDateTime(d.lastPoll.retryAt)}</span>}
      </>
    ),
  },
];

function DeviceTable({ devices }: { devices: NocDevice[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Perangkat</CardTitle>
      </CardHeader>
      <CardContent>
        <DataTable
          label="Perangkat yang dipantau"
          columns={DEVICE_COLUMNS}
          rows={devices}
          rowKey={(d) => `${d.kind}:${d.id}`}
          empty={
            <EmptyState title="Belum ada perangkat">
              Isi alamat manajemen dan SNMP community OLT di Topologi, serta daftarkan router MikroTik, agar bisa dipantau.
            </EmptyState>
          }
        />
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Perubahan status ONU
// ---------------------------------------------------------------------------

function RecentChanges() {
  const { data, isPending, error, refetch } = useQuery(nocStateChangesQuery);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Perubahan status ONU (24 jam terakhir)</CardTitle>
          <p className="mt-1 text-sm text-ink-muted">Hanya perpindahan status, terbaru di atas.</p>
        </div>
      </CardHeader>
      {isPending ? (
        <LoadingState label="Memuat perubahan status…" />
      ) : error ? (
        <CardContent>
          <ErrorBlock error={error} onRetry={() => void refetch()} />
        </CardContent>
      ) : !data || data.length === 0 ? (
        <CardContent>
          <p className="text-sm text-ink-muted">Tidak ada perubahan status dalam 24 jam terakhir.</p>
        </CardContent>
      ) : (
        <ul className="divide-y divide-outline">
          {data.map((c) => (
            <li key={`${c.subscriptionId}-${c.time}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 text-sm">
              <div className="min-w-0">
                <Link
                  to="/customers/$customerId"
                  params={{ customerId: c.customer.id }}
                  className="font-medium text-ink hover:text-primary-ink hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center"
                >
                  {c.customer.name}
                </Link>
                <span className="ml-2 font-mono text-xs text-ink-muted">{c.customer.code}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusTag meta={ONU_STATE_STATUS[c.previousState] ?? { label: onuStateLabel(c.previousState), family: "neutral" }} />
                <ChevronRight className="size-4 text-ink-soft" aria-hidden />
                <span className="sr-only">menjadi</span>
                <StatusTag meta={ONU_STATE_STATUS[c.state] ?? { label: onuStateLabel(c.state), family: "neutral" }} />
                <span className="text-xs text-ink-muted tabular-nums sm:w-36 sm:text-right">{formatDateTime(c.time)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Halaman
// ---------------------------------------------------------------------------

/** Baris meta kepala halaman: jam data dan chip "data basi" (slot tetap supaya isi tidak bergeser). */
function FreshnessMeta({ summary, stale, onRefresh, refreshing }: { summary: NocSummary | undefined; stale: boolean; onRefresh: () => void; refreshing: boolean }) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-muted">
      {summary && <span className="tabular-nums">Data pukul {clock(summary.generatedAt)}</span>}
      {summary?.poller.lastBeatAt && <span className="tabular-nums">Detak poller {clock(summary.poller.lastBeatAt)}</span>}
      {/* Wilayah status selalu ada (kosong saat segar) supaya perubahan ke "basi" diumumkan sopan */}
      <span role="status" className="inline-flex flex-wrap items-center gap-2">
        {stale && summary && (
          <>
            <span className="inline-flex items-center gap-1.5 rounded-chip bg-warning-tint px-2.5 py-1 font-medium text-warning-strong">
              <StatusGlyph shape="triangle" /> Pembaruan tertunda, data terakhir pukul {clock(summary.generatedAt)}
            </span>
            <Button size="sm" variant="outline" loading={refreshing} onClick={onRefresh}>
              Perbarui sekarang
            </Button>
          </>
        )}
      </span>
    </div>
  );
}

export function NocPage() {
  const me = useQuery(meQuery);
  const roles = me.data?.roles;
  // Sama dengan requireRole("noc", "admin") di API NOC dan alarm (owner & super admin selalu boleh)
  const canView = roles ? canViewAlarms(roles) : undefined;
  const summary = useQuery({ ...nocSummaryQuery, enabled: canView === true });
  const now = useNow(15_000);
  const stale = isStale({ updatedAt: summary.dataUpdatedAt, now, intervalMs: SUMMARY_INTERVAL_MS, refetchFailed: summary.isError && summary.data !== undefined });
  const data = summary.data;

  return (
    <Page>
      <PageHeader
        title="NOC"
        description="Pemantauan ONU, sesi PPPoE, dan perangkat jaringan. Diperbarui otomatis tiap 30 detik."
        meta={canView ? <FreshnessMeta summary={data} stale={stale} refreshing={summary.isFetching} onRefresh={() => void summary.refetch()} /> : undefined}
      />
      {me.isError ? (
        <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />
      ) : canView === false ? (
        <ForbiddenState />
      ) : me.isPending || summary.isPending ? (
        <LoadingState label="Memuat ringkasan NOC…" />
      ) : (
        <div className="space-y-6">
          {data ? (
            <>
              <NetworkConditionBand summary={data} />
              <PollerBanner poller={data.poller} />
              <KeyNumbers summary={data} />
              <OnuStates summary={data} />
            </>
          ) : (
            <ErrorState title="Ringkasan NOC gagal dimuat" error={summary.error} onRetry={() => void summary.refetch()} />
          )}
          <ProblemOnus />
          {data && <DeviceTable devices={data.devices} />}
          <RecentChanges />
        </div>
      )}
    </Page>
  );
}
