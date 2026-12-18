/**
 * Bahasa mode perangkat (terpisah dari status kesehatan). Simulasi: isian abu dengan tepi putus-putus;
 * LIVE: satu-satunya chip merah padat di aplikasi (putih di atas #B91C1C, 6,47:1); tidak diketahui: tepi
 * #858D9C dengan segitiga. Chip selalu di atas permukaan buram, tidak langsung di atas kaca.
 *
 * ModeChip dan ModeStrip TIDAK pernah mengambil data sendiri: halaman mengoper data yang memang sudah ia muat
 * untuk perannya. Tanpa data tampil "Mode tidak diketahui" tanpa panggilan API (kasir tidak memicu 403).
 */
import { FlaskConical, Radio } from "lucide-react";
import { cn } from "../../lib/cn";
import { DEVICE_MODE, type DeviceMode } from "../../lib/status";
import { StatusGlyph } from "./status-tag";

export function ModeChip({ mode, device, className }: { mode: DeviceMode; device?: string; className?: string }) {
  const meta = DEVICE_MODE[mode];
  const text = device && mode !== "unknown" ? `${meta.label}: ${device}` : meta.label;
  return (
    <span
      title={meta.sentence(device)}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-chip px-2 py-0.5 text-xs whitespace-nowrap",
        mode === "live" && "bg-danger-strong font-semibold text-on-primary",
        mode === "dry_run" && "border border-dashed border-ink-muted bg-surface-sunken font-medium text-ink",
        mode === "unknown" && "border border-outline-strong bg-surface font-medium text-ink",
        className,
      )}
    >
      {/* Radio = siaran langsung (perintah benar-benar dikirim); FlaskConical = percobaan, tidak ada yang berubah */}
      {mode === "live" && <Radio className="size-3.5 shrink-0" aria-hidden />}
      {mode === "dry_run" && <FlaskConical className="size-3.5 shrink-0" aria-hidden />}
      {mode === "unknown" && <StatusGlyph shape="triangle" />}
      <span className="truncate">{text}</span>
    </span>
  );
}

export interface DeviceModeEntry {
  /** Jenis perangkat untuk teks, mis. "OLT" atau "Router". */
  kind: string;
  name: string;
  mode: DeviceMode;
  /** Alasan mode efektif, mis. "saklar global zte.dryRun menyala". */
  reason?: string;
}

/** "OLT x" dari jenis + nama; jenis dilewati bila kosong atau bila nama sudah diawali jenisnya (hindari "OLT OLT x"). */
export function deviceLabel(kind: string, name: string): string {
  const k = kind.trim();
  const n = name.trim();
  if (!k || n.toLowerCase().startsWith(`${k.toLowerCase()} `) || n.toLowerCase() === k.toLowerCase()) return n;
  return `${k} ${n}`;
}

/**
 * Strip mode di bawah PageHeader halaman yang bisa menulis ke perangkat. Menampilkan mode EFEKTIF per perangkat
 * beserta alasannya. `devices` undefined = data belum/ tidak tersedia untuk peran ini.
 */
export function ModeStrip({ devices, className }: { devices: readonly DeviceModeEntry[] | undefined; className?: string }) {
  return (
    <div role="status" aria-label="Mode perangkat" className={cn("flex flex-wrap items-center gap-2 rounded-control bg-surface-raised px-3 py-2 text-sm text-ink", className)}>
      {!devices || devices.length === 0 ? (
        <ModeChip mode="unknown" />
      ) : (
        devices.map((d) => (
          <span key={`${d.kind}:${d.name}`} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
            <ModeChip mode={d.mode} device={deviceLabel(d.kind, d.name)} />
            <span className="text-ink-soft">{d.reason ?? DEVICE_MODE[d.mode].sentence()}</span>
          </span>
        ))
      )}
    </div>
  );
}
