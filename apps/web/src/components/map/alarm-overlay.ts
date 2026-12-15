/**
 * Status alarm NOC di peta jaringan: properti `alarmSeverity` / `alarmTitle` ditambahkan ke fitur ODP, RK, OLT dan rumah
 * pelanggan dari GET /api/alarms/map, lalu layer peta memakai ekspresi data-driven (merah = mayor/kritis, oranye = minor/info).
 * Data hanya tersedia untuk role NOC/admin (API menjawab 403 untuk role lain: peta tampil seperti biasa tanpa alarm).
 */
import type { ExpressionSpecification } from "maplibre-gl";
import { ALARM_SEVERITY_RANK, type AlarmSeverity } from "@omvi/core";
import type { AlarmMapState, MapAlarm } from "../../routes/alarms/api";
import type { FeatureCollection } from "../../lib/types";
import { popupRow } from "./maplibre";

export const ALARM_COLORS = { severe: "#e11d48", minor: "#f97316" };

type MapExpr = ExpressionSpecification;

/** Ekspresi MapLibre: warna alarm bila fitur punya alarmSeverity, selain itu `fallback`. */
export function withAlarmColor(fallback: unknown, alarmColors: { severe: string; minor: string } = ALARM_COLORS): MapExpr {
  return ["case", ["has", "alarmSeverity"], ["match", ["get", "alarmSeverity"], ["critical", "major"], alarmColors.severe, alarmColors.minor], fallback] as MapExpr;
}

/** Ekspresi MapLibre: nilai `alarm` bila fitur punya alarmSeverity, selain itu `normal`. */
export function whenAlarm(alarm: unknown, normal: unknown): MapExpr {
  return ["case", ["has", "alarmSeverity"], alarm, normal] as MapExpr;
}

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

/** Baris popup "Alarm" (judul alarm, di-escape). */
export function alarmPopupRow(p: Record<string, unknown>): string {
  return typeof p.alarmTitle === "string" ? popupRow("Alarm", p.alarmTitle) : "";
}

export const hasAlarms = (state: AlarmMapState | undefined): boolean =>
  !!state && state.odps.length + state.rks.length + state.olts.length + state.subscriptions.length > 0;

export type { AlarmSeverity };
