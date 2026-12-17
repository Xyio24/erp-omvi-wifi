/** Potongan UI alarm yang dipakai bersama: lencana tingkat, durasi berjalan, dan lencana navigasi. */
import { ALARM_SEVERITY_LABELS, ALARM_TYPE_LABELS, formatAlarmDuration, type AlarmSeverity, type AlarmType } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Badge, CountBadge } from "../../components/ui";
import { alarmCountQuery, SEVERITY_TONE } from "./api";

export function SeverityBadge({ severity }: { severity: AlarmSeverity }) {
  return <Badge tone={SEVERITY_TONE[severity]}>{ALARM_SEVERITY_LABELS[severity]}</Badge>;
}

export function AlarmTypeBadge({ type }: { type: AlarmType }) {
  return <Badge tone="slate">{ALARM_TYPE_LABELS[type]}</Badge>;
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
