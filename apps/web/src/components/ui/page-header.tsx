/**
 * Kepala halaman: satu h1 per halaman, judul tab peramban lewat usePageTitle, jejak lokasi opsional, baris
 * meta (StatusTag, chip ID, FiberPath, catatan data basi), dan aksi (maksimal satu tombol terisi; sisanya
 * di menu "Aksi lain"). Ukuran: display 32px (24px di bawah 640px) untuk detail/portal, compact 20px untuk
 * halaman kerja padat (Q1c).
 */
import { MoreHorizontal } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { usePageTitle } from "../../lib/page-title";
import { Menu, type MenuEntry } from "./menu";

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Butir jejak lokasi (mis. <Link to="/customers">Pelanggan</Link>), dari akar ke induk; halaman ini tidak ikut. */
  breadcrumb?: readonly ReactNode[];
  meta?: ReactNode;
  actions?: ReactNode;
  /** Aksi tambahan di menu "Aksi lain". */
  overflowActions?: readonly MenuEntry[];
  size?: "display" | "compact";
  /** Judul tab peramban bila `title` bukan teks biasa. */
  pageTitle?: string;
  className?: string;
}

/**
 * Judul halaman (h1 PageHeader di <main>): target `returnFocus` terakhir untuk dialog yang pembukanya hilang setelah
 * aksinya berhasil (status berubah, tombol utama berganti). Pembaca layar membacakan judul, Tab berikutnya ke aksi.
 */
export function pageHeading(): HTMLElement | null {
  return document.querySelector<HTMLElement>("main h1");
}

export function PageHeader({ title, description, breadcrumb, meta, actions, overflowActions, size = "compact", pageTitle, className }: PageHeaderProps) {
  usePageTitle(pageTitle ?? (typeof title === "string" ? title : undefined));
  const hasActions = Boolean(actions) || Boolean(overflowActions?.length);
  return (
    <header className={cn("mb-8 flex flex-wrap items-end justify-between gap-x-4 gap-y-3", className)}>
      <div className="min-w-0 max-w-full">
        {breadcrumb && breadcrumb.length > 0 && (
          <nav aria-label="Lokasi halaman" className="mb-2">
            <ol className="flex flex-wrap items-center gap-1.5 text-sm text-ink-muted">
              {breadcrumb.map((b, i) => (
                <Fragment key={i}>
                  {i > 0 && (
                    <li aria-hidden className="text-ink-muted">
                      /
                    </li>
                  )}
                  <li className="min-w-0 truncate [&>a]:inline-flex [&>a]:items-center pointer-coarse:[&>a]:min-h-11 pointer-coarse:[&>a]:min-w-11">{b}</li>
                </Fragment>
              ))}
            </ol>
          </nav>
        )}
        {/* tabIndex -1: target fokus cadangan (pageHeading) bila kontrol yang dipakai hilang, tidak masuk urutan Tab */}
        <h1 tabIndex={-1} className={cn("font-semibold text-ink [overflow-wrap:anywhere]", size === "display" ? "text-2xl sm:text-3xl" : "text-xl")}>
          {title}
        </h1>
        {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        {meta && <div className="mt-3 flex flex-wrap items-center gap-2">{meta}</div>}
      </div>
      {hasActions && (
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {overflowActions && overflowActions.length > 0 && (
            <Menu
              trigger={
                <>
                  <MoreHorizontal className="size-4" aria-hidden /> Aksi lain
                </>
              }
              triggerLabel="Aksi lain"
              items={overflowActions}
            />
          )}
        </div>
      )}
    </header>
  );
}
