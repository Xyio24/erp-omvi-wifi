/**
 * Menampilkan pohon markdown (lib/markdown.ts) sebagai elemen React.
 * Tidak memakai dangerouslySetInnerHTML: semua teks di-escape oleh React, dan tautan hanya yang lolos classifyHref
 * (http/https, jalur relatif, tautan antarpanduan, jangkar). Tautan yang tidak aman tampil sebagai teks biasa.
 *
 * Tampilan baca (gelombang 7): badan 16px dengan tinggi baris longgar pada lebar baca 720px (max-w-read), karena
 * panduan dibaca panjang, bukan dipindai. Judul markdown diturunkan satu tingkat (# menjadi h2, ## menjadi h3, dst.):
 * h1 halaman adalah judul "Bantuan" di PageHeader, jadi satu halaman tetap punya tepat satu h1. Id judul tidak berubah.
 */
import { Fragment, type ReactNode } from "react";
import { classifyHref, type Block, type Inline } from "../lib/markdown";
import { helpPath } from "../lib/help-path";
import { cn } from "../lib/utils";
import { TableScroll } from "./ui";

/** Id elemen judul di halaman (diberi awalan agar tidak bentrok dengan id lain di aplikasi). */
export const headingDomId = (id: string) => `bantuan-${id}`;

export interface MarkdownContext {
  /** Panduan boleh dibuka oleh pengguna ini? Tautan ke panduan yang tidak tersedia tampil sebagai teks. */
  canOpenGuide: (slug: string) => boolean;
  /** Pindah ke panduan (dan bagian) lain. */
  onOpenGuide: (slug: string, section: string | null) => void;
  /** Lompat ke bagian di panduan yang sedang dibuka. */
  onJump: (id: string) => void;
}

/** Tautan di dalam kalimat: warna tautan (5,57:1 di putih) plus garis bawah, jadi tidak dibedakan warna saja. */
const LINK_CLASS = "font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active";

