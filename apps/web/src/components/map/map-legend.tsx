/**
 * Keterangan peta: penanda digambar dari geometri yang sama dengan peta (map-paint.ts), jadi bentuk di legenda
 * selalu sama dengan di kanvas. Legenda adalah lapisan isi (putih padat), dibuka dari chip kaca "Keterangan";
 * tidak ada kaca di atas kaca.
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { CABLE_CLASS_META } from "./cable-style";
import { MARKERS, type MarkerKey } from "./map-paint";

export function MarkerIcon({ marker, size = 16, className }: { marker: MarkerKey; size?: number; className?: string }) {
  const spec = MARKERS[marker];
  return (
    <svg aria-hidden focusable="false" viewBox={`0 0 ${spec.box} ${spec.box}`} width={size} height={size} className={cn("shrink-0", className)}>
      {spec.parts.map((p, i) => (
        <path key={i} d={p.d} fill={p.fill ?? "none"} stroke={p.stroke} strokeWidth={p.stroke ? (p.strokeWidth ?? 1) : undefined} strokeLinecap="round" />
      ))}
    </svg>
  );
}

function Item({ marker, label }: { marker: MarkerKey; label: string }) {
  return (
    <li className="flex items-center gap-2">
      <MarkerIcon marker={marker} />
      <span>{label}</span>
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="font-semibold text-ink">{title}</p>
      <ul className="space-y-1">{children}</ul>
    </div>
  );
}

const LINE_STYLE = { solid: "border-solid", dashed: "border-dashed", dotted: "border-dotted" } as const;

export function MapLegend({ showAlarms, id }: { showAlarms: boolean; id?: string }) {
  return (
    <div id={id} className="space-y-3 text-xs text-ink">
      <Group title="Pelanggan">
        <Item marker="cust-active" label="Aktif" />
        <Item marker="cust-fasum" label="Fasum (aktif)" />
        <Item marker="cust-pending" label="Menunggu pasang" />
        <Item marker="cust-isolated" label="Isolir" />
        <Item marker="cust-suspended" label="Ditangguhkan" />
        <Item marker="cust-inactive" label="Berhenti, tampil mulai zoom 14" />
      </Group>
      <Group title="ODP (sisa port)">
        <Item marker="odp-free" label="lebih dari 2 kosong" />
        <Item marker="odp-low" label="1 sampai 2 kosong" />
        <Item marker="odp-full" label="penuh" />
      </Group>
      <Group title="Infrastruktur">
        <Item marker="rk" label="RK (splitter 1:8)" />
        <Item marker="olt" label="OLT" />
      </Group>
      {showAlarms && (
        <Group title="Alarm NOC">
          <Item marker="alarm-danger" label="mayor/kritis" />
          <Item marker="alarm-warning" label="minor/info" />
        </Group>
      )}
      <Group title="Kabel">
        {Object.values(CABLE_CLASS_META).map((m) => (
          <li key={m.label} className="flex items-center gap-2">
            {/* Garis legenda memakai pola yang sama dengan peta: tebal dan putus-putus, satu warna */}
            <span
              aria-hidden
              className={cn("w-6 shrink-0", LINE_STYLE[m.legend], m.legend === "dotted" ? "border-ink-muted" : "border-mark-neutral")}
              style={{ borderTopWidth: m.width }}
            />
            <span>{m.label}</span>
          </li>
        ))}
        <li className="flex items-center gap-2">
          <span aria-hidden className="w-6 shrink-0 border-t border-dashed border-ink-muted" />
          <span>Garis RK ke ODP ke rumah</span>
        </li>
      </Group>
    </div>
  );
}
