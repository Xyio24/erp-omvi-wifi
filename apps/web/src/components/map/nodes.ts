/** Titik OLT/RK/ODP dari GeoJSON peta, untuk patokan & penempelan (snap) ujung kabel. */
import type { CableNodeType, SnapNode } from "@omvi/core";
import type { FeatureCollection } from "../../lib/types";

export const NODE_TYPE_LABEL: Record<CableNodeType, string> = { olt: "OLT", rk: "RK", odp: "ODP" };

export function snapNodesFromFeatures(fc: FeatureCollection | undefined): SnapNode[] {
  const out: SnapNode[] = [];
  for (const f of fc?.features ?? []) {
    const kind = f.properties.kind;
    if ((kind !== "olt" && kind !== "rk" && kind !== "odp") || f.geometry.type !== "Point") continue;
    const [lng, lat] = f.geometry.coordinates as [number, number];
    const label = kind === "olt" ? f.properties.name : f.properties.code;
    out.push({ type: kind, id: String(f.properties.id), label: String(label ?? NODE_TYPE_LABEL[kind]), location: { lat, lng } });
  }
  return out;
}

/** Ujung kabel yang tidak menempel ke OLT/RK/ODP. */
export const LOOSE_END = "ujung lepas";

/** "RK TSTM 1.1.1.1" (label sudah berisi kode; OLT memakai nama); ujung tanpa titik = "ujung lepas". */
export function nodeText(n: { type: CableNodeType; label: string } | null | undefined): string {
  return n ? `${NODE_TYPE_LABEL[n.type]} ${n.label}` : LOOSE_END;
}