function Link({ href, children, ctx }: { href: string; children: ReactNode; ctx: MarkdownContext }) {
  const target = classifyHref(href);
  if (!target) return <span className="text-ink">{children}</span>;

  switch (target.kind) {
    case "external":
      return (
        <a href={target.href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {children}
        </a>
      );
    case "anchor":
      return (
        <a
          href={`#${headingDomId(target.id)}`}
          className={LINK_CLASS}
          onClick={(e) => {
            e.preventDefault();
            ctx.onJump(target.id);
          }}
        >
          {children}
        </a>
      );
    case "guide":
      if (!ctx.canOpenGuide(target.slug)) {
        return (
          <span className="text-ink" title="Panduan ini tidak tersedia untuk peran Anda">
            {children}
          </span>
        );
      }
      return (
        <a
          href={helpPath(target.slug, target.section ?? undefined)}
          className={LINK_CLASS}
          onClick={(e) => {
            e.preventDefault();
            ctx.onOpenGuide(target.slug, target.section);
          }}
        >
          {children}
        </a>
      );
    case "path":
      return (
        <a href={target.href} className={LINK_CLASS}>
          {children}
        </a>
      );
  }
}

function Inlines({ nodes, ctx }: { nodes: readonly Inline[]; ctx: MarkdownContext }) {
  return (
    <>
      {nodes.map((n, i) => {
        switch (n.t) {
          case "text":
            return <Fragment key={i}>{n.v}</Fragment>;
          case "code":
            return (
              <code key={i} className="rounded-chip bg-surface-sunken px-1 py-0.5 font-mono text-[0.875em] text-ink">
                {n.v}
              </code>
            );
          case "strong":
            return (
              <strong key={i} className="font-semibold text-ink">
                <Inlines nodes={n.c} ctx={ctx} />
              </strong>
            );
          case "em":
            return (
              <em key={i}>
                <Inlines nodes={n.c} ctx={ctx} />
              </em>
            );
          case "link":
            return (
              <Link key={i} href={n.href} ctx={ctx}>
                <Inlines nodes={n.c} ctx={ctx} />
              </Link>
            );
        }
      })}
    </>
  );
}

/** Tingkat markdown -> tag HTML (turun satu tingkat; lihat komentar berkas). */
const HEADING_TAG = { 1: "h2", 2: "h3", 3: "h4", 4: "h5" } as const;

/**
 * Judul panduan 24px, bagian 20px dengan garis pemisah (batas bagian harus lebih kuat dari paragraf), sub-bagian
 * 18px, tingkat 4 16px. Wadah gulir (main) sudah memberi scroll-padding setinggi bilah atas kaca, jadi scroll-mt-4
 * hanya menambah jarak napas 16px di atas judul yang dituju (tidak dihitung dua kali).
 */
const HEADING_CLASS = {
  1: "mb-4 text-2xl font-semibold text-ink",
  2: "mt-10 mb-3 border-b border-outline pb-2 text-xl font-semibold text-ink",
  3: "mt-8 mb-2 text-lg font-semibold text-ink",
  4: "mt-6 mb-1 text-base font-semibold text-ink",
} as const;

const BODY = "text-base leading-relaxed text-ink";

function Blocks({ blocks, ctx, tight = false }: { blocks: readonly Block[]; ctx: MarkdownContext; tight?: boolean }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "heading": {
            const Tag = HEADING_TAG[b.level];
            return (
              <Tag key={i} id={headingDomId(b.id)} className={cn(HEADING_CLASS[b.level], "scroll-mt-4")}>
                <Inlines nodes={b.c} ctx={ctx} />
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={i} className={cn(BODY, !tight && "my-4")}>
                <Inlines nodes={b.c} ctx={ctx} />
              </p>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag
                key={i}
                start={b.ordered && b.start !== 1 ? b.start : undefined}
                className={cn("my-4 space-y-2 pl-6", BODY, b.ordered ? "list-decimal" : "list-disc", tight && "my-2")}
              >
                {b.items.map((item, j) => {
                  const [head, ...rest] = item.blocks;
                  return (
                    <li key={j} className={item.checked !== undefined ? "list-none" : undefined}>
                      {item.checked !== undefined && (
                        <span aria-hidden className="mr-1.5 -ml-6 inline-block w-4 text-ink-muted">
                          {item.checked ? "☑" : "☐"}
                        </span>
                      )}
                      {head?.t === "paragraph" ? <Inlines nodes={head.c} ctx={ctx} /> : head && <Blocks blocks={[head]} ctx={ctx} tight />}
                      {rest.length > 0 && <Blocks blocks={rest} ctx={ctx} tight />}
                    </li>
                  );
                })}
              </Tag>
            );
          }
          case "quote":
            // Catatan di panduan: tint info (ink 16,08:1), bukan garis warna di kiri
            return (
              <blockquote key={i} className="my-4 rounded-control bg-primary-subtle px-4 py-1 [&_p]:my-3">
                <Blocks blocks={b.blocks} ctx={ctx} />
              </blockquote>
            );
          case "code":
            return (
              <pre key={i} tabIndex={0} className="my-4 overflow-x-auto rounded-control border border-outline bg-surface-raised p-3 font-mono text-sm leading-relaxed text-ink">
                <code>{b.v}</code>
              </pre>
            );
          case "table":
            return (
              <TableScroll key={i} label="Tabel panduan" className="my-5">
                <table className="w-full border-collapse text-left text-sm text-ink">
                  <thead className="bg-surface-raised">
                    <tr>
                      {b.head.map((cell, j) => (
                        <th key={j} scope="col" className="border-b border-outline px-3 py-2 text-xs font-semibold text-ink-muted" style={{ textAlign: b.align[j] ?? undefined }}>
                          <Inlines nodes={cell} ctx={ctx} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline">
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, j) => (
                          <td key={j} className="px-3 py-2 align-top leading-relaxed" style={{ textAlign: b.align[j] ?? undefined }}>
                            <Inlines nodes={cell} ctx={ctx} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            );
          case "hr":
            return <hr key={i} className="my-8 border-outline" />;
        }
      })}
    </>
  );
}

/** Isi panduan; `blocks` dari parseMarkdown. Lebar baca 720px. */
export function MarkdownView({ blocks, ctx, className }: { blocks: readonly Block[]; ctx: MarkdownContext; className?: string }) {
  return (
    <div className={cn("max-w-read", className)}>
      <Blocks blocks={blocks} ctx={ctx} />
    </div>
  );
}
