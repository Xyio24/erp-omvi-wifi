/**
 * Pencocokan nama orang di keterangan buku kas / form dengan pelanggan atau pegawai di database.
 * Fungsi murni: dipakai migrasi buku kas (pelanggan & pegawai) dan form barang keluar.
 *
 * Tingkat kecocokan:
 *   code       ID pelanggan (6 digit) di keterangan cocok persis
 *   exact      nama sama persis setelah dinormalisasi (sapaan "Ibu/Pak/Mas" dibuang, urutan bebas)
 *   fuzzy      satu kandidat dengan skor >= FUZZY_MIN dan jelas lebih tinggi dari kandidat lain (salah ketik ringan)
 *   weak       satu kandidat, tetapi bukti lemah (mis. hanya nama depan): belum cukup untuk ditautkan sendiri
 *   ambiguous  beberapa kandidat sama kuat
 *   none       tidak ada kandidat
 */

export interface NameCandidate {
  id: string;
  name: string;
  /** ID pelanggan (untuk pencocokan lewat kode). */
  code?: string | null;
}

export type NameMatch<T extends NameCandidate> =
  | { kind: "code" | "exact"; candidate: T; score: 1 }
  | { kind: "fuzzy" | "weak"; candidate: T; score: number }
  | { kind: "ambiguous"; candidates: T[] }
  | { kind: "none" };

/** Skor minimum untuk kecocokan yang cukup yakin. */
export const FUZZY_MIN = 0.85;
/** Skor minimum supaya sebuah nama dianggap kandidat. */
const CANDIDATE_MIN = 0.7;
/** Jarak skor minimum antara kandidat terbaik dan kedua supaya tidak ambigu. */
const MARGIN = 0.1;

/** Sapaan & gelar yang dibuang sebelum membandingkan nama. */
const HONORIFICS = new Set([
  "ibu", "bu", "bpk", "bapak", "pak", "mas", "mbak", "mba", "kak", "kakak", "sdr", "sdri", "saudara", "saudari",
  "om", "tante", "bang", "abang", "neng", "teh", "aa", "cak", "ning", "dik", "adik", "hj", "haji", "ustad", "ustadz",
]);

/** Kata di keterangan buku kas yang bukan bagian dari nama orang. */
const NOISE_WORDS = new Set([
  "payment", "pembayaran", "bayar", "byr", "1st", "first", "pertama", "tagihan", "iuran", "wifi", "internet", "bulan", "bln",
  "lunas", "cust", "customer", "pelanggan", "plg", "fee", "cashback", "psb", "ae", "sales", "pinjam", "pinjaman", "kembali",
  "kasbon", "dari", "untuk", "utk", "an", "a/n", "atas", "nama", "via", "tf", "transfer", "tunai", "cash", "dan", "x",
  "januari", "jan", "februari", "feb", "maret", "mar", "april", "apr", "mei", "juni", "jun", "juli", "jul", "agustus", "agu",
  "agt", "ags", "agst", "aug", "september", "sep", "sept", "oktober", "okt", "oct", "november", "nov", "nop", "desember",
  "des", "dec", "hehe", "wkwk",
]);

/** Huruf kecil tanpa diakritik & tanda baca; sapaan dibuang; token 1 huruf dibuang. */
export function normalizePersonName(s: string): string {
  return tokens(s).join(" ");
}

function tokens(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .split(" ")
    .filter((t) => t.length > 1 && !HONORIFICS.has(t));
}

export interface DescriptionName {
  /** Bagian keterangan yang kemungkinan nama orang (sudah dinormalisasi), atau null. */
  name: string | null;
  /** Angka 6 digit di keterangan (kemungkinan ID pelanggan). */
  codes: string[];
}

