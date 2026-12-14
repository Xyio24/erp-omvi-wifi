/** Query database poller: pemetaan ONU/PPPoE -> layanan dan insert time-series secara batch. */
import { and, inArray, isNotNull, ne, type Db } from "@omvi/db";
import { onuOptical, onuStateSamples, subscriptions, trafficSamples } from "@omvi/db/schema";
import type { PonPortRef } from "./devices";
import { onuKey, type OnuMapping, type OnuOpticalRow, type OnuStateRow } from "./snmp/olt";
import type { TrafficRow, TrafficSubscription } from "./traffic";

/** Baris per INSERT (parameter PostgreSQL maks. 65535). */
const BATCH = 1000;

async function insertBatched<T>(rows: readonly T[], insert: (chunk: T[]) => Promise<unknown>): Promise<number> {
  for (let i = 0; i < rows.length; i += BATCH) await insert(rows.slice(i, i + BATCH));
  return rows.length;
}

/** (pon_port_id, onu_index) -> id layanan yang belum berhenti, untuk PON milik satu OLT. */
export async function loadOnuMapping(db: Db, ponPorts: readonly PonPortRef[]): Promise<OnuMapping> {
  const map = new Map<string, string>();
  if (ponPorts.length === 0) return map;
  const rows = await db
    .select({ id: subscriptions.id, ponPortId: subscriptions.ponPortId, onuIndex: subscriptions.onuIndex })
    .from(subscriptions)
    .where(
      and(
        inArray(
          subscriptions.ponPortId,
          ponPorts.map((p) => p.id),
        ),
        isNotNull(subscriptions.onuIndex),
        ne(subscriptions.status, "terminated"),
      ),
    );
  for (const r of rows) if (r.ponPortId && r.onuIndex !== null) map.set(onuKey(r.ponPortId, r.onuIndex), r.id);
  return map;
}

/** Layanan yang belum berhenti beserta username PPPoE (untuk traffic). */
export async function loadTrafficSubscriptions(db: Db): Promise<TrafficSubscription[]> {
  return db
    .select({ id: subscriptions.id, pppoeUsername: subscriptions.pppoeUsername, status: subscriptions.status })
    .from(subscriptions)
    .where(ne(subscriptions.status, "terminated"));
}

export function insertStateRows(db: Db, rows: readonly OnuStateRow[]): Promise<number> {
  return insertBatched(rows, (chunk) => db.insert(onuStateSamples).values(chunk));
}

export function insertOpticalRows(db: Db, rows: readonly OnuOpticalRow[]): Promise<number> {
  return insertBatched(rows, (chunk) => db.insert(onuOptical).values(chunk));
}

export function insertTrafficRows(db: Db, rows: readonly TrafficRow[]): Promise<number> {
  return insertBatched(rows, (chunk) => db.insert(trafficSamples).values(chunk));
}
