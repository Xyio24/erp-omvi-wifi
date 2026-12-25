import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownView, type MarkdownContext } from "../components/markdown";
import { GUIDES } from "../lib/help";
import { parseMarkdown } from "../lib/markdown";
import { HelpView } from "./help-view";

const noop = () => undefined;

const render = (roles: string[], props: { slug?: string; section?: string; initialQuery?: string } = {}) =>
  renderToStaticMarkup(<HelpView roles={roles} onOpen={noop} {...props} />);

const title = (slug: string) => GUIDES.find((g) => g.slug === slug)!.title;

describe("halaman Bantuan", () => {
  it("menampilkan judul halaman, daftar panduan, daftar isi, dan isi panduan", () => {
    const html = render(["kasir"], { slug: "kasir" });
    expect(html).toContain("Bantuan");
    // kolom cari punya label yang terlihat (R-39), bukan aria-label tersembunyi
    const label = html.match(/<label for="([^"]+)"[^>]*>Cari panduan<\/label>/);
    expect(label).not.toBeNull();
    expect(html).toContain(`id="${label![1]}"`);
    expect(html).toContain('aria-label="Daftar panduan"');
    expect(html).toContain('aria-label="Daftar isi"');
    // judul panduan di daftar dan di isi, bagian dengan id jangkar
    expect(html).toContain(title("kasir"));
    expect(html).toContain('id="bantuan-mencatat-pembayaran"');
    expect(html).toContain("Simpan pembayaran");
  });

  it("membuka panduan umum Mulai cepat bila tidak ada panduan dipilih", () => {
    const html = render(["teknisi"]);
    expect(html).toContain('id="bantuan-masuk-ke-aplikasi"');
    expect(html).toContain(title("mulai-cepat"));
  });

  it("kasir hanya melihat panduan umum dan panduan Kasir di daftar", () => {
    const html = render(["kasir"]);
    for (const slug of ["mulai-cepat", "faq", "istilah", "kasir"]) expect(html, slug).toContain(title(slug));
    for (const slug of ["owner", "super-admin", "teknisi", "noc", "sales"]) expect(html, slug).not.toContain(`>${title(slug)}<`);
  });

  it("owner dan super admin melihat semua panduan", () => {
    for (const role of ["owner", "super_admin"]) {
      const html = render([role]);
      for (const g of GUIDES) expect(html, `${role}: ${g.slug}`).toContain(`>${g.title}<`);
    }
  });

  it("panduan peran lain tidak bisa dibuka lewat alamat; tampil peringatan dan panduan umum", () => {
    const html = render(["kasir"], { slug: "owner" });
    expect(html).toContain("tidak tersedia untuk peran Anda");
    expect(html).not.toContain("Memantau bisnis setiap hari");
    expect(html).toContain('id="bantuan-masuk-ke-aplikasi"');
  });

  it("pencarian menampilkan hasil dari judul dan bagian, hanya dari panduan yang boleh dilihat", () => {
    const kasir = render(["kasir"], { initialQuery: "setoran" });
    expect(kasir).toContain('aria-label="Hasil pencarian"');
    expect(kasir).toContain("Setoran kasir");
    const none = render(["kasir"], { initialQuery: "rotasi password" });
    expect(none).toContain("0 hasil");
    expect(none).toContain("Tidak ada yang cocok");
    // owner melihat bagian di panduan NOC
    expect(render(["owner"], { initialQuery: "rotasi password" })).toContain("Rotasi password PPPoE");
  });

  it("satu h1 per halaman: judul panduan menjadi h2, id bagian tetap", () => {
    const html = render(["kasir"], { slug: "kasir" });
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Bantuan<\/h1>/);
    expect(html).toMatch(new RegExp(`<h2[^>]*>${title("kasir")}</h2>`));
    expect(html).toMatch(/<h3 id="bantuan-mencatat-pembayaran"/);
  });

  it("daftar isi: tautan ke setiap bagian, tombol lipat untuk layar kecil, bagian yang dituju ditandai", () => {
    const html = render(["kasir"], { slug: "kasir", section: "mencatat-pembayaran" });
    expect(html).toContain('href="#bantuan-mencatat-pembayaran"');
    expect(html).toMatch(/aria-current="location"[^>]*>[^<]*<\/a>/);
    expect(html).toMatch(/Isi panduan \(\d+ bagian\)/);
    expect(html).toContain('aria-expanded="false"');
  });

  it("di HP daftar panduan dilipat di balik tombol, tetapi tetap satu daftar di DOM", () => {
    const html = render(["kasir"], { slug: "kasir" });
    expect(html).toContain("Pilih panduan lain");
    expect(html.match(/aria-label="Daftar panduan"/g)).toHaveLength(1);
    expect(html.match(/aria-label="Daftar isi"/g)).toHaveLength(1);
  });

  it("panduan Kasir menyebut tombol sebenarnya di aplikasi", () => {
    const html = render(["kasir"], { slug: "kasir" });
    for (const label of ["Konfirmasi pembayaran", "Tandai terkirim", "Setoran kasir", "Isolir terpilih"]) expect(html, label).toContain(label);
  });
});

