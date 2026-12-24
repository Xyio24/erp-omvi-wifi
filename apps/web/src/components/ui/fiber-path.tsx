/**
 * Motif identitas "Jalur serat" (rencana bagian 4): alamat jaringan sebuah layanan mengikuti topologi OMVI
 * (PON, splitter 1:2, RK 1:8, ODP 1:8, port) sebagai rantai hop yang bisa dipindai, bukan string buram.
 * Hop terakhir membawa gestur aksen (nilai #0066CC tebal + garis bawah 2px #0A84FF); untuk alarm, hop yang
 * gagal tampil merah dengan glyph persegi. Di layar sempit (< 400px) rantai menjadi daftar vertikal.
 * Data nyata saja (R-17): hop diambil dari topologi layanan, bukan contoh.
 */
import { cn } from "../../lib/cn";
import { escapeHtml } from "../../lib/html";
import { StatusGlyph } from "./status-tag";

export interface FiberHop {
  /** Label tingkat, kalimat biasa: "PON", "RK 1:8", "ODP 1:8", "Port". */
  label: string;
  /** Nilai pengenal (mono): "1/1/1", "TSTM 1.3.7.1", "5". */
  value: string;
}

export interface PortStripData {
  /** Jumlah port splitter (bawaan 8). */
  total?: number;
  /** Nomor port terpakai (1-based), termasuk port milik layanan ini. */
  used: readonly number[];
  /** Port milik layanan ini. */
  own?: number;
}

export interface FiberPathProps {
  hops: readonly FiberHop[];
  /** Indeks hop yang disorot; bawaan hop terakhir. */
  highlight?: number;
  /** accent = "di sini"; danger = hop ini yang gagal (alarm). */
  tone?: "accent" | "danger";
  compact?: boolean;
  portStrip?: PortStripData;
  className?: string;
}

export function FiberPath({ hops, highlight, tone = "accent", compact, portStrip, className }: FiberPathProps) {
  const target = highlight ?? hops.length - 1;
  return (
    <div className={cn("min-w-0", className)}>
      <ol aria-label="Jalur serat" className="flex flex-wrap items-end gap-x-2 gap-y-2 max-[25rem]:flex-col max-[25rem]:items-start max-[25rem]:gap-y-0">
        {hops.map((h, i) => {
          const on = i === target;
          return (
            <li key={`${h.label}-${i}`} className="flex items-end gap-2 max-[25rem]:flex-col max-[25rem]:items-start max-[25rem]:gap-0">
              <span className="flex min-w-0 flex-col">
                <span className={cn("text-xs text-ink-muted", compact && "sr-only")}>{h.label}</span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 font-mono text-sm tabular-nums [overflow-wrap:anywhere]",
                    on && tone === "accent" && "border-b-2 border-primary font-semibold text-primary-ink",
                    on && tone === "danger" && "font-semibold text-danger",
                    !on && "text-ink",
                  )}
                >
                  {on && tone === "danger" && <StatusGlyph shape="square" />}
                  {compact && <span className="sr-only">{h.label} </span>}
                  {h.value}
                </span>
              </span>
              {/* Penghubung menempel di akhir hop sebelumnya: saat rantai membungkus, baris baru tidak diawali garis yatim */}
              {i < hops.length - 1 && <span aria-hidden className="mb-2.5 h-px w-4 bg-surface-pressed max-[25rem]:mb-0 max-[25rem]:ml-3 max-[25rem]:h-3 max-[25rem]:w-px" />}
            </li>
          );
        })}
      </ol>
      {portStrip && <PortStrip {...portStrip} className="mt-2" />}
    </div>
  );
}

/** Teks ringkasan strip port. Murni (diuji). */
export function portStripText({ total = 8, used, own }: PortStripData): string {
  const free = Math.max(0, total - new Set(used.filter((p) => p >= 1 && p <= total)).size);
  return own ? `Port ${own} dari ${total}, ${free} kosong` : `${total - free} dari ${total} terpakai, ${free} kosong`;
}

/**
 * Strip port 1:8: sel 12px dengan celah putih 2px (terpakai #374151, kosong putih bertepi #858D9C, milik
 * layanan ini #0A84FF). Selalu diikuti teks, karena warna sel tidak boleh berdiri sendiri.
 */
export function PortStrip({ total = 8, used, own, className }: PortStripData & { className?: string }) {
  const usedSet = new Set(used);
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <span aria-hidden className="inline-flex gap-0.5">
        {Array.from({ length: total }, (_, i) => {
          const port = i + 1;
          return (
            <span
              key={port}
              className={cn(
                "size-3 rounded-[3px]",
                port === own ? "bg-primary" : usedSet.has(port) ? "bg-mark-neutral" : "border border-outline-strong bg-surface",
              )}
            />
          );
        })}
      </span>
      <span className="text-xs text-ink-muted">{portStripText({ total, used, own })}</span>
    </div>
  );
}

/**
 * Versi HTML untuk popup peta (string innerHTML). Semua teks di-escape. Kelas yang sama dengan komponen React
 * (Tailwind memindai file ini, jadi kelasnya ikut dibangun).
 */
export function fiberPathHtml(hops: readonly FiberHop[], opts: { highlight?: number; tone?: "accent" | "danger" } = {}): string {
  const target = opts.highlight ?? hops.length - 1;
  const tone = opts.tone ?? "accent";
  const items = hops
    .map((h, i) => {
      const on = i === target;
      const valueClass = on
        ? tone === "danger"
          ? "font-mono text-sm font-semibold tabular-nums text-danger"
          : "font-mono text-sm font-semibold tabular-nums text-primary-ink border-b-2 border-primary"
        : "font-mono text-sm tabular-nums text-ink";
      const connector = i < hops.length - 1 ? '<span aria-hidden="true" class="mb-2.5 h-px w-4 bg-surface-pressed"></span>' : "";
      return `<li class="flex items-end gap-2"><span class="flex flex-col"><span class="text-xs text-ink-muted">${escapeHtml(h.label)}</span><span class="${valueClass}">${escapeHtml(h.value)}</span></span>${connector}</li>`;
    })
    .join("");
  return `<ol aria-label="Jalur serat" class="flex flex-wrap items-end gap-x-2 gap-y-1">${items}</ol>`;
}