/** Ambil nama orang & kemungkinan ID pelanggan dari keterangan: "1st payment Ibu Siti 123111" -> "siti" + ["123111"]. */
export function nameFromDescription(description: string): DescriptionName {
  const codes = [...description.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map((m) => m[1]!);
  const words = description
    .toLowerCase()
    .replace(/\b\d+x\b|\b\d+\b/g, " ")
    .split(/[^a-z0-9/]+/)
    .filter((w) => w && !NOISE_WORDS.has(w) && !/^\d/.test(w));
  const name = normalizePersonName(words.join(" "));
  return { name: name || null, codes: [...new Set(codes)] };
}

/** Koefisien Dice bigram huruf (0..1), untuk toleransi salah ketik. */
export function dice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const ga = grams(a);
  const gb = grams(b);
  let overlap = 0;
  for (const [g, n] of ga) overlap += Math.min(n, gb.get(g) ?? 0);
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function tokenScore(a: string, b: string): number {
  if (a === b) return 1;
  // Singkatan: "moh" ~ "mohammad"
  if (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) return 0.9;
  const d = dice(a, b);
  return d >= 0.7 ? d : 0;
}

export interface Similarity {
  /** 0..1, rata-rata dua arah. */
  score: number;
  /** Porsi token nama yang dicari yang ditemukan di nama kandidat (0..1). */
  coverage: number;
}

/** Kemiripan nama yang dicari (`query`) dengan nama kandidat. */
export function nameSimilarity(query: string, candidate: string): Similarity {
  const q = tokens(query);
  const c = tokens(candidate);
  if (!q.length || !c.length) return { score: 0, coverage: 0 };
  const best = (t: string, pool: string[]) => Math.max(...pool.map((p) => tokenScore(t, p)));
  const coverage = q.reduce((s, t) => s + best(t, c), 0) / q.length;
  const completeness = c.reduce((s, t) => s + best(t, q), 0) / c.length;
  return { score: (coverage + completeness) / 2, coverage };
}

const sortedKey = (s: string) => tokens(s).sort().join(" ");

/**
 * Cari pemilik nama: kode persis lebih dulu, lalu nama persis, lalu kemiripan nama.
 * `codes` = ID pelanggan yang tertulis di keterangan (dicocokkan dengan `candidate.code`).
 */
export function matchName<T extends NameCandidate>(query: string | null, candidates: readonly T[], codes: readonly string[] = []): NameMatch<T> {
  for (const code of codes) {
    const byCode = candidates.filter((c) => c.code === code);
    if (byCode.length === 1) return { kind: "code", candidate: byCode[0]!, score: 1 };
  }
  if (!query) return { kind: "none" };
  const key = sortedKey(query);
  if (!key) return { kind: "none" };

  const exact = candidates.filter((c) => sortedKey(c.name) === key);
  if (exact.length === 1) return { kind: "exact", candidate: exact[0]!, score: 1 };
  if (exact.length > 1) return { kind: "ambiguous", candidates: exact };

  const scored = candidates
    .map((c) => ({ c, ...nameSimilarity(query, c.name) }))
    .filter((x) => x.score >= CANDIDATE_MIN || x.coverage >= 0.9)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { kind: "none" };
  const [best, second] = scored;
  if (second && best!.score - second.score < MARGIN) {
    return { kind: "ambiguous", candidates: scored.filter((x) => best!.score - x.score < MARGIN).map((x) => x.c) };
  }
  const score = Math.round(best!.score * 1000) / 1000;
  return best!.score >= FUZZY_MIN && best!.coverage >= 0.9
    ? { kind: "fuzzy", candidate: best!.c, score }
    : { kind: "weak", candidate: best!.c, score };
}

/** true bila kecocokan cukup yakin untuk langsung ditautkan. */
export function isConfident<T extends NameCandidate>(m: NameMatch<T>): m is Extract<NameMatch<T>, { candidate: T }> & { kind: "code" | "exact" | "fuzzy" } {
  return m.kind === "code" || m.kind === "exact" || m.kind === "fuzzy";
}
