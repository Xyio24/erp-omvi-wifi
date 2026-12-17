/**
 * Parser markdown kecil untuk halaman Bantuan (murni, tanpa dependensi, tanpa DOM).
 *
 * Aman karena hanya menghasilkan pohon data (AST), bukan HTML:
 * - HTML mentah tidak pernah ditafsirkan; tanda "<" dan ">" menjadi teks biasa (React yang melakukan escape saat dirender);
 * - tautan hanya http(s), tautan relatif di dalam aplikasi, atau jangkar "#bagian" (lihat classifyHref); selain itu
 *   (javascript:, data:, vbscript:, file:, protokol-relatif "//host", dsb.) ditolak dan hanya teksnya yang tampil;
 * - gambar tidak dirender (hanya teks alternatifnya).
 *
 * Yang didukung: judul (#..####), paragraf, daftar bertingkat (berbutir, bernomor, kotak centang), kutipan,
 * blok kode berpagar, tabel, garis pemisah, serta di dalam teks: **tebal**, *miring*, `kode`, dan [tautan](url).
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong"; c: Inline[] }
  | { t: "em"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] };

export interface ListItem {
  /** Kotak centang "- [ ]" / "- [x]"; undefined = butir biasa. */
  checked?: boolean;
  /** Isi butir: blok pertama biasanya paragraf. */
  blocks: Block[];
}

export type TableAlign = "left" | "center" | "right" | null;

export type Block =
  | { t: "heading"; level: 1 | 2 | 3 | 4; id: string; text: string; c: Inline[] }
  | { t: "paragraph"; c: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "quote"; blocks: Block[] }
  | { t: "code"; lang: string; v: string }
  | { t: "table"; align: TableAlign[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

// ---------------------------------------------------------------------------
// Pembantu
// ---------------------------------------------------------------------------

/** Teks biasa tanpa tanda markdown (untuk pencarian, id jangkar, dan judul). */
export function inlinePlain(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.t) {
        case "text":
        case "code":
          return n.v;
        default:
          return inlinePlain(n.c);
      }
    })
    .join("");
}

