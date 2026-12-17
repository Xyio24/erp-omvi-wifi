/**
 * Menampilkan pohon markdown (lib/markdown.ts) sebagai elemen React.
 * Tidak memakai dangerouslySetInnerHTML: semua teks di-escape oleh React, dan tautan hanya yang lolos classifyHref
 * (http/https, jalur relatif, tautan antarpanduan, jangkar). Tautan yang tidak aman tampil sebagai teks biasa.
 */
import { Fragment, type ReactNode } from "react";
import { classifyHref, type Block, type Inline } from "../lib/markdown";
import { helpPath } from "../lib/help-path";
import { cn } from "../lib/utils";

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

function Link({ href, children, ctx }: { href: string; children: ReactNode; ctx: MarkdownContext }) {
  const target = classifyHref(href);
  if (!target) return <span className="text-slate-700">{children}</span>;

  const cls = "font-medium text-brand-700 underline decoration-brand-300 underline-offset-2 hover:text-brand-900";
  switch (target.kind) {
    case "external":
      return (
        <a href={target.href} target="_blank" rel="noopener noreferrer" className={cls}>
          {children}
        </a>
      );
    case "anchor":
      return (
        <a
          href={`#${headingDomId(target.id)}`}
          className={cls}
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
          <span className="text-slate-700" title="Panduan ini tidak tersedia untuk peran Anda">
            {children}
          </span>
        );
      }
      return (
        <a
          href={helpPath(target.slug, target.section ?? undefined)}
          className={cls}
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
        <a href={target.href} className={cls}>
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
              <code key={i} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">
                {n.v}
              </code>
            );
          case "strong":
            return (
              <strong key={i} className="font-semibold text-slate-900">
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

const HEADING_CLASS = {
  1: "mb-3 text-2xl font-semibold tracking-tight text-slate-900",
  2: "mb-2 mt-8 border-b border-slate-200 pb-1.5 text-lg font-semibold text-slate-900",
  3: "mb-1.5 mt-6 text-base font-semibold text-slate-900",
  4: "mb-1 mt-4 text-sm font-semibold uppercase tracking-wide text-slate-600",
} as const;

function Blocks({ blocks, ctx, tight = false }: { blocks: readonly Block[]; ctx: MarkdownContext; tight?: boolean }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "heading": {
            const Tag = `h${b.level}` as "h1" | "h2" | "h3" | "h4";
            return (
              <Tag key={i} id={headingDomId(b.id)} className={cn(HEADING_CLASS[b.level], "scroll-mt-4")}>
                <Inlines nodes={b.c} ctx={ctx} />
              </Tag>
            );
          }
          case "paragraph":
            return (
              <p key={i} className={cn("text-sm leading-relaxed text-slate-700", !tight && "my-3")}>
                <Inlines nodes={b.c} ctx={ctx} />
              </p>
            );
          case "list": {
            const Tag = b.ordered ? "ol" : "ul";
            return (
              <Tag
                key={i}
                start={b.ordered && b.start !== 1 ? b.start : undefined}
                className={cn("my-3 space-y-1.5 pl-6 text-sm leading-relaxed text-slate-700", b.ordered ? "list-decimal" : "list-disc", tight && "my-1.5")}
              >
                {b.items.map((item, j) => {
                  const [head, ...rest] = item.blocks;
                  return (
                    <li key={j} className={item.checked !== undefined ? "list-none" : undefined}>
                      {item.checked !== undefined && (
                        <span aria-hidden className="mr-1.5 inline-block -ml-6 w-4 text-slate-500">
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
            return (
              <blockquote key={i} className="my-3 border-l-4 border-brand-200 bg-brand-50/50 px-4 py-1 text-slate-700">
                <Blocks blocks={b.blocks} ctx={ctx} />
              </blockquote>
            );
          case "code":
            return (
              <pre key={i} className="my-3 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs leading-relaxed text-slate-100">
                <code>{b.v}</code>
              </pre>
            );
          case "table":
            return (
              <div key={i} className="my-4 overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                    <tr>
                      {b.head.map((cell, j) => (
                        <th key={j} className="px-3 py-2 font-semibold" style={{ textAlign: b.align[j] ?? undefined }}>
                          <Inlines nodes={cell} ctx={ctx} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {b.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, j) => (
                          <td key={j} className="px-3 py-2 align-top" style={{ textAlign: b.align[j] ?? undefined }}>
                            <Inlines nodes={cell} ctx={ctx} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "hr":
            return <hr key={i} className="my-6 border-slate-200" />;
        }
      })}
    </>
  );
}

/** Isi panduan; `blocks` dari parseMarkdown. */
export function MarkdownView({ blocks, ctx, className }: { blocks: readonly Block[]; ctx: MarkdownContext; className?: string }) {
  return (
    <div className={cn("max-w-3xl", className)}>
      <Blocks blocks={blocks} ctx={ctx} />
    </div>
  );
}
