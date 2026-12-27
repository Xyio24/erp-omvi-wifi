import { describe, expect, it } from "vitest";
import { buildGuides, findGuide, GUIDE_DEFS, GUIDES, guidesForRoles, searchGuides, type GuideDef } from "./help";
import { HELP_TARGETS, helpPath, parseHelpSearch } from "./help-path";
import { classifyHref, type Block, type Inline } from "./markdown";

const slugs = (roles: string[]) => guidesForRoles(GUIDES, roles).map((g) => g.slug);

describe("panduan yang dibundel", () => {
  it("setiap panduan terdaftar ada berkasnya dan punya judul serta bagian", () => {
    expect(GUIDES.map((g) => g.slug)).toEqual(GUIDE_DEFS.map((d) => d.slug));
    for (const g of GUIDES) {
      expect(g.title, g.slug).not.toBe(g.slug);
      expect(g.headings.some((h) => h.level === 2), g.slug).toBe(true);
    }
  });

  it("mencakup semua peran: owner, super admin, admin/CS, kasir, teknisi, NOC, sales", () => {
    for (const s of ["owner", "super-admin", "admin-cs", "kasir", "teknisi", "noc", "sales", "mulai-cepat", "istilah", "faq"]) {
      expect(findGuide(GUIDES, s), s).toBeDefined();
    }
  });

  it("id bagian unik di dalam setiap panduan", () => {
    for (const g of GUIDES) {
      const ids = g.headings.map((h) => h.id);
      expect(new Set(ids).size, g.slug).toBe(ids.length);
    }
  });

  it("semua tautan di dalam panduan menuju tempat yang ada dan aman", () => {
    const problems: string[] = [];
    const inlines = (nodes: readonly Inline[], slug: string) => {
      for (const n of nodes) {
        if (n.t === "link") {
          const target = classifyHref(n.href);
          if (!target) problems.push(`${slug}: tautan tidak aman/tidak valid ${n.href}`);
          else if (target.kind === "guide") {
            const dest = findGuide(GUIDES, target.slug);
            if (!dest) problems.push(`${slug}: panduan tidak ada ${target.slug}`);
            else if (target.section && !dest.headings.some((h) => h.id === target.section)) problems.push(`${slug}: bagian tidak ada ${target.slug}#${target.section}`);
          } else if (target.kind === "anchor") {
            const own = findGuide(GUIDES, slug)!;
            if (!own.headings.some((h) => h.id === target.id)) problems.push(`${slug}: jangkar tidak ada #${target.id}`);
          } else if (target.kind === "path") problems.push(`${slug}: jalur relatif tak dikenal ${target.href}`);
        }
        if (n.t === "strong" || n.t === "em" || n.t === "link") inlines(n.c, slug);
      }
    };
    const blocks = (list: readonly Block[], slug: string) => {
      for (const b of list) {
        if (b.t === "paragraph" || b.t === "heading") inlines(b.c, slug);
        else if (b.t === "quote") blocks(b.blocks, slug);
        else if (b.t === "list") for (const item of b.items) blocks(item.blocks, slug);
        else if (b.t === "table") {
          for (const c of b.head) inlines(c, slug);
          for (const r of b.rows) for (const c of r) inlines(c, slug);
        }
      }
    };
    for (const g of GUIDES) blocks(g.blocks, g.slug);
    expect(problems).toEqual([]);
  });

  it("tautan ? kontekstual menuju panduan dan bagian yang benar-benar ada", () => {
    for (const [key, t] of Object.entries(HELP_TARGETS)) {
      const g = findGuide(GUIDES, t.guide);
      expect(g, key).toBeDefined();
      expect(g!.headings.some((h) => h.id === t.section), `${key} -> ${t.guide}#${t.section}`).toBe(true);
    }
  });

  it("tautan ? bisa dibuka oleh peran yang melihat halaman asalnya", () => {
    const can = (roles: string[], key: keyof typeof HELP_TARGETS) => slugs(roles).includes(HELP_TARGETS[key].guide);
    expect(can(["kasir"], "kasir")).toBe(true);
    expect(can(["kasir"], "penagihanKasir")).toBe(true);
    expect(can(["admin"], "validasi")).toBe(true);
    expect(can(["admin"], "penagihanAdmin")).toBe(true);
    expect(can(["admin"], "provisioning")).toBe(true);
    expect(can(["noc"], "provisioning")).toBe(true);
    expect(can(["super_admin"], "validasi")).toBe(true);
    // Impor Data hanya untuk owner dan super admin, dan keduanya selalu melihat panduan Owner
    expect(can(["owner"], "imporData")).toBe(true);
    expect(can(["super_admin"], "imporData")).toBe(true);
  });
});

