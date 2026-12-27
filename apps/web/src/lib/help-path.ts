/**
 * Alamat halaman Bantuan. Dipisah dari lib/help.ts supaya tautan "?" di halaman lain tidak ikut membawa isi semua panduan
 * (help.ts membundel docs/panduan/*.md).
 */

/** Alamat halaman Bantuan untuk panduan (dan bagian) tertentu, dipakai tautan "?" kontekstual. */
export function helpPath(slug: string, section?: string): string {
  const q = new URLSearchParams({ p: slug });
  if (section) q.set("b", section);
  return `/bantuan?${q.toString()}`;
}

export interface HelpSearch {
  /** Panduan yang dibuka (slug berkas, mis. "kasir"). */
  p?: string;
  /** Bagian (id judul) yang dituju di panduan itu. */
  b?: string;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Parameter URL /bantuan?p=<panduan>&b=<bagian>; nilai aneh dibuang. */
export function parseHelpSearch(s: Record<string, unknown>): HelpSearch {
  const out: HelpSearch = {};
  if (typeof s.p === "string" && SLUG.test(s.p)) out.p = s.p;
  if (typeof s.b === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(s.b)) out.b = s.b;
  return out;
}

/**
 * Tujuan tautan "?" kontekstual di halaman-halaman utama. Daftar ini diuji terhadap isi docs/panduan
 * (panduan dan judul bagiannya harus ada), jadi mengganti nama judul di panduan tanpa memperbarui di sini akan gagal di tes.
 */
export const HELP_TARGETS = {
  kasir: { guide: "kasir", section: "mencatat-pembayaran" },
  kasirRiwayat: { guide: "kasir", section: "riwayat-pembayaran" },
  kasirSetoran: { guide: "kasir", section: "setoran-kasir" },
  validasi: { guide: "admin-cs", section: "memvalidasi-work-order" },
  penagihanAdmin: { guide: "admin-cs", section: "penagihan-dan-isolir" },
  penagihanKasir: { guide: "kasir", section: "penagihan-untuk-kasir" },
  provisioning: { guide: "noc", section: "provisioning-onu" },
  imporData: { guide: "owner", section: "mengimpor-data-dari-spreadsheet" },
} as const;

export type HelpTargetKey = keyof typeof HELP_TARGETS;
