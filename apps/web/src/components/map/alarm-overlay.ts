/**
 * Status alarm NOC di peta jaringan: properti `alarmSeverity` / `alarmTitle` ditambahkan ke fitur ODP, RK, OLT dan rumah
 * pelanggan dari GET /api/alarms/map. Alarm digambar di layer simbol TERPISAH (lencana kecil di kanan atas penanda,
 * rencana 2.5): warna dan bentuk dasar penanda (status layanan, kapasitas ODP) tidak pernah diganti oleh alarm.
 * Data hanya tersedia untuk role NOC/admin (role lain tidak memanggil API; peta tampil tanpa alarm).
 */
import { ALARM_SEVERITY_RANK, type AlarmSeverity } from "@omvi/core";
import type { AlarmMapState, MapAlarm } from "../../routes/alarms/api";
import { ALARM_SEVERITY, resolveStatus } from "../../lib/status";
import type { FeatureCollection } from "../../lib/types";
import { popupRow } from "./map-shared";

const worse = (a: MapAlarm | undefined, b: MapAlarm) => (!a || ALARM_SEVERITY_RANK[b.severity] > ALARM_SEVERITY_RANK[a.severity] ? b : a);

/** Salinan data peta dengan properti alarm pada fitur yang punya alarm terbuka. Tanpa data alarm: data asli dikembalikan. */
export function applyAlarmState(data: FeatureCollection, state: AlarmMapState | undefined): FeatureCollection {
  if (!state) return data;
  const byKind = {
    odp: new Map(state.odps.map((a) => [a.scopeId, a])),
    rk: new Map(state.rks.map((a) => [a.scopeId, a])),
    olt: new Map(state.olts.map((a) => [a.scopeId, a])),
    customer: new Map<string, MapAlarm>(),
  };
  for (const s of state.subscriptions) if (s.customerId) byKind.customer.set(s.customerId, worse(byKind.customer.get(s.customerId), s));
  if (byKind.odp.size + byKind.rk.size + byKind.olt.size + byKind.customer.size === 0) return data;
  return {
    ...data,
    features: data.features.map((f) => {
      const kind = f.properties.kind as keyof typeof byKind;
      const alarm = byKind[kind]?.get(String(f.properties.id));
      return alarm ? { ...f, properties: { ...f.properties, alarmSeverity: alarm.severity, alarmTitle: alarm.title } } : f;
    }),
  };
}

/** Baris popup "Alarm" (keparahan + judul alarm, di-escape). */
export function alarmPopupRow(p: Record<string, unknown>): string {
  if (typeof p.alarmTitle !== "string") return "";
  const severity = resolveStatus(ALARM_SEVERITY, typeof p.alarmSeverity === "string" ? p.alarmSeverity : null).label;
  return popupRow("Alarm", `${severity}: ${p.alarmTitle}`);
}

export const hasAlarms = (state: AlarmMapState | undefined): boolean =>
  !!state && state.odps.length + state.rks.length + state.olts.length + state.subscriptions.length > 0;

/** Apakah fitur punya alarm berat (mayor/kritis): hop di jalur serat popup ditandai bahaya. */
export const isSevereAlarm = (p: Record<string, unknown>): boolean => p.alarmSeverity === "critical" || p.alarmSeverity === "major";

export type { AlarmSeverity };
