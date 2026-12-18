/**
 * Kerangka halaman Pengaturan (Q3b, disetujui owner 18 Des 2026): 8 bagian dengan daftar isi lengket di kiri
 * (pilihan "Lompat ke bagian" di HP), blok form datar, dan bilah simpan per blok yang hanya muncul bila blok itu
 * punya perubahan. Titik fokus layar = bagian yang sedang diubah: daftar isi menandai bagian aktif dan bagian
 * yang punya perubahan belum disimpan (teks, bukan warna saja).
 *
 * Alasan (R-31):
 * - Blok = kartu di alur isi (tepi 1px, tanpa bayangan) dengan judul h3 di bawah h2 bagian; tidak ada kartu di
 *   dalam kartu, pengelompokan di dalam blok memakai Panel tonal.
 * - Jarak antarbagian 40px, antarblok 16px: batas bagian harus terbaca lebih kuat daripada batas blok.
 * - Bilah simpan memakai StickyActionBar (kaca, lengket di bawah) supaya tombol Simpan blok panjang (mis. Poller
 *   NOC) tetap terlihat saat mengubah isian teratas.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "../../lib/cn";
import { Button, Card, Field, Select, StatusGlyph, StickyActionBar } from "../ui";
import { sectionDomId, SETTINGS_SECTIONS, type SettingsSectionId } from "./anchors";

// ---------------------------------------------------------------------------
// Perubahan belum disimpan per bagian (untuk daftar isi)
// ---------------------------------------------------------------------------

interface DirtyApi {
  report: (key: string, dirty: boolean) => void;
  dirtySections: ReadonlySet<string>;
}

const DirtyContext = createContext<DirtyApi | null>(null);
const SectionContext = createContext<SettingsSectionId | null>(null);

export function SettingsDirtyProvider({ children }: { children: ReactNode }) {
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback((key: string, dirty: boolean) => {
    setDirtyKeys((prev) => {
      if (prev.has(key) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const dirtySections = useMemo(() => new Set([...dirtyKeys].map((k) => k.split("/")[0]!)), [dirtyKeys]);
  const value = useMemo(() => ({ report, dirtySections }), [report, dirtySections]);
  return <DirtyContext.Provider value={value}>{children}</DirtyContext.Provider>;
}

function useDirtyReport(blockKey: string, dirty: boolean) {
  const ctx = useContext(DirtyContext);
  const section = useContext(SectionContext);
  const report = ctx?.report;
  useEffect(() => {
    if (!report || !section) return;
    const key = `${section}/${blockKey}`;
    report(key, dirty);
    return () => report(key, false);
  }, [report, section, blockKey, dirty]);
}

// ---------------------------------------------------------------------------
// Bagian dan blok
// ---------------------------------------------------------------------------

export function SettingsSection({ id, children }: { id: SettingsSectionId; children: ReactNode }) {
  const meta = SETTINGS_SECTIONS.find((s) => s.id === id)!;
  const domId = sectionDomId(id);
  return (
    <SectionContext.Provider value={id}>
      <section id={domId} aria-labelledby={`${domId}-judul`} data-settings-section={id} className="space-y-4">
        <header>
          {/* tabIndex -1: lompatan dari daftar isi memindahkan fokus ke judul bagian */}
          <h2 id={`${domId}-judul`} tabIndex={-1} className="text-xl font-semibold text-ink">
            {meta.title}
          </h2>
          <p className="mt-1 text-sm text-ink-muted">{meta.description}</p>
        </header>
        {children}
      </section>
    </SectionContext.Provider>
  );
}

