import { describe, expect, it } from "vitest";
import { classifyHref, extractHeadings, inlinePlain, parseInline, parseMarkdown, slugify, type Block, type Inline } from "./markdown";

const first = (md: string): Block => parseMarkdown(md)[0]!;

describe("slugify", () => {
  it("membuat id jangkar yang stabil", () => {
    expect(slugify("Memvalidasi work order")).toBe("memvalidasi-work-order");
    expect(slugify("Dry-run / live")).toBe("dry-run-live");
    expect(slugify("Mencatat pembayaran (Kasir)")).toBe("mencatat-pembayaran-kasir");
    expect(slugify("???")).toBe("bagian");
  });
});

describe("blok", () => {
  it("judul, paragraf, dan id judul unik", () => {
    const blocks = parseMarkdown("# Panduan\n\n## Langkah\n\nTeks **tebal** biasa.\n\n## Langkah\n");
    const headings = extractHeadings(blocks);
    expect(headings.map((h) => h.id)).toEqual(["panduan", "langkah", "langkah-2"]);
    const p = blocks[2]!;
    expect(p.t).toBe("paragraph");
  });

  it("daftar bernomor dan berbutir dengan butir bersarang", () => {
    const b = first("1. Satu\n2. Dua\n   - anak a\n   - anak b\n3. Tiga");
    expect(b.t).toBe("list");
    if (b.t !== "list") return;
    expect(b.ordered).toBe(true);
    expect(b.items).toHaveLength(3);
    const nested = b.items[1]!.blocks[1]!;
    expect(nested.t).toBe("list");
    if (nested.t === "list") expect(nested.items).toHaveLength(2);
  });

  it("daftar bernomor lalu daftar berbutir dipisah menjadi dua daftar", () => {
    const blocks = parseMarkdown("1. satu\n2. dua\n\n- a\n- b");
    expect(blocks.map((x) => (x.t === "list" ? (x.ordered ? "ol" : "ul") : x.t))).toEqual(["ol", "ul"]);
  });

  it("kotak centang", () => {
    const b = first("- [ ] belum\n- [x] sudah");
    if (b.t !== "list") throw new Error("bukan daftar");
    expect(b.items.map((i) => i.checked)).toEqual([false, true]);
  });

  it("tabel dengan sel kosong dan pipa yang di-escape", () => {
    const b = first("| A | B |\n|---|:-:|\n| 1 | x \\| y |\n| 2 |");
    if (b.t !== "table") throw new Error("bukan tabel");
    expect(b.align).toEqual([null, "center"]);
    expect(b.rows).toHaveLength(2);
    expect(inlinePlain(b.rows[0]![1]!)).toBe("x | y");
    expect(b.rows[1]![1]).toEqual([]);
  });

  it("blok kode berpagar tidak ditafsirkan", () => {
    const b = first("```sh\n# bukan judul\n**bukan tebal**\n```");
    expect(b).toEqual({ t: "code", lang: "sh", v: "# bukan judul\n**bukan tebal**" });
  });

  it("kutipan dan garis pemisah", () => {
    const blocks = parseMarkdown("> catatan\n\n---\n\nakhir");
    expect(blocks.map((x) => x.t)).toEqual(["quote", "hr", "paragraph"]);
  });

  it("daftar yang diikuti paragraf tanpa baris kosong tidak menelan blok berikutnya", () => {
    const blocks = parseMarkdown("- a\n- b\n\nParagraf\n\n## Judul");
    expect(blocks.map((x) => x.t)).toEqual(["list", "paragraph", "heading"]);
  });
});

describe("teks di dalam baris", () => {
  it("tebal, miring, kode, dan tautan", () => {
    const nodes = parseInline("a **b** *c* `d` [e](kasir.md#bayar)");
    expect(nodes.map((n) => n.t)).toEqual(["text", "strong", "text", "em", "text", "code", "text", "link"]);
    expect(inlinePlain(nodes)).toBe("a b c d e");
  });

  it("tanda di dalam kode tidak ditafsirkan", () => {
    expect(parseInline("`**x**`")).toEqual([{ t: "code", v: "**x**" }]);
  });

  it("garis bawah dalam nama tidak menjadi huruf miring", () => {
    expect(inlinePlain(parseInline("**ALARM_NOC** dan snake_case_nama"))).toBe("ALARM_NOC dan snake_case_nama");
  });

  it("escape dengan backslash", () => {
    expect(inlinePlain(parseInline("\\*bukan miring\\*"))).toBe("*bukan miring*");
  });
});

describe("keamanan: HTML mentah", () => {
  it("HTML tetap berupa teks (React yang meng-escape saat dirender)", () => {
    const blocks = parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\nteks <b>tebal</b>');
    for (const b of blocks) {
      expect(b.t).toBe("paragraph");
      if (b.t === "paragraph") expect(b.c.every((n) => n.t === "text")).toBe(true);
    }
    const p = blocks[0]!;
    if (p.t === "paragraph") expect(inlinePlain(p.c)).toBe("<script>alert(1)</script>");
  });

  it("gambar tidak dirender, hanya teks alternatif", () => {
    const nodes: Inline[] = parseInline("![logo](https://example.test/x.png)");
    expect(nodes).toEqual([{ t: "text", v: "logo" }]);
  });
});

describe("classifyHref", () => {
  it("menerima http(s)", () => {
    expect(classifyHref("https://example.test/a?b=1")).toEqual({ kind: "external", href: "https://example.test/a?b=1" });
    expect(classifyHref("http://example.test")).toEqual({ kind: "external", href: "http://example.test/" });
  });

  it("menerima jalur relatif, tautan panduan, dan jangkar", () => {
    expect(classifyHref("/penagihan")).toEqual({ kind: "path", href: "/penagihan" });
    expect(classifyHref("../docs/x")).toEqual({ kind: "path", href: "../docs/x" });
    expect(classifyHref("kasir.md")).toEqual({ kind: "guide", slug: "kasir", section: null });
    expect(classifyHref("admin-cs.md#memvalidasi-work-order")).toEqual({ kind: "guide", slug: "admin-cs", section: "memvalidasi-work-order" });
    expect(classifyHref("#bagian")).toEqual({ kind: "anchor", id: "bagian" });
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  javascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "mailto:a@test.local",
    "ftp://example.test/x",
    "//evil.example.test/x",
    "/\\evil.example.test",
    "\\\\evil.example.test",
    "&#106;avascript:alert(1)",
    "",
    "   ",
    "https://",
    "http://exa mple.test",
  ])("menolak %j", (href) => {
    expect(classifyHref(href)).toBeNull();
  });
});
