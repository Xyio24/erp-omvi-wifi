/**
 * Hop "Jalur serat" untuk detail alarm (rencana bagian 4). Hanya data nyata (R-17): induk alarm (kalau ada)
 * lalu lingkup alarm ini, masing-masing dengan label dari topologi. Lingkup tanpa label dilewati, dan
 * lingkup "system" tidak punya posisi di jalur serat.
 */
import type { AlarmScopeType } from "@omvi/core";
import type { FiberHop } from "../../components/ui/fiber-path";

/** Label tingkat memakai istilah topologi OMVI (PON, RK 1:8, ODP 1:8). */
const HOP_LABEL: Record<Exclude<AlarmScopeType, "system">, string> = {
  router: "Router",
  olt: "OLT",
  pon: "PON",
  rk: "RK 1:8",
  odp: "ODP 1:8",
  subscription: "ONU",
};

interface HopSource {
  scopeType: AlarmScopeType;
  scopeLabel: string | null;
}

export function alarmFiberHops(alarm: HopSource, parent?: HopSource | null): FiberHop[] {
  const hops: FiberHop[] = [];
  for (const s of [parent, alarm]) {
    if (!s || s.scopeType === "system" || !s.scopeLabel) continue;
    hops.push({ label: HOP_LABEL[s.scopeType], value: s.scopeLabel });
  }
  return hops;
}
