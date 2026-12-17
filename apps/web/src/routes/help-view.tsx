/**
 * Tampilan halaman Bantuan (murni, tanpa router/query supaya mudah diuji): daftar panduan yang disaring menurut peran,
 * pencarian judul/bagian, daftar isi, dan isi panduan dari docs/panduan/*.md (dibundel saat build).
 */
import { BookOpen, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MarkdownView, headingDomId, type MarkdownContext } from "../components/markdown";
import { EmptyState, Input, PageHeader } from "../components/ui";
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

export function HelpView({ roles, slug, section, onOpen, guides = GUIDES, initialQuery = "" }: HelpViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const visible = useMemo(() => guidesForRoles(guides, roles), [guides, roles]);
  const requested = findGuide(guides, slug);
  const blocked = Boolean(requested) && !findGuide(visible, slug);
  const current = findGuide(visible, slug) ?? findGuide(visible, DEFAULT_GUIDE) ?? visible[0];
  const hits = useMemo(() => searchGuides(visible, query), [visible, query]);
  const articleRef = useRef<HTMLElement>(null);

  // Pindah panduan/bagian: gulir ke bagian yang dituju, atau ke awal panduan.
  useEffect(() => {
    if (section) {
      const el = document.getElementById(headingDomId(section));
      if (el) {
        el.scrollIntoView({ block: "start" });
        return;
      }
    }
    articleRef.current?.scrollIntoView({ block: "start" });
  }, [current?.slug, section]);

  const jump = useCallback(
    (id: string) => {
      if (current) onOpen(current.slug, id);
    },
    [current, onOpen],
  );

  const ctx: MarkdownContext = useMemo(
    () => ({
      canOpenGuide: (s) => Boolean(findGuide(visible, s)),
      onOpenGuide: onOpen,
      onJump: jump,
    }),
    [visible, onOpen, jump],
  );

  const grouped = (["umum", "peran"] as const).map((g) => ({ group: g, items: visible.filter((x) => x.group === g) })).filter((g) => g.items.length > 0);
  const searching = query.trim().length > 0;

  return (
    <>
      <PageHeader title="Bantuan" description={`Panduan penggunaan OMVI ERP sesuai peran Anda. Keterangan "saat ini" menunjukkan pengaturan yang sedang berlaku dan bisa berubah setelah owner mengubahnya.`} />
      <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside className="space-y-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari judul atau bagian…"
              aria-label="Cari panduan"
              className="pl-9"
            />
          </div>

          {searching ? (
            <nav aria-label="Hasil pencarian">
              <p className="mb-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{hits.length} hasil</p>
              {hits.length === 0 ? (
                <p className="px-1 text-sm text-slate-500">Tidak ada yang cocok. Coba kata kunci lain, misalnya &quot;isolir&quot; atau &quot;kuitansi&quot;.</p>
              ) : (
                <ul className="space-y-1">
                  {hits.map((h) => (
                    <li key={`${h.slug}#${h.heading?.id ?? ""}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          onOpen(h.slug, h.heading?.id ?? null);
                        }}
                        className="block w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100"
                      >
                        <span className="block font-medium text-slate-900">{h.heading ? h.heading.text : h.title}</span>
                        {h.heading && <span className="block text-xs text-slate-500">{h.title}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </nav>
          ) : (
            <nav aria-label="Daftar panduan" className="space-y-4">
              {grouped.map(({ group, items }) => (
                <div key={group}>
                  <p className="mb-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{GROUP_LABELS[group]}</p>
                  <ul className="space-y-1">
                    {items.map((g) => (
                      <li key={g.slug}>
                        <button
                          type="button"
                          onClick={() => onOpen(g.slug, null)}
                          aria-current={current?.slug === g.slug ? "page" : undefined}
                          className={cn(
                            "block w-full rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-slate-100",
                            current?.slug === g.slug && "bg-brand-50 ring-1 ring-brand-200",
                          )}
                        >
                          <span className="block font-medium text-slate-900">{g.title}</span>
                          <span className={cn("block text-xs", current?.slug === g.slug ? "text-ink-soft" : "text-slate-500")}>{g.summary}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </nav>
          )}
        </aside>

        <article ref={articleRef} className="min-w-0 scroll-mt-4">
          {blocked && (
            <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Panduan yang diminta tidak tersedia untuk peran Anda. Menampilkan panduan yang bisa dibuka.
            </p>
          )}
          {current ? (
            <>
              {current.headings.some((h) => h.level === 2) && (
                <nav aria-label="Daftar isi" className="mb-6 max-w-3xl rounded-xl border border-slate-200 bg-white p-4">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Isi panduan</p>
                  <ul className="columns-1 gap-6 text-sm sm:columns-2">
                    {current.headings
                      .filter((h) => h.level === 2 || h.level === 3)
                      .map((h) => (
                        <li key={h.id} className={cn("break-inside-avoid py-0.5", h.level === 3 && "pl-4")}>
                          <a
                            href={`#${headingDomId(h.id)}`}
                            onClick={(e) => {
                              e.preventDefault();
                              jump(h.id);
                            }}
                            className={cn("text-brand-700 hover:underline", h.level === 2 && "font-medium")}
                          >
                            {h.text}
                          </a>
                        </li>
                      ))}
                  </ul>
                </nav>
              )}
              <MarkdownView blocks={current.blocks} ctx={ctx} />
            </>
          ) : (
            <EmptyState icon={<BookOpen className="size-8" />} title="Belum ada panduan">
              Panduan untuk peran Anda belum tersedia.
            </EmptyState>
          )}
        </article>
      </div>
    </>
  );
}
