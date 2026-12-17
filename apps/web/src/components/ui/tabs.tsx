/**
 * Tabs: tab aktif dikendalikan dari luar (biasanya search param URL). role="tab" + aria-selected tetap
 * (E2E spec 04, 09, 11, 12), ditambah roving tabindex dan panah/Home/End (pola ARIA tabs, aktivasi otomatis).
 * Jalur kaca; tab aktif = segmen putih buram, ink 600, garis bawah 2px biru cerah (gestur aksen).
 */
import { useId, useRef, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { GlassSurface } from "./glass";

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  badge?: ReactNode;
}

/** Id tab dan panel untuk aria-controls / aria-labelledby. */
export function tabIds(base: string, key: string) {
  return { tab: `${base}-tab-${key}`, panel: `${base}-panel-${key}` };
}

export function Tabs<K extends string>({
  items,
  value,
  onChange,
  className,
  label,
  idBase,
}: {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  className?: string;
  /** Nama daftar tab untuk pembaca layar (mis. "Bagian profil"). */
  label?: string;
  /** Isi bila halaman merender <TabPanel idBase={...}>: tab lalu menunjuk panelnya (aria-controls). */
  idBase?: string;
}) {
  const fallbackBase = useId();
  const base = idBase ?? fallbackBase;
  const refs = useRef(new Map<K, HTMLButtonElement>());

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = items.findIndex((t) => t.key === value);
    const next =
      e.key === "ArrowRight" ? (i + 1) % items.length : e.key === "ArrowLeft" ? (i - 1 + items.length) % items.length : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : -1;
    if (next < 0 || !items[next]) return;
    e.preventDefault();
    const key = items[next].key;
    onChange(key);
    refs.current.get(key)?.focus();
  }

  return (
    <GlassSurface
      variant="track"
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
      className={cn("flex max-w-full gap-1 overflow-x-auto rounded-control border border-outline p-1 [scrollbar-width:thin]", className)}
    >
      {items.map((t) => {
        const active = t.key === value;
        const ids = tabIds(base, t.key);
        return (
          <button
            key={t.key}
            ref={(el) => {
              if (el) refs.current.set(t.key, el);
              else refs.current.delete(t.key);
            }}
            id={ids.tab}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={idBase ? ids.panel : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(t.key)}
            className={cn(
              "relative inline-flex h-10 shrink-0 items-center gap-1.5 rounded-chip px-3 text-sm whitespace-nowrap transition-colors pointer-coarse:h-11",
              active
                ? "bg-surface font-semibold text-ink shadow-raised after:absolute after:inset-x-3 after:bottom-0.5 after:h-0.5 after:rounded-full after:bg-primary"
                : "font-medium text-ink-soft hover:bg-surface/70 hover:text-ink",
            )}
          >
            {t.label}
            {t.badge !== undefined && t.badge !== null && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-chip bg-surface-sunken px-1.5 text-xs font-semibold text-ink tabular-nums">
                {t.badge}
              </span>
            )}
          </button>
        );
      })}
    </GlassSurface>
  );
}

/** Panel isi tab, dihubungkan ke tabnya. Render hanya panel aktif (seperti sekarang). */
export function TabPanel({ idBase, tabKey, className, ...props }: HTMLAttributes<HTMLDivElement> & { idBase: string; tabKey: string }) {
  const ids = tabIds(idBase, tabKey);
  return <div id={ids.panel} role="tabpanel" aria-labelledby={ids.tab} tabIndex={0} className={cn("focus-visible:outline-offset-4", className)} {...props} />;
}
