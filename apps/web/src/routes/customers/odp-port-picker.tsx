/**
 * Pemilih port ODP bertahap: area -> ODP yang masih punya port kosong -> port kosong.
 * Memakai endpoint topologi yang sudah ada (daftar area, pohon area, ODP terdekat).
 *
 * Grid port mengikuti strip port 1:8 (rencana bagian 4): sel 44px+ dengan nomor terlihat; kosong = putih bertepi
 * outline-strong, terpakai = mark-neutral dengan teks putih (10,31:1), dipilih = primary-strong dengan teks putih
 * (4,70:1), port milik layanan ini = cincin 2px primary (gestur aksen "di sini"). Nama aksesibel sel kosong tetap
 * "<n> kosong" (E2E 02).
 * Penghuni port ditulis sebagai teks di bawah grid, bukan title.
 */
import { parseTopologyCode } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { useMemo } from "react";
import { Field, LoadingState, portStripText, QuerySelect, Select, StatusGlyph } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { areasQuery, areaTreeQuery, nearestOdpsQuery } from "../../lib/queries";
import type { LatLng, TreeOdp } from "../../lib/types";
import { cn, formatNumber } from "../../lib/utils";
import { STATUS_LABELS } from "./shared";

export interface PortSelection {
  areaId: string;
  odpId: string;
  odpPortId: string;
}

export const emptyPortSelection = (): PortSelection => ({ areaId: "", odpId: "", odpPortId: "" });

const freeCount = (odp: TreeOdp) => odp.ports.filter((p) => !p.subscription).length;

/** Jarak ODP saran yang dianggap jauh (perlu cek ulang titik rumah). */
const FAR_M = 250;

