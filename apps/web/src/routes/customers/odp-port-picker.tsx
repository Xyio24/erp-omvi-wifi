/**
 * Pemilih port ODP bertahap: area -> ODP yang masih punya port kosong -> port kosong.
 * Memakai endpoint topologi yang sudah ada (daftar area, pohon area, ODP terdekat).
 */
import { parseTopologyCode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { useMemo } from "react";
import { Field, Select, Spinner } from "../../components/ui";
import { areasQuery, areaTreeQuery, nearestOdpsQuery } from "../../lib/queries";
import type { LatLng, TreeOdp } from "../../lib/types";
import { cn } from "../../lib/utils";
import { STATUS_LABELS } from "./shared";

export interface PortSelection {
  areaId: string;
  odpId: string;
  odpPortId: string;
}

export const emptyPortSelection = (): PortSelection => ({ areaId: "", odpId: "", odpPortId: "" });

const freeCount = (odp: TreeOdp) => odp.ports.filter((p) => !p.subscription).length;

export function OdpPortPicker({
  value,
  onChange,
  location,
  currentPortId,
}: {
  value: PortSelection;
  onChange: (v: PortSelection) => void;
  /** Titik rumah: untuk saran ODP terdekat. */
  location?: LatLng | null;
  /** Port yang sedang dipakai layanan ini (saat pindah port). */
  currentPortId?: string | null;
}) {
  const areas = useQuery(areasQuery);
  const tree = useQuery({ ...areaTreeQuery(value.areaId), enabled: Boolean(value.areaId) });
  const nearest = useQuery({ ...nearestOdpsQuery(location?.lat ?? 0, location?.lng ?? 0), enabled: Boolean(location) });

  const odps = useMemo(
    () => (tree.data?.rks ?? []).flatMap((rk) => rk.ports.flatMap((p) => (p.odp && p.odp.status === "active" ? [p.odp] : []))),
    [tree.data],
  );
  const odp = odps.find((o) => o.id === value.odpId);

  /** Area dari kode ODP ("TSTM 1.3.7.1.3" -> singkatan TSTM). */
  function areaIdOf(odpCode: string): string | null {
    try {
      const short = parseTopologyCode(odpCode).areaShort;
      return areas.data?.find((a) => a.shortCode === short)?.id ?? null;
    } catch {
      return null;
    }
  }

  return (
    <div className="space-y-3">
      {location && (nearest.data?.length ?? 0) > 0 && (
        <div className="rounded-lg bg-slate-50 px-3 py-2">
          <p className="mb-1.5 text-xs font-medium text-slate-600">ODP terdekat dari titik rumah (masih ada port kosong)</p>
          <div className="flex flex-wrap gap-1.5">
            {nearest.data!.map((n) => {
              const areaId = areaIdOf(n.code);
              return (
                <button
                  key={n.id}
                  type="button"
                  disabled={!areaId}
                  onClick={() => areaId && onChange({ areaId, odpId: n.id, odpPortId: "" })}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors disabled:opacity-50",
                    value.odpId === n.id ? "border-brand-600 bg-brand-50 text-brand-800" : "border-slate-200 bg-white hover:border-brand-400",
                  )}
                >
                  <LocateFixed className="size-3 text-slate-400" />
                  <span className="font-mono">{n.code}</span>
                  <span className={cn("tabular-nums", n.distanceM > 250 ? "text-amber-700" : "text-slate-500")}>
                    · {n.distanceM} m · {n.freeCount} kosong
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Area">
          {(id) => (
            <Select id={id} value={value.areaId} onChange={(e) => onChange({ areaId: e.target.value, odpId: "", odpPortId: "" })}>
              <option value="">— pilih area —</option>
              {(areas.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.portCode ?? a.shortCode})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="ODP" hint={value.areaId && tree.isSuccess && odps.length === 0 ? "Belum ada ODP aktif di area ini" : undefined}>
          {(id) => (
            <Select
              id={id}
              value={value.odpId}
              disabled={!value.areaId || tree.isPending}
              onChange={(e) => onChange({ ...value, odpId: e.target.value, odpPortId: "" })}
            >
              <option value="">{tree.isFetching ? "Memuat…" : "— pilih ODP —"}</option>
              {odps.map((o) => {
                const free = freeCount(o);
                return (
                  <option key={o.id} value={o.id} disabled={free === 0 && !o.ports.some((p) => p.id === currentPortId)}>
                    {o.code} · {free === 0 ? "penuh" : `${free} port kosong`}
                  </option>
                );
              })}
            </Select>
          )}
        </Field>
      </div>

      {value.odpId && !odp && tree.isFetching && <Spinner />}
      {odp && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Port {odp.code}</p>
          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
            {odp.ports.map((p) => {
              const s = p.subscription;
              const isCurrent = p.id === currentPortId;
              const selected = p.id === value.odpPortId;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={Boolean(s)}
                  onClick={() => onChange({ ...value, odpPortId: p.id })}
                  title={s ? `${s.customerCode} · ${s.customerName} · ${STATUS_LABELS[s.status]}` : `Port ${p.portNo} kosong`}
                  aria-pressed={selected}
                  className={cn(
                    "flex h-12 flex-col items-center justify-center rounded-md border text-xs leading-tight transition-colors",
                    selected && "border-brand-700 bg-brand-700 text-white",
                    !selected && !s && "border-dashed border-slate-300 bg-white text-slate-700 hover:border-brand-500 hover:bg-brand-50",
                    s && "cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400",
                    isCurrent && "ring-2 ring-amber-400",
                  )}
                >
                  <span className="text-sm font-semibold">{p.portNo}</span>
                  <span className="font-mono text-[10px]">{isCurrent ? "saat ini" : s ? s.customerCode : "kosong"}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
