/**
 * Tampilan halaman Bantuan (murni, tanpa router/query supaya mudah diuji): daftar panduan yang disaring menurut peran,
 * pencarian judul/bagian, daftar isi, dan isi panduan dari docs/panduan/*.md (dibundel saat build).
 *
 * Tata letak (R-31): titik fokus = isi panduan pada lebar baca 720px. Daftar panduan di kolom kiri (di HP dilipat
 * di balik "Pilih panduan lain" supaya isi langsung terlihat); daftar isi menempel di kanan pada layar lebar
 * (xl) dan dilipat di atas isi pada layar lebih kecil. Setiap daftar hanya dirender sekali; CSS memindahkannya.
 */
import { BookOpen, ChevronDown, Search } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { MarkdownView, headingDomId, type MarkdownContext } from "../components/markdown";
import { Button, EmptyState, Field, Input, PageHeader, StatusGlyph } from "../components/ui";
import { findGuide, GUIDES, guidesForRoles, searchGuides, type Guide } from "../lib/help";
import { cn } from "../lib/utils";

const DEFAULT_GUIDE = "mulai-cepat";
const GROUP_LABELS = { umum: "Umum", peran: "Menurut peran" } as const;

export interface HelpViewProps {
  roles: readonly string[];
  /** Panduan yang dibuka (slug); kosong = "mulai-cepat". */
  slug?: string;
  /** Bagian (id judul) yang dituju. */
  section?: string;
  onOpen: (slug: string, section: string | null) => void;
  /** Sumber panduan (bawaan: yang dibundel); dipakai pengujian. */
  guides?: readonly Guide[];
  /** Isi awal kolom pencarian (pengujian). */
  initialQuery?: string;
}

/** Label kelompok di kolom kiri: 12px, kalimat biasa (bukan huruf kapital berjarak lebar). */
const GROUP_LABEL_CLASS = "mb-1.5 px-2 text-xs font-semibold text-ink-muted";