/** "Memvalidasi work order" -> "memvalidasi-work-order" (id jangkar yang stabil). */
export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim()
    .replace(/[\s-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "bagian";
}

// ---------------------------------------------------------------------------
// Tautan: hanya yang aman
// ---------------------------------------------------------------------------

export type HrefKind =
  | { kind: "external"; href: string }
  /** "kasir.md" atau "kasir.md#mencatat-pembayaran": berpindah ke panduan lain di halaman Bantuan. */
  | { kind: "guide"; slug: string; section: string | null }
  /** "#bagian": lompat di dalam panduan yang sedang dibuka. */
  | { kind: "anchor"; id: string }
  /** Jalur relatif di aplikasi, mis. "/penagihan". */
  | { kind: "path"; href: string };

const GUIDE_LINK = /^([a-z0-9][a-z0-9-]*)\.md(?:#([A-Za-z0-9_-]+))?$/;

/**
 * Menilai tujuan tautan. Mengembalikan null bila TIDAK aman (tautan tidak dibuat, hanya teksnya yang tampil).
 * Aturan: http/https saja untuk tautan luar; selain itu hanya jalur relatif tanpa skema, tanpa spasi/karakter kontrol,
 * tanpa backslash, dan bukan protokol-relatif ("//host").
 */
export function classifyHref(raw: string): HrefKind | null {
  const href = raw.trim();
  if (!href) return null;
  // Spasi dan karakter kontrol disisipkan penyerang untuk menyamarkan skema ("java\tscript:"), jadi tolak semuanya.
  if (/[\u0000- \u007f-\u009f\\]/.test(href)) return null;

  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(href);
  if (scheme) {
    const s = scheme[1]!.toLowerCase();
    if (s !== "http" && s !== "https") return null;
    try {
      const u = new URL(href);
      if (!u.hostname) return null;
      return { kind: "external", href: u.href };
    } catch {
      return null;
    }
  }
  // Tanpa skema tetapi ada titik dua di awal segmen pertama ("a:b") sudah ditangkap di atas; "//host" ditolak di sini.
  if (href.startsWith("//")) return null;

  if (href.startsWith("#")) {
    const id = href.slice(1);
    return /^[A-Za-z0-9_-]+$/.test(id) ? { kind: "anchor", id } : null;
  }
  const guide = GUIDE_LINK.exec(href);
  if (guide) return { kind: "guide", slug: guide[1]!, section: guide[2] ?? null };
  if (href.startsWith("/") || href.startsWith("./") || href.startsWith("../") || /^[A-Za-z0-9_.~-]/.test(href)) {
    return { kind: "path", href };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|<>~]/;

/** Indeks "]" yang menutup "[" di `start`, melewati kurung bersarang dan kode; -1 bila tidak ada. */
function matchBracket(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      const n = /^`+/.exec(src.slice(i))![0].length;
      const close = src.indexOf("`".repeat(n), i + n);
      if (close !== -1) i = close + n - 1;
      else i += n - 1;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

export function parseInline(src: string, allowLinks = true): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  let i = 0;
  const flush = () => {
    if (buf) {
      out.push({ t: "text", v: buf });
      buf = "";
    }
  };

  while (i < src.length) {
    const ch = src[i]!;

    if (ch === "\\" && i + 1 < src.length && ESCAPABLE.test(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const n = /^`+/.exec(src.slice(i))![0].length;
      const close = src.indexOf("`".repeat(n), i + n);
      if (close > i + n) {
        flush();
        let v = src.slice(i + n, close);
        if (v.length > 2 && v.startsWith(" ") && v.endsWith(" ")) v = v.slice(1, -1);
        out.push({ t: "code", v });
        i = close + n;
        continue;
      }
      buf += "`".repeat(n);
      i += n;
      continue;
    }

    if (ch === "*" && src[i + 1] === "*") {
      const close = src.indexOf("**", i + 2);
      if (close > i + 2) {
        flush();
        out.push({ t: "strong", c: parseInline(src.slice(i + 2, close), allowLinks) });
        i = close + 2;
        continue;
      }
    }

    if (ch === "*" && src[i + 1] !== "*" && src[i + 1] !== " " && src[i + 1] !== undefined) {
      let close = -1;
      for (let j = i + 1; j < src.length; j++) {
        if (src[j] === "\\") {
          j++;
          continue;
        }
        if (src[j] === "*" && src[j + 1] !== "*" && src[j - 1] !== " " && src[j - 1] !== "*" && j > i + 1) {
          close = j;
          break;
        }
      }
      if (close !== -1) {
        flush();
        out.push({ t: "em", c: parseInline(src.slice(i + 1, close), allowLinks) });
        i = close + 1;
        continue;
      }
    }

    const isImage = ch === "!" && src[i + 1] === "[";
    if (ch === "[" || isImage) {
      const open = isImage ? i + 1 : i;
      const close = matchBracket(src, open);
      if (close !== -1 && src[close + 1] === "(") {
        const end = src.indexOf(")", close + 2);
        if (end !== -1) {
          const label = src.slice(open + 1, close);
          // "[teks](url "judul")": ambil url saja
          const url = src.slice(close + 2, end).trim().split(/\s+/)[0] ?? "";
          flush();
          if (isImage || !allowLinks) {
            // Gambar tidak dirender; teks alternatif saja.
            out.push(...parseInline(label, false));
          } else {
            out.push({ t: "link", href: url, c: parseInline(label, false) });
          }
          i = end + 1;
          continue;
        }
      }
    }

    buf += ch;
    i++;
  }
  flush();
  return mergeText(out);
}

function mergeText(nodes: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    const last = out.at(-1);
    if (n.t === "text" && last?.t === "text") last.v += n.v;
    else out.push(n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Blok
// ---------------------------------------------------------------------------

const LIST_RE = /^( *)([-*+]|\d{1,9}[.)]) +(.*)$/;
const FENCE_RE = /^ *(```+|~~~+) *([\w+-]*) *$/;
const HEADING_RE = /^ {0,3}(#{1,4}) +(.*?) *#* *$/;
const HR_RE = /^ {0,3}(-{3,}|\*{3,}|_{3,}) *$/;
const TABLE_SEP_RE = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;

const isBlank = (l: string) => l.trim() === "";
const indentOf = (l: string) => /^ */.exec(l)![0].length;

function splitCells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function startsTable(lines: string[], i: number): boolean {
  const l = lines[i] ?? "";
  const next = lines[i + 1];
  return l.includes("|") && next !== undefined && TABLE_SEP_RE.test(next) && next.includes("-") && next.includes("|");
}

/** Baris ini membuka blok baru (menghentikan paragraf)? */
function interruptsParagraph(lines: string[], i: number): boolean {
  const l = lines[i]!;
  return HEADING_RE.test(l) || FENCE_RE.test(l) || HR_RE.test(l) || /^ {0,3}>/.test(l) || LIST_RE.test(l) || startsTable(lines, i);
}

function parseBlocks(lines: string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ *${marker[0] === "`" ? "`" : "~"}{${marker.length},} *$`).test(lines[i]!)) body.push(lines[i++]!);
      i++; // pagar penutup (atau akhir berkas)
      out.push({ t: "code", lang: fence[2] ?? "", v: body.join("\n") });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const c = parseInline(heading[2]!);
      const text = inlinePlain(c);
      out.push({ t: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4, id: slugify(text), text, c });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) body.push(lines[i++]!.replace(/^ {0,3}> ?/, ""));
      out.push({ t: "quote", blocks: parseBlocks(body) });
      continue;
    }

    if (startsTable(lines, i)) {
      const head = splitCells(line).map((c) => parseInline(c));
      const align = splitCells(lines[i + 1]!).map((c): TableAlign => {
        const left = c.startsWith(":");
        const right = c.endsWith(":");
        return left && right ? "center" : right ? "right" : left ? "left" : null;
      });
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes("|")) {
        const cells = splitCells(lines[i++]!).map((c) => parseInline(c));
        while (cells.length < head.length) cells.push([]);
        rows.push(cells.slice(0, head.length));
      }
      out.push({ t: "table", align, head, rows });
      continue;
    }

    const li = LIST_RE.exec(line);
    if (li) {
      const res = parseList(lines, i);
      out.push(res.block);
      i = res.next;
      continue;
    }

    // Paragraf
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !interruptsParagraph(lines, i)) para.push(lines[i++]!.trim());
    out.push({ t: "paragraph", c: parseInline(para.join(" ")) });
  }
  return out;
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = LIST_RE.exec(lines[start]!)!;
  const base = first[1]!.length;
  const ordered = /\d/.test(first[2]!);
  const startNo = ordered ? Number.parseInt(first[2]!, 10) : 1;

  const raw: { head: string; rest: string[] }[] = [];
  let i = start;
  while (i < lines.length) {
    const l = lines[i]!;
    if (isBlank(l)) {
      // Baris kosong tetap di dalam daftar bila baris berikutnya masih butir sejajar atau lanjutan berindentasi
      let j = i + 1;
      while (j < lines.length && isBlank(lines[j]!)) j++;
      const nx = lines[j];
      if (nx === undefined) break;
      const nm = LIST_RE.exec(nx);
      const sameLevelItem = nm && nm[1]!.length === base && /\d/.test(nm[2]!) === ordered;
      const indented = indentOf(nx) > base;
      if (!(sameLevelItem || indented)) break;
      if (raw.length) raw.at(-1)!.rest.push(...lines.slice(i, j));
      i = j;
      continue;
    }
    const m = LIST_RE.exec(l);
    const ind = indentOf(l);
    if (m && ind === base) {
      // Jenis penanda berganti (bernomor <-> berbutir) di tingkat yang sama = daftar baru
      if (/\d/.test(m[2]!) !== ordered) break;
      raw.push({ head: m[3]!, rest: [] });
      i++;
      continue;
    }
    if (ind > base || (m && ind > base)) {
      raw.at(-1)?.rest.push(l);
      i++;
      continue;
    }
    // Baris tanpa indentasi tepat setelah butir: lanjutan teks (lazy) selama bukan awal blok lain
    if (!m && ind >= base && raw.length && !interruptsParagraph(lines, i)) {
      raw.at(-1)!.rest.push(" ".repeat(base + 2) + l.trim());
      i++;
      continue;
    }
    break;
  }

  const items: ListItem[] = raw.map((r) => {
    let head = r.head;
    let checked: boolean | undefined;
    const box = /^\[( |x|X)\] +/.exec(head);
    if (box) {
      checked = box[1] !== " ";
      head = head.slice(box[0].length);
    }
    const nonBlank = r.rest.filter((l) => !isBlank(l));
    const minIndent = nonBlank.length ? Math.min(...nonBlank.map(indentOf)) : 0;
    const body = [head, ...r.rest.map((l) => (isBlank(l) ? "" : l.slice(minIndent)))];
    return { checked, blocks: parseBlocks(body) };
  });
  return { block: { t: "list", ordered, start: startNo, items }, next: i };
}

/** Memberi id unik pada judul tingkat atas ("bagian", "bagian-2", ...). */
function assignHeadingIds(blocks: Block[]): void {
  const seen = new Map<string, number>();
  for (const b of blocks) {
    if (b.t !== "heading") continue;
    const n = seen.get(b.id) ?? 0;
    seen.set(b.id, n + 1);
    if (n > 0) b.id = `${b.id}-${n + 1}`;
  }
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n");
  const blocks = parseBlocks(lines);
  assignHeadingIds(blocks);
  return blocks;
}

export interface HeadingInfo {
  level: 1 | 2 | 3 | 4;
  id: string;
  text: string;
}

export function extractHeadings(blocks: readonly Block[]): HeadingInfo[] {
  return blocks.flatMap((b) => (b.t === "heading" ? [{ level: b.level, id: b.id, text: b.text }] : []));
}
