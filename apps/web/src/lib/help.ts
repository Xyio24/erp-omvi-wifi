/**
 * Panduan pengguna di halaman Bantuan: berkas markdown dari docs/panduan/ dibundel saat build (import.meta.glob ?raw),
 * disaring menurut peran pengguna, dan bisa dicari lewat judul dan judul bagian.
 */
import { extractHeadings, inlinePlain, parseMarkdown, type Block, type HeadingInfo } from "./markdown";
import type { StaffRole } from "./types";

/** Semua berkas di docs/panduan (hanya yang terdaftar di GUIDE_DEFS yang dipakai; README.md diabaikan). */
const RAW_GUIDES = import.meta.glob("../../../../docs/panduan/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export interface GuideDef {
  slug: string;
  /** Ringkasan satu kalimat di daftar. */
  summary: string;
  /** Peran yang melihat panduan ini; "all" = semua peran. Owner dan super admin selalu melihat semuanya. */
  roles: readonly StaffRole[] | "all";
  /** Kelompok di daftar. */
  group: "umum" | "peran";
}

/** Urutan di sini = urutan di daftar. */
export const GUIDE_DEFS: readonly GuideDef[] = [
  { slug: "mulai-cepat", summary: "Masuk, menu, dan hal yang perlu diketahui sejak awal.", roles: "all", group: "umum" },
  { slug: "faq", summary: "Jawaban singkat untuk masalah yang sering muncul.", roles: "all", group: "umum" },
  { slug: "istilah", summary: "Arti PSB, RK, ODP, PON, redaman, isolir, FASUM, dry-run, dan lainnya.", roles: "all", group: "umum" },
  { slug: "owner", summary: "Memantau bisnis, keputusan, dan menyalakan fitur yang masih mati.", roles: ["owner"], group: "peran" },
  { slug: "super-admin", summary: "Validasi work order, pengaturan, akun, dan kesehatan sistem.", roles: ["super_admin"], group: "peran" },
  { slug: "admin-cs", summary: "Pelanggan, PSB, work order, validasi, tiket, dan penagihan.", roles: ["admin"], group: "peran" },
  { slug: "kasir", summary: "Mencatat pembayaran, kuitansi, setoran, dan penagihan harian.", roles: ["kasir", "admin"], group: "peran" },
  { slug: "teknisi", summary: "Aplikasi teknisi di HP: pasang, offline, antrean, dan bentrok.", roles: ["teknisi", "admin"], group: "peran" },
  { slug: "noc", summary: "Alarm, provisioning ONU, router MikroTik, dan reboot server.", roles: ["noc", "admin"], group: "peran" },
  { slug: "sales", summary: "Mencatat lead, cek coverage, dan memantau calon pelanggan.", roles: ["sales", "admin"], group: "peran" },
];

export interface Guide extends GuideDef {
  title: string;
  blocks: Block[];
  headings: HeadingInfo[];
}

/** Menyusun panduan dari kumpulan teks mentah {jalur berkas: isi}; berkas di luar GUIDE_DEFS dilewati. */
export function buildGuides(raw: Record<string, string>, defs: readonly GuideDef[] = GUIDE_DEFS): Guide[] {
  const bySlug = new Map<string, string>();
  for (const [path, text] of Object.entries(raw)) {
    const m = /([^/\\]+)\.md$/.exec(path);
    if (m) bySlug.set(m[1]!, text);
  }
  return defs.flatMap((def) => {
    const text = bySlug.get(def.slug);
    if (text === undefined) return [];
    const blocks = parseMarkdown(text);
    const headings = extractHeadings(blocks);
    const h1 = blocks.find((b) => b.t === "heading" && b.level === 1);
    const title = h1 && h1.t === "heading" ? inlinePlain(h1.c) : def.slug;
    return [{ ...def, title, blocks, headings }];
  });
}

export const GUIDES: readonly Guide[] = buildGuides(RAW_GUIDES);

const SUPER_ROLES: readonly string[] = ["owner", "super_admin"];

/** Panduan yang boleh dibuka peran ini (owner dan super admin: semuanya). */
export function guidesForRoles<T extends GuideDef>(guides: readonly T[], roles: readonly string[]): T[] {
  if (roles.some((r) => SUPER_ROLES.includes(r))) return [...guides];
  return guides.filter((g) => g.roles === "all" || g.roles.some((r) => roles.includes(r)));
}

export function findGuide<T extends GuideDef>(guides: readonly T[], slug: string | undefined | null): T | undefined {
  return slug ? guides.find((g) => g.slug === slug) : undefined;
}

export interface GuideSearchHit {
  slug: string;
  title: string;
  /** Judul bagian yang cocok; undefined bila yang cocok judul panduan. */
  heading?: { id: string; text: string };
}

const normalize = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * Mencari di judul panduan dan judul bagiannya (semua kata kunci harus ada). Hasil: panduan yang judulnya cocok lebih dulu,
 * lalu bagian yang cocok (tiap bagian satu hasil). Kueri kosong menghasilkan daftar kosong.
 */
export function searchGuides(guides: readonly Pick<Guide, "slug" | "title" | "headings">[], query: string): GuideSearchHit[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const matches = (text: string) => {
    const t = normalize(text);
    return words.every((w) => t.includes(w));
  };
  const titleHits: GuideSearchHit[] = [];
  const headingHits: GuideSearchHit[] = [];
  for (const g of guides) {
    if (matches(g.title)) titleHits.push({ slug: g.slug, title: g.title });
    for (const h of g.headings) {
      if (h.level === 1) continue;
      // judul bagian dicari bersama judul panduan supaya "kasir pembayaran" menemukan bagian di panduan Kasir
      if (matches(h.text) || matches(`${g.title} ${h.text}`)) headingHits.push({ slug: g.slug, title: g.title, heading: { id: h.id, text: h.text } });
    }
  }
  return [...titleHits, ...headingHits];
}
