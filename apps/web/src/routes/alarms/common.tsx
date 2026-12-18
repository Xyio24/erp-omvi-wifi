/** Potongan UI alarm yang dipakai bersama: tag tingkat, keadaan alarm, jenis, durasi berjalan, dan lencana navigasi. */
import { ALARM_SEVERITY_LABELS, ALARM_TYPE_LABELS, formatAlarmDuration, type AlarmSeverity, type AlarmType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { CountBadge, StatusTag } from "../../components/ui";
import { cn } from "../../lib/cn";
import { ALARM_SEVERITY, ALARM_STATE } from "../../lib/status";
import { alarmCountQuery } from "./api";

/**
 * Tag tingkat alarm (Q2): info dan minor peringatan (tint kuning, segitiga), mayor bahaya sebagai tint merah,
 * kritis bahaya sebagai tag merah PADAT (satu-satunya tag padat selain penghitung), supaya kritis terbaca lebih
 * keras daripada mayor tanpa bergantung pada warna saja (label tetap tertulis).
 */
export function SeverityBadge({ severity, size = "sm" }: { severity: AlarmSeverity; size?: "sm" | "md" }) {
  const meta = ALARM_SEVERITY[severity] ?? { label: ALARM_SEVERITY_LABELS[severity] ?? severity, family: "neutral" as const };
  return <StatusTag meta={{ ...meta, label: ALARM_SEVERITY_LABELS[severity] ?? meta.label }} solid={severity === "critical"} size={size} />;
}

/** Keadaan alarm: aktif (bahaya), sudah di-ack (netral), pulih (sukses). */
export function AlarmStateTag({ clearedAt, ackAt, label }: { clearedAt: string | null; ackAt: string | null; label?: string }) {
  const key = clearedAt ? "cleared" : ackAt ? "acked" : "active";
  return <StatusTag meta={ALARM_STATE[key]!} label={label} />;
}

/** Jenis alarm bukan status: ditulis sebagai teks biasa (R-09: tag hanya untuk status nyata). */
export function AlarmTypeBadge({ type, className }: { type: AlarmType; className?: string }) {
  return <span className={cn("text-xs font-medium text-ink-soft", className)}>{ALARM_TYPE_LABELS[type]}</span>;
}

/** Waktu sekarang yang diperbarui berkala supaya durasi alarm berjalan terus tanpa menunggu polling. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Durasi alarm: sejak mulai sampai sekarang (aktif) atau sampai pulih (riwayat). */
export function AlarmDuration({ startedAt, clearedAt, now }: { startedAt: string; clearedAt: string | null; now: number }) {
  const end = clearedAt ? new Date(clearedAt).getTime() : now;
  return <span className="tabular-nums">{formatAlarmDuration(Math.max(0, end - new Date(startedAt).getTime()))}</span>;
}

/**
 * Lencana jumlah alarm akar terbuka di menu samping (tersembunyi bila 0 atau pengguna tidak berhak: API menjawab 403).
 * Merah padat bila ada alarm mayor/kritis, netral bila tidak. `descriptionId`: rincian ("2 belum di-ack") untuk
 * aria-describedby tautan menu, supaya nama tautan tetap "Alarm N".
 */
export function AlarmNavBadge({ descriptionId }: { descriptionId?: string } = {}) {
  const q = useQuery(alarmCountQuery);
  const open = q.data?.open ?? 0;
  const description = q.data && open ? `${open} alarm terbuka, ${q.data.unacked} belum di-ack` : "";
  const hidden = descriptionId ? (
    <span id={descriptionId} hidden>
      {description}
    </span>
  ) : null;
  if (!q.data || !open) return hidden;
  const hot = q.data.bySeverity.critical + q.data.bySeverity.major > 0;
  return (
    <>
      <CountBadge count={open} tone={hot ? "alert" : "neutral"} />
      {hidden}
    </>
  );
}
