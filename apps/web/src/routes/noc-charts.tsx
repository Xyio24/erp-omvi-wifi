/**
 * Grafik NOC per layanan: redaman optik (dengan pita ambang & baseline), traffic, linimasa status ONU,
 * dan traffic live (SSE). Dipakai tab "Jaringan" di profil pelanggan dan tabel "ONU bermasalah" di menu NOC.
 */
import { ONU_STATE_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chart } from "../components/chart/chart";
import { AXIS_LINE, CHART_COLORS, fmtBps, fmtClock, fmtDayTime, fmtNumber, SPLIT_LINE } from "../components/chart/theme";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, ErrorBlock, LoadingBlock, Select } from "../components/ui";
import { nocOpticalQuery, nocStateQuery, nocTrafficQuery } from "../lib/queries";
import type { LiveTrafficPoint, OnuStateKey, OpticalHistory } from "../lib/types";
import { formatDateTime } from "../lib/utils";

export const RANGE_OPTIONS = [
  { hours: 6, label: "6 jam" },
  { hours: 24, label: "24 jam" },
  { hours: 24 * 7, label: "7 hari" },
  { hours: 24 * 30, label: "30 hari" },
] as const;

const STATE_COLOR: Record<OnuStateKey, string> = {
  working: "#16a34a",
  los: "#dc2626",
  dying_gasp: "#f59e0b",
  offline: "#94a3b8",
  sync_mib: "#3b82f6",
  logging: "#3b82f6",
  auth_failed: "#9333ea",
  unknown: "#cbd5e1",
};
const stateLabel = (s: string) => ONU_STATE_LABELS[s as OnuStateKey] ?? s;

// ---------------------------------------------------------------------------
// Redaman optik
// ---------------------------------------------------------------------------

/** Opsi grafik redaman: seri RX/TX ONU & RX OLT, pita ambang (kritis/peringatan/terlalu kuat) dan garis baseline. */
export function opticalOption(data: OpticalHistory) {
  const t = data.thresholds;
  const pairs = (pick: (p: OpticalHistory["points"][number]) => number | null) =>
    data.points.flatMap((p) => {
      const v = pick(p);
      return v === null ? [] : [[new Date(p.time).getTime(), v] as [number, number]];
    });
  const rx = pairs((p) => p.onuRxDbm);
  const tx = pairs((p) => p.onuTxDbm);
  const olt = pairs((p) => p.oltRxDbm);
  const values = [...rx, ...tx, ...olt].map((x) => x[1]);
  if (data.baselineOnuRxDbm !== null) values.push(data.baselineOnuRxDbm);
  const min = Math.floor(Math.min(t.rxCritDbm - 2, ...values));
  const max = Math.ceil(Math.max(t.rxHighDbm + 2, ...values));
  const band = (from: number, to: number, color: string) => [{ yAxis: from, itemStyle: { color } }, { yAxis: to }];
  return {
    legend: { data: ["RX ONU", "TX ONU", "RX OLT"] },
    tooltip: {
      valueFormatter: (v: number) => `${fmtNumber(v)} dBm`,
      formatter: (params: Array<{ axisValue: number; marker: string; seriesName: string; value: [number, number] }>) =>
        `${fmtDayTime(params[0]!.axisValue)}<br/>${params.map((p) => `${p.marker} ${p.seriesName}: ${fmtNumber(p.value[1])} dBm`).join("<br/>")}`,
    },
    xAxis: { type: "time", axisLine: AXIS_LINE, axisLabel: { formatter: (v: number) => fmtDayTime(v), hideOverlap: true }, min: new Date(data.from).getTime(), max: new Date(data.to).getTime() },
    yAxis: { type: "value", min, max, axisLabel: { formatter: (v: number) => `${v}` }, name: "dBm", nameTextStyle: { align: "left" }, splitLine: SPLIT_LINE },
    series: [
      {
        name: "RX ONU",
        type: "line",
        showSymbol: rx.length < 40,
        symbolSize: 5,
        lineStyle: { width: 2 },
        data: rx,
        markArea: {
          silent: true,
          data: [band(min, t.rxCritDbm, "rgba(220,60,61,0.10)"), band(t.rxCritDbm, t.rxWarnDbm, "rgba(251,179,21,0.14)"), band(t.rxHighDbm, max, "rgba(220,60,61,0.10)")],
        },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { type: "dashed", color: CHART_COLORS.textSecondary, width: 1 },
          label: { formatter: "{b}", position: "insideEndTop", color: CHART_COLORS.textSecondary },
          data: data.baselineOnuRxDbm !== null ? [{ yAxis: data.baselineOnuRxDbm, name: "Baseline instalasi" }] : [],
        },
      },
      { name: "TX ONU", type: "line", showSymbol: false, lineStyle: { width: 1.5 }, data: tx },
      { name: "RX OLT", type: "line", showSymbol: false, lineStyle: { width: 1.5 }, data: olt },
    ],
  };
}

