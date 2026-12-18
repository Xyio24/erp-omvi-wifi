/**
 * Grafik NOC per layanan: linimasa status ONU, redaman optik (pita ambang berlabel di tempat dan baseline),
 * traffic, dan traffic live (SSE). Dipakai tab "Jaringan" di profil pelanggan dan panel grafik di menu NOC.
 * Semua grafik lewat API grafik 7a (components/chart): ringkasan untuk pembaca layar dan tombol "Tabel".
 * Logika murni (opsi grafik, segmen, ringkasan, hitung mundur) ada di noc-model.ts dan diuji di sana.
 */
import { useQuery } from "@tanstack/react-query";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Chart } from "../components/chart/chart";
import { fmtBps, fmtClock, fmtDayTime, fmtNumber, summarizeSeries } from "../components/chart/theme";
import { Button, Card, CardContent, CardHeader, CardTitle, ErrorBlock, LoadingState, Select, StatusGlyph } from "../components/ui";
import { cn } from "../lib/cn";
import { nocOpticalQuery, nocStateQuery, nocTrafficQuery } from "../lib/queries";
import { FAMILY_CLASSES, glyphOf, type StatusFamily, type StatusMeta } from "../lib/status";
import type { LiveTrafficPoint } from "../lib/types";
import { formatDateTime } from "../lib/utils";
import {
  formatCountdown,
  maxMinutesFrom,
  ONU_STATE_STATUS,
  onuStateLabel,
  opticalBandLabels,
  opticalOption,
  opticalTable,
  SEGMENT_LABEL_MIN_FRACTION,
  stateSegments,
  timelineShares,
  timelineSummary,
  TRAFFIC_SERIES,
  trafficOption,
  trafficTable,
} from "./noc-model";

// Nama lama tetap diekspor dari sini (dipakai sebelum logika dipindah ke noc-model.ts)
export { opticalOption, stateSegments, trafficOption, type StateSegment } from "./noc-model";

export const RANGE_OPTIONS = [
  { hours: 6, label: "6 jam" },
  { hours: 24, label: "24 jam" },
  { hours: 24 * 7, label: "7 hari" },
  { hours: 24 * 30, label: "30 hari" },
] as const;

type HeadingTag = "h2" | "h3";

// ---------------------------------------------------------------------------
// Batang bertumpuk berlabel (linimasa status ONU dan ringkasan status ONU di menu NOC)
// ---------------------------------------------------------------------------

/**
 * Isian segmen per keluarga status. Teks di dalam segmen: putih di sukses (5,33), bahaya (4,83), netral
 * #6B7280 (4,83); ink di peringatan (8,26). Segmen peringatan (#F59E0B, 2,15 terhadap putih) diberi garis ink
 * supaya batasnya tetap 3:1.
 */
const SEGMENT_FILL: Record<StatusFamily, string> = {
  success: "bg-success text-on-primary",
  warning: "bg-warning text-ink ring-1 ring-inset ring-ink",
  danger: "bg-danger text-on-primary",
  neutral: "bg-ink-muted text-on-primary",
  info: "bg-primary-subtle text-primary-ink",
};

export interface BarSegment {
  key: string;
  /** Bagian dari lebar penuh (0..1). */
  fraction: number;
  meta: StatusMeta;
  /** Teks petunjuk saat disorot tetikus (informasi yang sama ada di keterangan dan ringkasan). */
  title?: string;
}

/** Batang segmen berlabel: segmen yang cukup lebar memuat labelnya; keterangan teks + glyph di bawahnya. */
export function SegmentBar({ segments, summary, legend, className }: { segments: readonly BarSegment[]; summary: string; legend: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <div role="img" aria-label={summary} className="flex h-7 w-full overflow-hidden rounded-chip bg-surface-sunken">
        {segments.map((s) => (
          <div
            key={s.key}
            title={s.title}
            style={{ width: `${s.fraction * 100}%` }}
            className={cn("flex min-w-0 items-center border-r-2 border-surface last:border-r-0", SEGMENT_FILL[s.meta.family])}
          >
            {s.fraction >= SEGMENT_LABEL_MIN_FRACTION && <span className="truncate px-2 text-xs font-medium">{s.meta.label}</span>}
          </div>
        ))}
      </div>
      {legend}
    </div>
  );
}