export function HelpView({ roles, slug, section, onOpen, guides = GUIDES, initialQuery = "" }: HelpViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [guidesOpen, setGuidesOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const guidesId = useId();
  const tocId = useId();
  const visible = useMemo(() => guidesForRoles(guides, roles), [guides, roles]);
  const requested = findGuide(guides, slug);
  const blocked = Boolean(requested) && !findGuide(visible, slug);
  const current = findGuide(visible, slug) ?? findGuide(visible, DEFAULT_GUIDE) ?? visible[0];
  const hits = useMemo(() => searchGuides(visible, query), [visible, query]);
  const articleRef = useRef<HTMLElement>(null);
  const lastTarget = useRef<string | null>(null);

  // Pindah panduan/bagian: gulir ke bagian yang dituju, atau ke awal panduan. Saat halaman baru dibuka tanpa
  // bagian, halaman tidak digulir: judul "Bantuan" dan tautan kembali untuk teknisi tetap terlihat di atas.
  useEffect(() => {
    const target = `${current?.slug ?? ""}#${section ?? ""}`;
    const previous = lastTarget.current;
    lastTarget.current = target;
    if (previous === target) return;
    const initial = previous === null;
    if (section) {
      const el = document.getElementById(headingDomId(section));
      if (el) {
        el.scrollIntoView({ block: "start" });
        return;
      }
    }
    if (!initial) articleRef.current?.scrollIntoView({ block: "start" });
  }, [current?.slug, section]);

  const open = useCallback(
    (s: string, id: string | null) => {
      // Di HP daftar yang dilipat ditutup lagi setelah memilih, supaya isi yang dituju langsung terlihat
      setGuidesOpen(false);
      setTocOpen(false);
      onOpen(s, id);
    },
    [onOpen],
  );

  const jump = useCallback(
    (id: string) => {
      if (current) open(current.slug, id);
    },
    [current, open],
  );

  const ctx: MarkdownContext = useMemo(
    () => ({
      canOpenGuide: (s) => Boolean(findGuide(visible, s)),
      onOpenGuide: open,
      onJump: jump,
    }),
    [visible, open, jump],
  );

  const grouped = (["umum", "peran"] as const).map((g) => ({ group: g, items: visible.filter((x) => x.group === g) })).filter((g) => g.items.length > 0);
  const searching = query.trim().length > 0;
  const tocItems = current ? current.headings.filter((h) => h.level === 2 || h.level === 3) : [];
  const hasToc = current ? current.headings.some((h) => h.level === 2) : false;

  return (
    <>
      <PageHeader title="Bantuan" description={`Panduan penggunaan OMVI ERP sesuai peran Anda. Keterangan "saat ini" menunjukkan pengaturan yang sedang berlaku dan bisa berubah setelah owner mengubahnya.`} />
      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8">
        <aside className="min-w-0 space-y-4">
          <Field label="Cari panduan">
            {(id) => (
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-soft" aria-hidden />
                <Input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari judul atau bagian…" className="pl-9" />
              </div>
            )}
          </Field>

          {searching ? (
            <nav aria-label="Hasil pencarian">
              <p className={GROUP_LABEL_CLASS} aria-live="polite">
                {hits.length} hasil
              </p>
              {hits.length === 0 ? (
                <p className="px-2 text-sm text-ink-muted">Tidak ada yang cocok. Coba kata kunci lain, misalnya &quot;isolir&quot; atau &quot;kuitansi&quot;.</p>
              ) : (
                <ul className="space-y-1">
                  {hits.map((h) => (
                    <li key={`${h.slug}#${h.heading?.id ?? ""}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          open(h.slug, h.heading?.id ?? null);
                        }}
                        className="block min-h-11 w-full rounded-chip px-2 py-1.5 text-left text-sm transition-colors hover:bg-surface-raised"
                      >
                        <span className="block font-medium text-ink">{h.heading ? h.heading.text : h.title}</span>
                        {h.heading && <span className="block text-xs text-ink-muted">{h.title}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </nav>
          ) : (
            <>
              {/* HP dan tablet: daftar panduan dilipat; isi panduan yang sedang dibuka tetap jadi titik fokus */}
              <Button variant="outline" className="w-full justify-between lg:hidden" aria-expanded={guidesOpen} aria-controls={guidesId} onClick={() => setGuidesOpen((o) => !o)}>
                <span className="min-w-0 truncate">{guidesOpen ? "Tutup daftar panduan" : "Pilih panduan lain"}</span>
                <ChevronDown className={cn("size-4 shrink-0", guidesOpen && "rotate-180")} aria-hidden />
              </Button>
              <nav id={guidesId} aria-label="Daftar panduan" className={cn("space-y-4", !guidesOpen && "max-lg:hidden")}>
                {grouped.map(({ group, items }) => (
                  <div key={group}>
                    <p className={GROUP_LABEL_CLASS}>{GROUP_LABELS[group]}</p>
                    <ul className="space-y-1">
                      {items.map((g) => {
                        const isCurrent = current?.slug === g.slug;
                        return (
                          <li key={g.slug}>
                            <button
                              type="button"
                              onClick={() => open(g.slug, null)}
                              aria-current={isCurrent ? "page" : undefined}
                              className={cn(
                                "block min-h-11 w-full rounded-chip px-2 py-1.5 text-left text-sm transition-colors",
                                isCurrent ? "bg-primary-subtle" : "hover:bg-surface-raised",
                              )}
                            >
                              <span className={cn("block text-ink", isCurrent ? "font-semibold" : "font-medium")}>{g.title}</span>
                              {/* Di atas tint primary-subtle ink-muted hanya 4,19:1, jadi item aktif memakai ink-soft (6,85:1) */}
                              <span className={cn("block text-xs", isCurrent ? "text-ink-soft" : "text-ink-muted")}>{g.summary}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </nav>
            </>
          )}
        </aside>

        <div className="min-w-0 xl:grid xl:grid-cols-[minmax(0,45rem)_13rem] xl:items-start xl:gap-8">
          {current && hasToc && (
            <nav
              aria-label="Daftar isi"
              className="mb-6 rounded-control border border-outline bg-surface p-2 xl:sticky xl:top-20 xl:order-2 xl:mb-0 xl:max-h-[calc(100dvh-6rem)] xl:overflow-y-auto xl:border-0 xl:p-0"
            >
              <Button variant="ghost" className="w-full justify-between xl:hidden" aria-expanded={tocOpen} aria-controls={tocId} onClick={() => setTocOpen((o) => !o)}>
                <span>Isi panduan ({tocItems.length} bagian)</span>
                <ChevronDown className={cn("size-4 shrink-0", tocOpen && "rotate-180")} aria-hidden />
              </Button>
              <p className={cn(GROUP_LABEL_CLASS, "hidden xl:block")}>Isi panduan</p>
              <ul id={tocId} className={cn("space-y-0.5 text-sm max-xl:mt-1", !tocOpen && "max-xl:hidden")}>
                {tocItems.map((h) => {
                  const here = section === h.id;
                  return (
                    <li key={h.id} className={cn(h.level === 3 && "pl-4")}>
                      <a
                        href={`#${headingDomId(h.id)}`}
                        aria-current={here ? "location" : undefined}
                        onClick={(e) => {
                          e.preventDefault();
                          jump(h.id);
                        }}
                        className={cn(
                          "flex min-h-8 items-center rounded-chip px-2 py-1 transition-colors pointer-coarse:min-h-11",
                          here ? "bg-surface-sunken font-semibold text-ink" : "text-primary-ink hover:bg-surface-raised hover:underline",
                          h.level === 2 && !here && "font-medium",
                        )}
                      >
                        {h.text}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          )}

          <article ref={articleRef} className="min-w-0 scroll-mt-4">
            {blocked && (
              <p role="status" className="mb-4 flex items-start gap-2 rounded-control bg-warning-tint px-3 py-2 text-sm text-warning-strong">
                <StatusGlyph shape="triangle" className="mt-1" />
                Panduan yang diminta tidak tersedia untuk peran Anda. Menampilkan panduan yang bisa dibuka.
              </p>
            )}
            {current ? (
              <MarkdownView blocks={current.blocks} ctx={ctx} />
            ) : (
              <EmptyState icon={<BookOpen className="size-8" />} title="Belum ada panduan">
                Panduan untuk peran Anda belum tersedia.
              </EmptyState>
            )}
          </article>
        </div>
      </div>
    </>
  );
}