export function OdpPortPicker({
  value,
  onChange,
  location,
  currentPortId,
  showErrors,
}: {
  value: PortSelection;
  onChange: (v: PortSelection) => void;
  /** Titik rumah: untuk saran ODP terdekat. */
  location?: LatLng | null;
  /** Port yang sedang dipakai layanan ini (saat pindah port). */
  currentPortId?: string | null;
  /** Tampilkan pesan "pilih port" bila belum dipilih (setelah pengguna mencoba menyimpan). */
  showErrors?: boolean;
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

  const treeLoading = Boolean(value.areaId) && tree.isPending;
  const odpPlaceholder = !value.areaId
    ? "Pilih area dulu"
    : treeLoading
      ? "Memuat ODP…"
      : tree.isError
        ? "ODP gagal dimuat"
        : odps.length === 0
          ? "Belum ada ODP aktif"
          : "Pilih ODP";

  return (
    <div className="space-y-4">
      {location && nearest.isError && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
          <StatusGlyph shape="square" /> Saran ODP terdekat gagal dimuat: {errorMessage(nearest.error)}
          <RetryLink onRetry={() => void nearest.refetch()} />
        </p>
      )}
      {location && (nearest.data?.length ?? 0) > 0 && (
        <div className="rounded-control bg-surface-raised px-3 py-3">
          <p className="mb-2 text-xs font-medium text-ink-muted">ODP terdekat dari titik rumah (masih ada port kosong)</p>
          <div className="flex flex-wrap gap-2">
            {nearest.data!.map((n) => {
              const areaId = areaIdOf(n.code);
              const on = value.odpId === n.id;
              const far = n.distanceM > FAR_M;
              return (
                <button
                  key={n.id}
                  type="button"
                  disabled={!areaId}
                  aria-pressed={on}
                  onClick={() => areaId && onChange({ areaId, odpId: n.id, odpPortId: "" })}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-chip border px-3 text-sm text-ink transition-colors disabled:opacity-50 pointer-coarse:h-11",
                    on ? "border-primary-strong bg-surface font-semibold shadow-raised ring-1 ring-primary" : "border-outline-strong bg-surface not-disabled:hover:bg-surface-sunken",
                  )}
                >
                  {/* LocateFixed = titik lokasi: saran ini dihitung dari titik rumah */}
                  <LocateFixed className="size-3.5 shrink-0 text-ink-soft" aria-hidden />
                  <span className="font-mono">{n.code}</span>
                  <span className="text-ink-soft tabular-nums">
                    · {formatNumber(n.distanceM)} m{far ? " (jauh)" : ""} · {n.freeCount} kosong
                  </span>
                  {far && <StatusGlyph shape="triangle" className="text-warning" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Area">
          {(id) => (
            <QuerySelect
              id={id}
              query={areas}
              placeholder="Pilih area"
              emptyLabel="Belum ada area"
              optionValue={(a) => a.id}
              optionLabel={(a) => `${a.name} (${a.portCode ?? a.shortCode})`}
              value={value.areaId}
              onChange={(e) => onChange({ areaId: e.target.value, odpId: "", odpPortId: "" })}
            />
          )}
        </Field>
        <Field label="ODP">
          {(id) => (
            <div className="space-y-1">
              <Select
                id={id}
                value={value.odpId}
                disabled={!value.areaId || treeLoading || tree.isError || odps.length === 0}
                aria-busy={treeLoading || undefined}
                onChange={(e) => onChange({ ...value, odpId: e.target.value, odpPortId: "" })}
              >
                <option value="">{odpPlaceholder}</option>
                {odps.map((o) => {
                  const free = freeCount(o);
                  return (
                    <option key={o.id} value={o.id} disabled={free === 0 && !o.ports.some((p) => p.id === currentPortId)}>
                      {o.code} · {free === 0 ? "penuh" : `${free} port kosong`}
                    </option>
                  );
                })}
              </Select>
              {value.areaId && tree.isError && (
                <p className="flex flex-wrap items-center gap-2 text-xs text-danger">
                  <StatusGlyph shape="square" /> {errorMessage(tree.error)}
                  <RetryLink onRetry={() => void tree.refetch()} />
                </p>
              )}
            </div>
          )}
        </Field>
      </div>

      {value.odpId && !odp && treeLoading && <LoadingState label="Memuat port ODP…" className="py-4" />}
      {odp && <PortGrid odp={odp} value={value} onChange={onChange} currentPortId={currentPortId} />}
      {showErrors && !value.odpPortId && (
        <p className="flex items-start gap-1.5 text-xs text-danger">
          <StatusGlyph shape="square" className="mt-[3px]" /> Pilih port ODP yang kosong.
        </p>
      )}
    </div>
  );
}

function RetryLink({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" className="font-semibold text-primary-ink underline underline-offset-2 hover:text-primary-active pointer-coarse:min-h-11" onClick={onRetry}>
      Coba lagi
    </button>
  );
}

function PortGrid({
  odp,
  value,
  onChange,
  currentPortId,
}: {
  odp: TreeOdp;
  value: PortSelection;
  onChange: (v: PortSelection) => void;
  currentPortId?: string | null;
}) {
  const used = odp.ports.filter((p) => p.subscription).map((p) => p.portNo);
  const selected = odp.ports.find((p) => p.id === value.odpPortId);
  const current = odp.ports.find((p) => p.id === currentPortId);
  const occupants = odp.ports.filter((p) => p.subscription);
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">
        Port <span className="font-mono">{odp.code}</span>
      </legend>
      <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
        {odp.ports.map((p) => {
          const s = p.subscription;
          const isCurrent = p.id === currentPortId;
          const on = p.id === value.odpPortId;
          return (
            <button
              key={p.id}
              type="button"
              disabled={Boolean(s)}
              onClick={() => onChange({ ...value, odpPortId: p.id })}
              aria-pressed={s ? undefined : on}
              className={cn(
                "flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-chip border px-1 py-1 text-xs transition-colors",
                on && "border-primary-strong bg-primary-strong text-on-primary",
                !on && !s && "border-outline-strong bg-surface text-ink hover:bg-surface-sunken",
                s && "border-mark-neutral bg-mark-neutral text-on-primary",
                isCurrent && "ring-2 ring-primary ring-offset-2",
              )}
            >
              <span className="text-base font-semibold tabular-nums">{p.portNo}</span>{" "}
              <span className={cn("max-w-full truncate", s && "font-mono")}>{isCurrent ? "saat ini" : s ? s.customerCode : "kosong"}</span>
            </button>
          );
        })}
      </div>
      <p aria-live="polite" className="mt-2 text-sm text-ink-soft">
        {selected ? `Dipilih: port ${selected.portNo}. ` : ""}
        {portStripText({ total: odp.ports.length, used, own: selected?.portNo ?? current?.portNo })}
      </p>
      {occupants.length > 0 && (
        <ul aria-label={`Penghuni port ${odp.code}`} className="mt-2 grid gap-x-4 gap-y-1 text-xs text-ink-muted sm:grid-cols-2">
          {occupants.map((p) => (
            <li key={p.id} className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-medium text-ink tabular-nums">Port {p.portNo}</span>
              {p.id === currentPortId && " (layanan ini)"}: <span className="font-mono">{p.subscription!.customerCode}</span> {p.subscription!.customerName} ·{" "}
              {STATUS_LABELS[p.subscription!.status]}
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