describe("saringan panduan menurut peran", () => {
  const general = ["mulai-cepat", "faq", "istilah"];

  it("owner dan super admin melihat semuanya", () => {
    expect(slugs(["owner"])).toHaveLength(GUIDE_DEFS.length);
    expect(slugs(["super_admin"])).toHaveLength(GUIDE_DEFS.length);
    expect(slugs(["kasir", "owner"])).toHaveLength(GUIDE_DEFS.length);
  });

  it("kasir hanya melihat panduan umum dan panduan Kasir", () => {
    expect(slugs(["kasir"]).sort()).toEqual([...general, "kasir"].sort());
  });

  it("teknisi, NOC, dan sales melihat panduan umum dan miliknya saja", () => {
    expect(slugs(["teknisi"]).sort()).toEqual([...general, "teknisi"].sort());
    expect(slugs(["noc"]).sort()).toEqual([...general, "noc"].sort());
    expect(slugs(["sales"]).sort()).toEqual([...general, "sales"].sort());
  });

  it("admin melihat panduan kerja harian tetapi tidak panduan Owner dan Super Admin", () => {
    const admin = slugs(["admin"]);
    expect(admin).toEqual(expect.arrayContaining(["admin-cs", "kasir", "teknisi", "noc", "sales", ...general]));
    expect(admin).not.toContain("owner");
    expect(admin).not.toContain("super-admin");
  });

  it("gabungan peran memperluas daftar; tanpa peran hanya panduan umum", () => {
    expect(slugs(["kasir", "noc"])).toEqual(expect.arrayContaining(["kasir", "noc"]));
    expect(slugs(["kasir", "noc"])).not.toContain("teknisi");
    expect(slugs([]).sort()).toEqual([...general].sort());
  });

  it("peran sungguhan tidak pernah melihat panduan peran lain", () => {
    const fake: (GuideDef & { title: string })[] = [
      { slug: "a", title: "A", summary: "", roles: ["kasir"], group: "peran" },
      { slug: "b", title: "B", summary: "", roles: "all", group: "umum" },
    ];
    expect(guidesForRoles(fake, ["teknisi"]).map((g) => g.slug)).toEqual(["b"]);
  });
});

describe("pencarian", () => {
  const guides = buildGuides(
    {
      "/x/kasir.md": "# Panduan Kasir\n\n## Mencatat pembayaran\n\n### Kuitansi dan konfirmasi\n\n## Setoran kasir\n",
      "/x/noc.md": "# Panduan NOC\n\n## Alarm\n\n## Provisioning ONU\n",
      "/x/rahasia.md": "# Tidak terdaftar\n",
    },
    [
      { slug: "kasir", summary: "", roles: ["kasir"], group: "peran" },
      { slug: "noc", summary: "", roles: ["noc"], group: "peran" },
    ],
  );

  it("hanya memuat berkas yang terdaftar", () => {
    expect(guides.map((g) => g.slug)).toEqual(["kasir", "noc"]);
    expect(guides[0]!.title).toBe("Panduan Kasir");
  });

  it("mencari di judul panduan dan judul bagian, tanpa membedakan huruf besar kecil", () => {
    expect(searchGuides(guides, "noc")[0]).toEqual({ slug: "noc", title: "Panduan NOC" });
    const hits = searchGuides(guides, "KUITANSI");
    expect(hits).toEqual([{ slug: "kasir", title: "Panduan Kasir", heading: { id: "kuitansi-dan-konfirmasi", text: "Kuitansi dan konfirmasi" } }]);
  });

  it("semua kata kunci harus cocok; kata kunci boleh mencakup judul panduan", () => {
    expect(searchGuides(guides, "kasir setoran").map((h) => h.heading?.id)).toEqual(["setoran-kasir"]);
    expect(searchGuides(guides, "alarm provisioning")).toEqual([]);
  });

  it("kueri kosong atau tanpa hasil menghasilkan daftar kosong", () => {
    expect(searchGuides(guides, "   ")).toEqual([]);
    expect(searchGuides(guides, "zzzz")).toEqual([]);
  });

  it("panduan yang tidak boleh dilihat tidak ikut dicari bila daftar sudah disaring", () => {
    const visible = guidesForRoles(guides, ["kasir"]);
    expect(searchGuides(visible, "alarm")).toEqual([]);
    expect(searchGuides(visible, "setoran")).toHaveLength(1);
  });
});

describe("alamat bantuan", () => {
  it("helpPath dan parseHelpSearch bolak-balik", () => {
    expect(helpPath("kasir", "mencatat-pembayaran")).toBe("/bantuan?p=kasir&b=mencatat-pembayaran");
    expect(helpPath("faq")).toBe("/bantuan?p=faq");
    expect(parseHelpSearch({ p: "kasir", b: "mencatat-pembayaran" })).toEqual({ p: "kasir", b: "mencatat-pembayaran" });
  });

  it("nilai aneh pada parameter dibuang", () => {
    expect(parseHelpSearch({ p: "../etc/passwd", b: "a b" })).toEqual({});
    expect(parseHelpSearch({ p: 5, b: ["x"] })).toEqual({});
    expect(parseHelpSearch({ p: "KASIR" })).toEqual({});
  });
});
