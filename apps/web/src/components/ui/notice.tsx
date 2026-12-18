/**
 * Catatan, blok perintah, judul bagian kecil, dan kelas tautan kecil. Lahir di halaman perangkat (provisioning,
 * ACS, router MikroTik, rekonsiliasi, voucher hotspot) lalu dipindah ke kit di 7b Finalize.
 * - DeviceNotice: catatan bertanda glyph (tint keluarga status + teks gelap, tidak pernah warna saja).
 * - CommandBlock: huruf mono di permukaan naik, bukan "jendela terminal".
 * - TAP_LINK: tautan atau tombol teks kecil yang mencapai 44px di layar sentuh.
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";
import { FAMILY_CLASSES } from "../../lib/status";
import { StatusGlyph } from "./status-tag";

export type NoticeTone = "warning" | "danger" | "info" | "neutral" | "success";

const GLYPH: Record<NoticeTone, "triangle" | "square" | "info" | "ring" | "dot"> = {
  warning: "triangle",
  danger: "square",
  info: "info",
  neutral: "ring",
  success: "dot",
};

/** Catatan di badan halaman/dialog. Teks di atas tint selalu warna "tag" keluarga (lolos 4,5:1). */
export function DeviceNotice({ tone, children, icon, className, role }: { tone: NoticeTone; children: ReactNode; icon?: ReactNode; className?: string; role?: "status" | "alert" }) {
  return (
    <div role={role} className={cn("flex items-start gap-2 rounded-control px-3 py-2 text-sm", FAMILY_CLASSES[tone].tag, className)}>
      {icon ?? <StatusGlyph shape={GLYPH[tone]} className="mt-[5px]" />}
      <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

/** Blok perintah CLI/RouterOS: mono 12px di #F8F9FA dengan ink (16,83:1), bisa digulir dan difokus. */
export function CommandBlock({ label, commands, maxHeight = "max-h-64" }: { label: string; commands: readonly string[]; maxHeight?: string }) {
  return (
    <pre
      tabIndex={0}
      aria-label={label}
      className={cn("overflow-auto rounded-control border border-outline bg-surface-raised p-3 font-mono text-xs leading-relaxed text-ink", maxHeight)}
    >
      {commands.join("\n")}
    </pre>
  );
}

/** Judul bagian kecil (kalimat biasa, bukan huruf kapital berjarak lebar). */
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("mb-1 text-xs font-semibold text-ink-muted", className)}>{children}</p>;
}

/** Tautan/tombol teks kecil: padat di desktop, 44px di layar sentuh (R-03) tanpa mengecilkan teks. */
export const TAP_LINK =
  "inline-flex items-center gap-1 rounded-chip font-medium text-primary-ink underline-offset-2 hover:underline hover:text-primary-active pointer-coarse:min-h-11";
