/**
 * Papan status bersama untuk Lead, Work Order, dan Tiket (pengganti tiga kanban terpisah).
 * - Lajur tonal surface-raised (Panel), kartu putih datar dengan tepi 1px tanpa bayangan: lapisan isi tetap padat (R-12).
 * - Judul lajur adalah h2 berisi StatusTag (glyph + teks, bukan warna saja) dan jumlah total.
 * - Kartu adalah tautan asli (bisa dicapai dengan Tab). Kartu tidak bisa diseret, jadi tidak ada pegangan seret (R-26).
 * - Wadah gulir horizontal adalah region berlabel yang bisa difokus, supaya papan bisa digeser dengan panah.
 * Di HP tampilan bawaan adalah daftar (useListView); papan tetap bisa dipilih lewat ViewToggle.
 */
import { useId, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import type { StatusMeta } from "../../lib/status";
import { Panel, StatusTag } from "../ui";

export interface BoardLane<T> {
  /** Kunci status (dipakai untuk "lihat lainnya di daftar"). */
  key: string;
  meta: StatusMeta;
  /** Jumlah total di status ini (bisa lebih banyak dari kartu yang dikirim API). */
  total: number;
  items: readonly T[];
}

/** Kelas kartu papan untuk <Link>: putih datar, tepi menguat saat hover (bentuk, bukan warna saja). */
export const BOARD_CARD_CLASS =
  "block rounded-control border border-outline bg-surface p-3 text-sm text-ink transition-colors hover:border-outline-strong hover:bg-surface-raised";

export function Board<T>({
  label,
  lanes,
  itemKey,
  renderItem,
  onShowMore,
  busy,
  empty,
}: {
  /** Nama region untuk pembaca layar, mis. "Papan lead". */
  label: string;
  lanes: readonly BoardLane<T>[];
  itemKey: (item: T) => string;
  /** Biasanya <Link className={BOARD_CARD_CLASS}>. */
  renderItem: (item: T) => ReactNode;
  /** Buka daftar terfilter ke status lajur ini (kartu yang tidak muat di papan). */
  onShowMore: (laneKey: string) => void;
  /** Data sedang dimuat ulang (filter berubah): papan diredupkan dan aria-busy. */
  busy?: boolean;
  /** Tampil bila semua lajur kosong. */
  empty?: ReactNode;
}) {
  const id = useId();
  const total = lanes.reduce((n, l) => n + l.total, 0);
  if (total === 0 && empty) return <>{empty}</>;

  return (
    // -mx/px mengikuti padding Page, supaya lajur bisa digulir sampai tepi layar tanpa melebarkan halaman.
    // relative: teks sr-only (absolute) di judul lajur harus terpotong wadah gulir ini; tanpa itu teks itu
    // memakai kerangka sebagai acuan dan seluruh dokumen ikut bisa digeser ke samping (R-03).
    <div role="region" aria-label={label} tabIndex={0} aria-busy={busy || undefined} className="scroll-fade-x relative -mx-4 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6">
      <div className={cn("flex min-w-max gap-3 transition-opacity", busy && "opacity-70")}>
        {lanes.map((lane) => {
          const headingId = `${id}-${lane.key}`;
          const hidden = lane.total - lane.items.length;
          return (
            <Panel as="section" key={lane.key} aria-labelledby={headingId} className="flex w-72 shrink-0 flex-col p-0">
              <h2 id={headingId} className="flex items-center justify-between gap-2 px-3 py-2.5">
                <StatusTag meta={lane.meta} />
                <span className="text-sm font-medium text-ink-muted tabular-nums">
                  <span className="sr-only">, jumlah </span>
                  {lane.total}
                </span>
              </h2>
              {lane.items.length === 0 ? (
                <p className="px-3 pt-4 pb-6 text-center text-sm text-ink-muted">Kosong</p>
              ) : (
                <ul className="flex max-h-[calc(100dvh-19rem)] min-h-24 flex-col gap-2 overflow-y-auto px-2 pb-2">
                  {lane.items.map((item) => (
                    <li key={itemKey(item)}>{renderItem(item)}</li>
                  ))}
                </ul>
              )}
              {hidden > 0 && (
                <div className="px-2 pb-2">
                  <button
                    type="button"
                    onClick={() => onShowMore(lane.key)}
                    className="inline-flex min-h-9 w-full items-center justify-center rounded-chip px-2 text-sm font-medium text-primary-ink transition-colors hover:bg-surface pointer-coarse:min-h-11"
                  >
                    Lihat {hidden} lainnya di daftar
                  </button>
                </div>
              )}
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