export function OpticalChart({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocOpticalQuery(subscriptionId, hours));
  const option = useMemo(() => (q.data ? opticalOption(q.data) : null), [q.data]);
  if (q.isPending) return <LoadingBlock label="Memuat redaman…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const empty = q.data.points.length === 0;
  return (
    <div>
      {empty ? (
        <p className="py-10 text-center text-sm text-slate-500">Belum ada data redaman pada rentang ini.</p>
      ) : (
        <Chart option={option!} height={280} ariaLabel="Grafik redaman optik ONU dan OLT (dBm)" />
      )}
      <p className="mt-2 text-xs text-slate-500">
        Pita merah: di bawah {fmtNumber(q.data.thresholds.rxCritDbm)} dBm (kritis) atau di atas {fmtNumber(q.data.thresholds.rxHighDbm)} dBm (terlalu kuat); pita kuning: di bawah{" "}
        {fmtNumber(q.data.thresholds.rxWarnDbm)} dBm (peringatan).
        {q.data.baselineOnuRxDbm !== null && <> Garis putus-putus: baseline instalasi {fmtNumber(q.data.baselineOnuRxDbm)} dBm.</>}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Traffic
// ---------------------------------------------------------------------------

export function trafficOption(points: Array<{ t: number; rx: number | null; tx: number | null }>, range?: { from: number; to: number }) {
  const series = (pick: (p: { rx: number | null; tx: number | null }) => number | null) =>
    points.map((p) => [p.t, pick(p)] as [number, number | null]);
  return {
    legend: { data: ["Download", "Upload"] },
    tooltip: {
      formatter: (params: Array<{ axisValue: number; marker: string; seriesName: string; value: [number, number | null] }>) =>
        `${fmtDayTime(params[0]!.axisValue)}<br/>${params.map((p) => `${p.marker} ${p.seriesName}: ${fmtBps(p.value[1])}`).join("<br/>")}`,
    },
    xAxis: { type: "time", axisLine: AXIS_LINE, axisLabel: { formatter: (v: number) => fmtDayTime(v), hideOverlap: true }, ...(range ? { min: range.from, max: range.to } : {}) },
    yAxis: { type: "value", min: 0, axisLabel: { formatter: (v: number) => fmtBps(v) }, splitLine: SPLIT_LINE },
    series: [
      { name: "Download", type: "line", showSymbol: false, lineStyle: { width: 2 }, areaStyle: { opacity: 0.08 }, data: series((p) => p.rx) },
      { name: "Upload", type: "line", showSymbol: false, lineStyle: { width: 1.5 }, data: series((p) => p.tx) },
    ],
  };
}

export function TrafficChart({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocTrafficQuery(subscriptionId, hours));
  const option = useMemo(
    () =>
      q.data
        ? trafficOption(
            q.data.points.map((p) => ({ t: new Date(p.time).getTime(), rx: p.rxBps, tx: p.txBps })),
            { from: new Date(q.data.from).getTime(), to: new Date(q.data.to).getTime() },
          )
        : null,
    [q.data],
  );
  if (q.isPending) return <LoadingBlock label="Memuat traffic…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.points.length === 0) return <p className="py-10 text-center text-sm text-slate-500">Belum ada data traffic pada rentang ini.</p>;
  return (
    <div>
      <Chart option={option!} height={260} ariaLabel="Grafik traffic download dan upload (bps)" />
      <p className="mt-2 text-xs text-slate-500">
        Download = ke pelanggan, upload = dari pelanggan. {q.data.resolution === "raw" ? "Data mentah per siklus poller." : "Rata-rata per jam."}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Linimasa status ONU
// ---------------------------------------------------------------------------

export interface StateSegment {
  state: OnuStateKey;
  from: number;
  to: number;
}

/** Ubah titik perubahan status menjadi segmen berurutan yang menutup [from, to]. */
export function stateSegments(changes: Array<{ time: string; state: OnuStateKey }>, from: number, to: number): StateSegment[] {
  const out: StateSegment[] = [];
  changes.forEach((c, i) => {
    const start = Math.max(new Date(c.time).getTime(), from);
    const end = Math.min(i + 1 < changes.length ? new Date(changes[i + 1]!.time).getTime() : to, to);
    if (end > start) out.push({ state: c.state, from: start, to: end });
  });
  return out;
}

export function StateTimeline({ subscriptionId, hours }: { subscriptionId: string; hours: number }) {
  const q = useQuery(nocStateQuery(subscriptionId, hours));
  if (q.isPending) return <LoadingBlock label="Memuat status ONU…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const from = new Date(q.data.from).getTime();
  const to = new Date(q.data.to).getTime();
  const segments = stateSegments(q.data.changes, from, to);
  if (segments.length === 0) return <p className="py-6 text-center text-sm text-slate-500">Belum ada data status ONU pada rentang ini.</p>;
  const present = [...new Set(segments.map((s) => s.state))];
  return (
    <div>
      <div className="flex h-6 w-full overflow-hidden rounded-md bg-slate-100" role="img" aria-label="Linimasa status ONU">
        {segments.map((s) => (
          <div
            key={`${s.state}-${s.from}`}
            style={{ width: `${((s.to - s.from) / (to - from)) * 100}%`, backgroundColor: STATE_COLOR[s.state] ?? "#cbd5e1" }}
            title={`${stateLabel(s.state)} · ${fmtDayTime(s.from)} – ${fmtDayTime(s.to)}`}
            className="border-r border-white last:border-r-0"
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-slate-500">
        <span>{fmtDayTime(from)}</span>
        <span>{fmtDayTime(to)}</span>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {present.map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-sm" style={{ backgroundColor: STATE_COLOR[s] ?? "#cbd5e1" }} />
            {stateLabel(s)}
          </li>
        ))}
      </ul>
      {q.data.changes.length > 1 && (
        <p className="mt-2 text-xs text-slate-500">
          {q.data.changes.length - 1} perubahan status; terakhir {stateLabel(q.data.latest?.state ?? "unknown")} sejak {formatDateTime(q.data.changes.at(-1)!.time)}.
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

export function LiveTrafficChart({ subscriptionId }: { subscriptionId: string }) {
  const [status, setStatus] = useState<LiveStatus>("idle");
  const [points, setPoints] = useState<LiveTrafficPoint[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<"live" | "stored" | null>(null);
  // Lama maksimum dari server (Pengaturan > Poller NOC); sebelum tersambung dipakai bawaan 5 menit
  const [maxMinutes, setMaxMinutes] = useState(5);
  const source = useRef<EventSource | null>(null);

  const stop = useCallback(() => {
    source.current?.close();
    source.current = null;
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
      if (d.maxDurationMs) setMaxMinutes(Math.max(1, Math.round(d.maxDurationMs / 60_000)));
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
      if (d.reason === "max_duration") setNotice(`Grafik live berhenti otomatis setelah ${maxMinutes} menit. Tekan Mulai untuk melanjutkan.`);
    });
    // Jangan biarkan EventSource menyambung ulang sendiri (menghabiskan slot aliran di server)
    es.onerror = () => {
      stop();
      setStatus("error");
      setNotice("Koneksi grafik live terputus atau ditolak (batas grafik live per pengguna mungkin tercapai).");
    };
  }, [subscriptionId, stop, maxMinutes]);

  useEffect(() => stop, [stop]);
  // Ganti layanan: reset
  useEffect(() => {
    stop();
    setPoints([]);
    setStatus("idle");
    setNotice(null);
  }, [subscriptionId, stop]);

  const option = useMemo(
    () => trafficOption(points.map((p) => ({ t: new Date(p.time).getTime(), rx: p.rxBps, tx: p.txBps }))),
    [points],
  );
  const last = points.at(-1);
  const running = status === "live" || status === "connecting";

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {running ? (
          <Button size="sm" variant="outline" onClick={() => { stop(); setStatus("paused"); }}>
            <Pause className="size-4" /> Jeda
          </Button>
        ) : (
          <Button size="sm" onClick={start}>
            <Play className="size-4" /> {status === "paused" ? "Lanjutkan" : "Mulai"}
          </Button>
        )}
        {status === "live" && (
          <Badge tone={mode === "live" ? "green" : "amber"}>{mode === "live" ? "Langsung dari router" : "Sampel tersimpan (poller nonaktif)"}</Badge>
        )}
        {status === "connecting" && <Badge tone="blue">Menyambung…</Badge>}
        {status === "paused" && <Badge tone="slate">Dijeda</Badge>}
        {last && (
          <span className="text-sm tabular-nums text-slate-700" aria-live="off">
            ↓ {fmtBps(last.rxBps)} · ↑ {fmtBps(last.txBps)} · {last.online ? "online" : "offline"} · {fmtClock(new Date(last.time).getTime(), true)}
          </span>
        )}
      </div>
      {notice && <p className="mb-2 text-xs text-amber-700">{notice}</p>}
      {points.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">
          {status === "idle" ? `Tekan Mulai untuk melihat traffic secara langsung (berhenti otomatis setelah ${maxMinutes} menit).` : "Menunggu sampel pertama…"}
        </p>
      ) : (
        <Chart option={option} height={240} ariaLabel="Grafik traffic live download dan upload" />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel gabungan
// ---------------------------------------------------------------------------

export function SubscriptionNocPanel({ subscriptionId }: { subscriptionId: string }) {
  const [hours, setHours] = useState<number>(24);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end gap-2">
        <label className="text-sm text-slate-500" htmlFor={`range-${subscriptionId}`}>
          Rentang
        </label>
        <Select id={`range-${subscriptionId}`} className="w-32" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {RANGE_OPTIONS.map((r) => (
            <option key={r.hours} value={r.hours}>
              {r.label}
            </option>
          ))}
        </Select>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Status ONU</CardTitle>
        </CardHeader>
        <CardContent>
          <StateTimeline subscriptionId={subscriptionId} hours={hours} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Redaman optik</CardTitle>
        </CardHeader>
        <CardContent>
          <OpticalChart subscriptionId={subscriptionId} hours={hours} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Traffic</CardTitle>
        </CardHeader>
        <CardContent>
          <TrafficChart subscriptionId={subscriptionId} hours={hours} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Traffic live</CardTitle>
        </CardHeader>
        <CardContent>
          <LiveTrafficChart subscriptionId={subscriptionId} />
        </CardContent>
      </Card>
    </div>
  );
}