const ctx: MarkdownContext = { canOpenGuide: (s) => s === "kasir", onOpenGuide: noop, onJump: noop };
const md = (source: string) => renderToStaticMarkup(<MarkdownView blocks={parseMarkdown(source)} ctx={ctx} />);

describe("penampil markdown", () => {
  it("HTML mentah di-escape, tidak pernah menjadi elemen", () => {
    const html = md('<script>alert(1)</script>\n\n<img src=x onerror="alert(1)">\n\nteks <b onclick="x()">tebal</b> & lain-lain');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b ");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&amp; lain-lain");
  });

  it("HTML di dalam kode, tabel, dan judul juga di-escape", () => {
    const html = md("# <i>Judul</i>\n\n`<script>`\n\n| A |\n|---|\n| <iframe src=x> |\n\n```\n<script>alert(1)</script>\n```");
    expect(html).not.toMatch(/<(script|iframe|i)[ >]/);
    expect(html).toContain("&lt;iframe src=x&gt;");
  });

  it.each(["javascript:alert(1)", "JAVASCRIPT:alert(1)", " javascript:alert(1)", "<javascript:alert(1)>", "data:text/html,<script>alert(1)</script>", "vbscript:x", "//evil.example.test", "file:///etc/passwd"])(
    "tautan berbahaya %j tidak menjadi <a>, hanya teksnya yang tampil",
    (href) => {
      const html = md(`[klik saya](${href})`);
      expect(html).not.toContain("<a ");
      expect(html).not.toContain("href=");
      expect(html).not.toMatch(/javascript:/i);
      expect(html).toContain("klik saya");
    },
  );

  it("tautan http(s) dibuka di tab baru dengan rel noopener noreferrer", () => {
    const html = md("[Dokumen](https://example.test/panduan?a=1&b=2)");
    expect(html).toContain('href="https://example.test/panduan?a=1&amp;b=2"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("tautan antarpanduan: aktif bila panduan boleh dibuka, teks biasa bila tidak", () => {
    const ok = md("[Kasir](kasir.md#mencatat-pembayaran)");
    expect(ok).toContain('href="/bantuan?p=kasir&amp;b=mencatat-pembayaran"');
    const denied = md("[Owner](owner.md)");
    expect(denied).not.toContain("<a ");
    expect(denied).toContain("tidak tersedia untuk peran Anda");
  });

  it("judul markdown diturunkan satu tingkat (# menjadi h2) tanpa mengubah id", () => {
    const html = md("# Judul\n\n## Bagian satu\n\n### Sub\n\n#### Rinci");
    expect(html).not.toContain("<h1");
    expect(html).toContain('<h2 id="bantuan-judul"');
    expect(html).toContain('<h3 id="bantuan-bagian-satu"');
    expect(html).toContain('<h4 id="bantuan-sub"');
    expect(html).toContain('<h5 id="bantuan-rinci"');
  });

  it("badan panduan 16px pada lebar baca 720px", () => {
    const html = md("Paragraf biasa.");
    expect(html).toContain("max-w-read");
    expect(html).toMatch(/<p class="[^"]*text-base/);
  });

  it("gambar tidak dirender", () => {
    const html = md("![x](https://example.test/a.png)");
    expect(html).not.toContain("<img");
  });

  it("daftar, tabel, dan kode dirender sebagai elemen semantik", () => {
    const html = md("1. satu\n2. dua\n\n- a\n- b\n\n| H1 | H2 |\n|---|---|\n| x | y |\n\n```\nkode\n```");
    expect(html).toContain("<ol");
    expect(html).toContain("<ul");
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain("<pre");
  });
});
