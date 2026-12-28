/**
 * Perbandingan nilai JSON yang tidak peduli urutan kunci objek.
 *
 * Kartu Pengaturan menandai "Perubahan belum disimpan" dengan membandingkan isian dengan nilai tersimpan dari
 * server. Postgres menyimpan kolom jsonb dengan kunci terurut (yang pendek lebih dulu, lalu alfabet), jadi nilai
 * yang dibaca ulang setelah simpan punya urutan kunci lain daripada isian yang disusun form. Membandingkan
 * JSON.stringify keduanya langsung selalu berbeda dan tulisan "belum disimpan" tidak pernah hilang.
 *
 * Urutan elemen array tetap diperhitungkan (di daftar rekening, urutan itu memang bermakna).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}

/** Sama bila isinya sama, berapa pun urutan kunci objeknya. Kunci bernilai undefined dianggap tidak ada. */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