/** Butir keterangan: glyph berwarna teks status (lolos 4,5:1 di putih) + label + nilai. */
export function LegendItem({ meta, children }: { meta: StatusMeta; children?: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5">
      <StatusGlyph shape={glyphOf(meta)} className={cn("size-3", FAMILY_CLASSES[meta.family].text)} />
      <span className="text-ink">{meta.label}</span>
      {children}
    </li>
  );
}

// ---------------------------------------------------------------------------
// Redaman optik
// ---------------------------------------------------------------------------

export function OpticalChart({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocOpticalQuery(subscriptionId, hours));
  const option = useMemo(() => (q.data ? opticalOption(q.data) : null), [q.data]);
  if (q.isPending) return <LoadingState label="Memuat redaman…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.points.length === 0) return <p className="py-10 text-center text-sm text-ink-muted">Belum ada data redaman pada rentang ini.</p>;
  const t = q.data.thresholds;
  const labels = opticalBandLabels(t);
  const fmt = (v: number) => `${fmtNumber(v)} dBm`;
  const summary = [
    summarizeSeries(
      "RX ONU",
      q.data.points.map((p) => p.onuRxDbm),
      { format: fmt, below: { value: t.rxCritDbm, label: `di bawah ambang kritis (${labels.critical})` }, above: { value: t.rxHighDbm, label: "terlalu kuat" } },
    ),
    summarizeSeries("TX ONU", q.data.points.map((p) => p.onuTxDbm), { format: fmt }),
    summarizeSeries("RX OLT", q.data.points.map((p) => p.oltRxDbm), { format: fmt }),
    q.data.baselineOnuRxDbm !== null ? `Baseline instalasi ${fmt(q.data.baselineOnuRxDbm)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return <Chart option={option!} height={280} ariaLabel="Grafik redaman optik ONU dan OLT (dBm)" summary={summary} table={opticalTable(q.data)} />;
}

// ---------------------------------------------------------------------------
// Traffic
// ---------------------------------------------------------------------------

export function TrafficChart({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocTrafficQuery(subscriptionId, hours));
  const points = useMemo(() => (q.data ? q.data.points.map((p) => ({ t: new Date(p.time).getTime(), rx: p.rxBps, tx: p.txBps })) : []), [q.data]);
  const option = useMemo(
    () => (q.data ? trafficOption(points, { from: new Date(q.data.from).getTime(), to: new Date(q.data.to).getTime() }) : null),
    [q.data, points],
  );
  if (q.isPending) return <LoadingState label="Memuat traffic…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.points.length === 0) return <p className="py-10 text-center text-sm text-ink-muted">Belum ada data traffic pada rentang ini.</p>;
  const summary = [
    summarizeSeries(TRAFFIC_SERIES.rx, points.map((p) => p.rx), { format: fmtBps }),
    summarizeSeries(TRAFFIC_SERIES.tx, points.map((p) => p.tx), { format: fmtBps }),
  ].join(" ");
  return (
    <div>
      <Chart option={option!} height={260} ariaLabel="Grafik traffic unduh dan unggah (bps)" summary={summary} table={trafficTable(points)} />
      <p className="mt-2 text-xs text-ink-muted">
        Unduh = ke pelanggan, unggah = dari pelanggan. {q.data.resolution === "raw" ? "Data mentah per siklus poller." : "Rata-rata per jam."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Linimasa status ONU
// ---------------------------------------------------------------------------

export function StateTimeline({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocStateQuery(subscriptionId, hours));
  if (q.isPending) return <LoadingState label="Memuat status ONU…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const from = new Date(q.data.from).getTime();
  const to = new Date(q.data.to).getTime();
  const segments = stateSegments(q.data.changes, from, to);
  if (segments.length === 0) return <p className="py-6 text-center text-sm text-ink-muted">Belum ada data status ONU pada rentang ini.</p>;
  const span = to - from;
  const shares = timelineShares(segments);
  return (
    <div>
      <SegmentBar
        summary={timelineSummary(segments)}
        segments={segments.map((s) => ({
          key: `${s.state}-${s.from}`,
          fraction: (s.to - s.from) / span,
          meta: ONU_STATE_STATUS[s.state] ?? { label: onuStateLabel(s.state), family: "neutral" },
          title: `${onuStateLabel(s.state)}: ${fmtDayTime(s.from)} sampai ${fmtDayTime(s.to)}`,
        }))}
        legend={
          <>
            <div className="mt-1 flex justify-between text-xs text-ink-muted tabular-nums">
              <span>{fmtDayTime(from)}</span>
              <span>{fmtDayTime(to)}</span>
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Keterangan status ONU">
              {shares.map((s) => (
                <LegendItem key={s.state} meta={ONU_STATE_STATUS[s.state] ?? { label: onuStateLabel(s.state), family: "neutral" }}>
                  <span className="text-ink-muted tabular-nums">{fmtNumber(s.percent)}%</span>
                </LegendItem>
              ))}
            </ul>
          </>
        }
      />
      {q.data.changes.length > 1 && (
        <p className="mt-2 text-xs text-ink-muted">
          {q.data.changes.length - 1} perubahan status; terakhir {onuStateLabel(q.data.latest?.state ?? "unknown")} sejak {formatDateTime(q.data.changes.at(-1)!.time)}.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Traffic live (SSE)
// ---------------------------------------------------------------------------

const LIVE_MAX_POINTS = 100;
type LiveStatus = "idle" | "connecting" | "live" | "paused" | "ended" | "error";

/** Kalimat keadaan grafik live (diumumkan sopan lewat role="status"), dengan glyph keluarga status. */
function liveStatusMeta(status: LiveStatus, mode: "live" | "stored" | null): StatusMeta | null {
  switch (status) {
    case "connecting":
      return { label: "Menyambung…", family: "neutral", glyph: "clock" };
    case "live":
      return mode === "live" ? { label: "Berjalan: langsung dari router", family: "success" } : { label: "Berjalan: sampel tersimpan (poller nonaktif)", family: "warning" };
    case "paused":
      return { label: "Dijeda", family: "neutral" };
    case "ended":
      return { label: "Berhenti", family: "neutral" };
    case "error":
      return { label: "Terputus", family: "danger" };
    default:
      return null;
  }
}

export function LiveTrafficChart({ subscriptionId }: { subscriptionId: string }) {
  const [status, setStatus] = useState<LiveStatus>("idle");
  const [points, setPoints] = useState<LiveTrafficPoint[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<"live" | "stored" | null>(null);
  // Lama maksimum dari server (Pengaturan > Poller NOC). Sebelum tersambung belum diketahui: kalimat tanpa angka.
  const [maxMs, setMaxMs] = useState<number | null>(null);
  const maxMsRef = useRef<number | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const source = useRef<EventSource | null>(null);
  const statusId = useId();

  const stop = useCallback(() => {
    source.current?.close();
    source.current = null;
    setDeadline(null);
  }, []);

  const start = useCallback(() => {
    stop();
    setStatus("connecting");
    setNotice(null);
    const es = new EventSource(`/api/noc/subscriptions/${subscriptionId}/traffic/live`, { withCredentials: true });
    source.current = es;
    es.addEventListener("ready", (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { mode: "live" | "stored"; maxDurationMs?: number };
      setMode(d.mode);
      if (d.maxDurationMs && d.maxDurationMs > 0) {
        maxMsRef.current = d.maxDurationMs;
        setMaxMs(d.maxDurationMs);
        setDeadline(Date.now() + d.maxDurationMs);
      }
      setStatus("live");
    });
    es.addEventListener("sample", (e) => {
      const p = JSON.parse((e as MessageEvent).data) as LiveTrafficPoint;
      setPoints((prev) => [...prev.slice(-(LIVE_MAX_POINTS - 1)), p]);
    });
    es.addEventListener("notice", (e) => setNotice((JSON.parse((e as MessageEvent).data) as { message: string }).message));
    es.addEventListener("end", (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { reason: string };
      stop();
      setStatus("ended");
      if (d.reason === "max_duration") {
        const ms = maxMsRef.current;
        setNotice(`Grafik live berhenti otomatis${ms ? ` setelah ${maxMinutesFrom(ms)} menit` : ""}. Tekan Mulai untuk melanjutkan.`);
      }
    });
    // Jangan biarkan EventSource menyambung ulang sendiri (menghabiskan slot aliran di server)
    es.onerror = () => {
      stop();
      setStatus("error");
      setNotice("Koneksi grafik live terputus atau ditolak (batas grafik live per pengguna mungkin tercapai).");
    };
  }, [subscriptionId, stop]);

  useEffect(() => stop, [stop]);
  // Ganti layanan: reset
  useEffect(() => {
    stop();
    setPoints([]);
    setStatus("idle");
    setNotice(null);
  }, [subscriptionId, stop]);

  // Hitung mundur hanya berdetak selama aliran berjalan dan batas waktunya diketahui dari server
  useEffect(() => {
    if (status !== "live" || deadline === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [status, deadline]);

  const chartPoints = useMemo(() => points.map((p) => ({ t: new Date(p.time).getTime(), rx: p.rxBps, tx: p.txBps })), [points]);
  const option = useMemo(() => trafficOption(chartPoints), [chartPoints]);
  const last = points.at(-1);
  const running = status === "live" || status === "connecting";
  const meta = liveStatusMeta(status, mode);
  const maxText = maxMs ? `${maxMinutesFrom(maxMs)} menit` : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {running ? (
          <Button
            variant="outline"
            aria-describedby={statusId}
            onClick={() => {
              stop();
              setStatus("paused");
            }}
          >
            <Pause className="size-4" aria-hidden /> Jeda
          </Button>
        ) : (
          <Button aria-describedby={statusId} onClick={start}>
            <Play className="size-4" aria-hidden /> {status === "paused" ? "Lanjutkan" : "Mulai"}
          </Button>
        )}
        {/* Keadaan diumumkan sopan saat berubah; angka hitung mundur di luar wilayah ini supaya tidak dibacakan tiap detik */}
        <p id={statusId} role="status" className="inline-flex min-h-6 items-center gap-1.5 text-sm text-ink">
          {meta && (
            <>
              <StatusGlyph shape={glyphOf(meta)} className={cn("size-3", FAMILY_CLASSES[meta.family].text)} />
              <span>{meta.label}</span>
            </>
          )}
          {notice && (
            <span className={cn(status === "error" ? "text-danger" : "text-ink-soft")}>
              {meta ? " · " : ""}
              {notice}
            </span>
          )}
        </p>
        {status === "live" && deadline !== null && (
          <span className="text-sm text-ink-muted tabular-nums" aria-live="off">
            Berhenti otomatis dalam {formatCountdown(deadline - now)}
          </span>
        )}
      </div>
      {last && (
        <p className="mb-2 text-sm text-ink tabular-nums" aria-live="off">
          {TRAFFIC_SERIES.rx} {fmtBps(last.rxBps)} · {TRAFFIC_SERIES.tx} {fmtBps(last.txBps)} · {last.online ? "online" : "offline"} · {fmtClock(new Date(last.time).getTime(), true)}
        </p>
      )}
      {points.length === 0 ? (
        <p className="py-8 text-center text-sm text-ink-muted">
          {status === "idle"
            ? `Tekan Mulai untuk melihat traffic secara langsung. Grafik berhenti otomatis${maxText ? ` setelah ${maxText}` : " setelah batas waktu dari server"}.`
            : status === "error"
              ? "Belum ada sampel. Tekan Mulai untuk mencoba lagi."
              : "Menunggu sampel pertama…"}
        </p>
      ) : (
        <Chart
          option={option}
          height={240}
          ariaLabel="Grafik traffic live unduh dan unggah"
          summary={`${summarizeSeries(TRAFFIC_SERIES.rx, chartPoints.map((p) => p.rx), { format: fmtBps })} ${summarizeSeries(TRAFFIC_SERIES.tx, chartPoints.map((p) => p.tx), { format: fmtBps })}`}
          table={trafficTable(chartPoints)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel gabungan
// ---------------------------------------------------------------------------

/**
 * Empat grafik satu layanan. `headingAs`: h2 di tab Jaringan profil (langsung di bawah h1), h3 di menu NOC
 * (di bawah judul panel h2).
 */
export function SubscriptionNocPanel({ subscriptionId, headingAs = "h2" }: { subscriptionId: string; headingAs?: HeadingTag }) {
  const [hours, setHours] = useState<number>(24);
  const rangeId = `range-${subscriptionId}`;
  const section = (title: string, body: ReactNode) => (
    <Card>
      <CardHeader>
        <CardTitle as={headingAs}>{title}</CardTitle>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="text-sm font-medium text-ink" htmlFor={rangeId}>
          Rentang
        </label>
        <Select id={rangeId} className="w-36" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {RANGE_OPTIONS.map((r) => (
            <option key={r.hours} value={r.hours}>
              {r.label}
            </option>
          ))}
        </Select>
      </div>
      {section("Status ONU", <StateTimeline subscriptionId={subscriptionId} hours={hours} />)}
      {section("Redaman optik", <OpticalChart subscriptionId={subscriptionId} hours={hours} />)}
      {section("Traffic", <TrafficChart subscriptionId={subscriptionId} hours={hours} />)}
      {section("Traffic live", <LiveTrafficChart subscriptionId={subscriptionId} />)}
    </div>
  );
}