export function SettingsBlock({
  id,
  title,
  description,
  status,
  children,
  saveBar,
  className,
}: {
  /** Id DOM blok (lihat blockDomId), untuk tautan langsung dari Kesiapan Go-Live. */
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  /** Chip status di kanan judul (StatusTag/ModeChip). */
  status?: ReactNode;
  children: ReactNode;
  /** <SaveBar> blok ini (dirender di dasar kartu supaya bisa menempel di bawah layar). */
  saveBar?: ReactNode;
  className?: string;
}) {
  return (
    <Card id={id} className={cn("min-w-0", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pt-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-ink">{title}</h3>
          {description && <div className="mt-1 max-w-prose text-sm text-ink-muted">{description}</div>}
        </div>
        {status && <div className="flex flex-wrap items-center gap-2">{status}</div>}
      </div>
      <div className="px-5 pt-4 pb-5">{children}</div>
      {saveBar}
    </Card>
  );
}

/** Teks catatan kecil di dalam blok (mis. "Hanya Owner / Super Admin yang dapat mengubah"). */
export function BlockNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-xs text-ink-muted", className)}>{children}</p>;
}

/**
 * Bilah simpan satu blok: hanya tampil bila ada perubahan. "Urungkan" mengembalikan isian ke nilai tersimpan;
 * "Simpan" nonaktif bila isian belum valid, dengan alasannya tertulis di bilah.
 */
export function SaveBar({
  blockKey,
  dirty,
  saving,
  problem,
  onSave,
  onReset,
  saveLabel = "Simpan",
}: {
  /** Kunci unik blok di dalam bagiannya (untuk penanda di daftar isi). */
  blockKey: string;
  dirty: boolean;
  saving?: boolean;
  /** Alasan Simpan belum bisa dipakai (isian tidak valid). */
  problem?: string | null;
  onSave: () => void;
  onReset: () => void;
  saveLabel?: string;
}) {
  useDirtyReport(blockKey, dirty);
  if (!dirty) return null;
  return (
    <StickyActionBar
      className="rounded-b-control"
      summary={
        <span className="inline-flex items-start gap-1.5">
          <StatusGlyph shape="triangle" className="mt-1 text-warning-ink" />
          <span>{problem ? problem : "Perubahan belum disimpan"}</span>
        </span>
      }
    >
      <Button size="sm" variant="outline" disabled={saving} onClick={onReset}>
        Urungkan
      </Button>
      <Button size="sm" loading={saving} disabled={Boolean(problem)} onClick={onSave}>
        {saveLabel}
      </Button>
    </StickyActionBar>
  );
}

// ---------------------------------------------------------------------------
// Daftar isi (desktop) dan "Lompat ke bagian" (HP)
// ---------------------------------------------------------------------------

/** Gulir ke elemen dan pindahkan fokus ke judulnya (tanpa animasi: MOTION 1). */
export function jumpToSettings(domId: string) {
  const el = document.getElementById(domId);
  if (!el) return false;
  el.scrollIntoView({ block: "start" });
  const heading = el.matches("h2, h3") ? el : el.querySelector<HTMLElement>("h2, h3");
  if (heading) {
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  }
  return true;
}

/** Bagian yang sedang terlihat di bawah bilah atas (scroll spy). */
function useActiveSection(): SettingsSectionId {
  const [active, setActive] = useState<SettingsSectionId>(SETTINGS_SECTIONS[0].id);
  const visible = useRef(new Map<string, boolean>());
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const els = SETTINGS_SECTIONS.map((s) => document.getElementById(sectionDomId(s.id))).filter((e): e is HTMLElement => Boolean(e));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) visible.current.set((e.target as HTMLElement).dataset.settingsSection ?? "", e.isIntersecting);
        const first = SETTINGS_SECTIONS.find((s) => visible.current.get(s.id));
        if (first) setActive(first.id);
      },
      // Pita di bawah bilah atas 56px: bagian yang judulnya sudah lewat tetapi isinya masih di layar tetap aktif
      { rootMargin: "-72px 0px -55% 0px" },
    );
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return active;
}

export function SettingsIndex() {
  const active = useActiveSection();
  const ctx = useContext(DirtyContext);
  const dirty = ctx?.dirtySections ?? new Set<string>();
  return (
    <>
      {/* Desktop: daftar isi lengket di bawah bilah atas (top-20 = 56px bilah + jarak) */}
      <nav aria-label="Bagian pengaturan" className="sticky top-20 hidden self-start lg:block">
        <ul className="space-y-0.5">
          {SETTINGS_SECTIONS.map((s) => {
            const current = active === s.id;
            return (
              <li key={s.id}>
                <a
                  href={`#${sectionDomId(s.id)}`}
                  aria-current={current ? "location" : undefined}
                  onClick={(e) => {
                    if (jumpToSettings(sectionDomId(s.id))) e.preventDefault();
                  }}
                  className={cn(
                    "flex min-h-10 flex-col justify-center rounded-chip px-3 py-1.5 text-sm transition-colors pointer-coarse:min-h-11",
                    current ? "bg-surface-sunken font-semibold text-ink" : "text-ink-muted hover:bg-surface-raised hover:text-ink",
                  )}
                >
                  <span>{s.title}</span>
                  {dirty.has(s.id) && (
                    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", current ? "text-ink-soft" : "text-warning-ink")}>
                      <StatusGlyph shape="triangle" /> Belum disimpan
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {/* HP dan tablet: satu pilihan berlabel; tidak lengket supaya tidak menutupi form */}
      <Field label="Lompat ke bagian" className="mb-8 lg:hidden">
        {(id) => (
          <Select
            id={id}
            value={active}
            onChange={(e) => {
              jumpToSettings(sectionDomId(e.target.value as SettingsSectionId));
            }}
          >
            {SETTINGS_SECTIONS.map((s) => (
              <option key={s.id} value={s.id}>
                {dirty.has(s.id) ? `${s.title} (belum disimpan)` : s.title}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </>
  );
}
