/**
 * Riwayat (timeline) untuk halaman detail Lead, Work Order, dan Tiket: titik netral dan garis tipis, terbaru
 * di atas bila pemanggil mengurutkannya begitu. Jenis kejadian ditulis sebagai teks/tag, tidak hanya warna
 * garis (dulu komentar "untuk pelanggan" di tiket hanya dibedakan dengan garis tepi biru).
 */
import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface TimelineEntry {
  key: string | number;
  /** Baris utama: apa yang terjadi. */
  title: ReactNode;
  /** Tag di depan judul (mis. StatusTag atau "Internal"). */
  tags?: ReactNode;
  /** Isi tambahan (catatan, komentar). */
  body?: ReactNode;
  /** Waktu dan pelaku. */
  meta: ReactNode;
}

export function Timeline({ entries, label, className }: { entries: readonly TimelineEntry[]; label: string; className?: string }) {
  return (
    <ol aria-label={label} className={cn("text-sm", className)}>
      {entries.map((e, i) => (
        <li key={e.key} className="relative pb-5 pl-6 last:pb-0">
          {i < entries.length - 1 && <span aria-hidden className="absolute top-3 bottom-0 left-[4.5px] w-px bg-outline" />}
          <span aria-hidden className="absolute top-[7px] left-0 size-2.5 rounded-full bg-ink-muted" />
          <div className="flex flex-wrap items-center gap-1.5">
            {e.tags}
            <span className="text-ink">{e.title}</span>
          </div>
          {e.body && <div className="mt-1 whitespace-pre-line text-ink [overflow-wrap:anywhere]">{e.body}</div>}
          <p className="mt-1 text-xs text-ink-muted">{e.meta}</p>
        </li>
      ))}
    </ol>
  );
}
