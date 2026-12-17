/**
 * Menu tombol (pola ARIA menu button): "Aksi lain" di PageHeader, menu pengguna di top bar, menu baris.
 * Panah atas/bawah, Home/End, Esc menutup dan mengembalikan fokus, Tab dan klik di luar menutup.
 * Panel menu memakai kaca (2.8); bila dibuka dari bilah kaca, beri `solid` (tidak ada kaca di atas kaca).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Button, type ButtonVariant } from "./button";
import { GlassSurface } from "./glass";

export type MenuEntry =
  | { type?: "action"; label: string; onSelect: () => void; destructive?: boolean; disabled?: boolean; icon?: ReactNode }
  | { type: "radio"; label: string; checked: boolean; onSelect: () => void; disabled?: boolean; hint?: string }
  | { type: "label"; label: string }
  | { type: "separator" };

export interface MenuProps {
  /** Isi tombol pemicu (teks dan/atau ikon). */
  trigger: ReactNode;
  /** Nama aksesibel pemicu bila isinya hanya ikon. */
  triggerLabel?: string;
  items: readonly MenuEntry[];
  /** Judul/isi di atas daftar (mis. nama dan peran pengguna); bukan item menu. */
  header?: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  align?: "start" | "end";
  solid?: boolean;
  className?: string;
  triggerClassName?: string;
}

export function Menu({ trigger, triggerLabel, items, header, variant = "outline", size = "sm", align = "end", solid, className, triggerClassName }: MenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<HTMLButtonElement[]>([]);

  function focusItem(i: number) {
    const list = itemRefs.current.filter((el) => el && !el.disabled);
    if (!list.length) return;
    list[(i + list.length) % list.length]!.focus();
  }

  useEffect(() => {
    if (!open) return;
    focusItem(0);
    function onPointerDown(e: PointerEvent) {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLElement>) {
    const list = itemRefs.current.filter((el) => el && !el.disabled);
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusItem(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusItem(i - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusItem(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusItem(list.length - 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  itemRefs.current = [];
  return (
    <div ref={root} className={cn("relative inline-flex", className)}>
      <Button
        ref={triggerRef}
        variant={variant}
        size={size}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel}
        className={triggerClassName}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {trigger}
      </Button>
      {open && (
        <GlassSurface
          variant="panel"
          max={solid ? "solid" : undefined}
          // Tint 92%: teks merah (#B91C1C butuh 85%) dan biru (#0066CC butuh 91%) tetap 4,5:1 di atas latar terburuk
          tint={0.92}
          className={cn(
            "absolute top-full z-50 mt-2 w-max max-w-[min(20rem,calc(100vw-2rem))] min-w-48 rounded-control border border-outline p-1 shadow-floating",
            align === "end" ? "right-0" : "left-0",
          )}
          onKeyDown={onMenuKeyDown}
        >
          {header && <div className="px-3 pt-2 pb-1">{header}</div>}
          <div id={menuId} role="menu" aria-label={triggerLabel ?? (typeof trigger === "string" ? trigger : undefined)} className="flex flex-col">
            {items.map((item, idx) => {
              if (item.type === "separator") return <hr key={idx} className="mx-2 my-1 border-outline" />;
              if (item.type === "label")
                return (
                  <p key={idx} role="presentation" className="px-3 pt-2 pb-1 text-xs font-semibold text-ink-soft">
                    {item.label}
                  </p>
                );
              const radio = item.type === "radio";
              const hintId = radio && item.hint ? `${menuId}-hint-${idx}` : undefined;
              return (
                <button
                  key={idx}
                  ref={(el) => {
                    if (el) itemRefs.current.push(el);
                  }}
                  type="button"
                  role={radio ? "menuitemradio" : "menuitem"}
                  aria-checked={radio ? item.checked : undefined}
                  // Nama = label saja; keterangan kecil di bawahnya dibacakan sebagai deskripsi
                  aria-label={hintId ? item.label : undefined}
                  aria-describedby={hintId}
                  tabIndex={-1}
                  disabled={item.disabled}
                  onClick={() => {
                    item.onSelect();
                    close(true);
                  }}
                  className={cn(
                    "flex min-h-9 w-full items-center gap-2 rounded-chip px-3 text-left text-sm transition-colors pointer-coarse:min-h-11 disabled:opacity-50",
                    "not-disabled:hover:bg-surface-sunken focus-visible:bg-surface-sunken",
                    !radio && item.destructive ? "text-danger-strong" : "text-ink",
                    radio && item.checked && "bg-surface font-semibold shadow-raised",
                  )}
                >
                  {radio ? (
                    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", item.checked ? "bg-primary" : "border border-outline-strong")} />
                  ) : (
                    item.icon && <span aria-hidden className="shrink-0 [&_svg]:size-4">{item.icon}</span>
                  )}
                  <span className="min-w-0 flex-1 py-1.5">
                    {item.label}
                    {hintId && (
                      <span id={hintId} className="block text-xs font-normal text-ink-soft">
                        {radio ? item.hint : null}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </GlassSurface>
      )}
    </div>
  );
}
