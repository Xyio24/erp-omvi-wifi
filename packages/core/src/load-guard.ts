/**
 * Pengaman pembangkit data uji beban (scripts/load-test). Data sintetis berjumlah ribuan pelanggan TIDAK
 * BOLEH masuk ke database kerja: nama database dinilai di sini (murni, tanpa I/O) dan generator menolak
 * berjalan bila ada masalah. Aturan:
 *  - "omvi" (database kerja) dan "omvi_test" (database uji bersama) tidak pernah boleh, apa pun flag-nya;
 *  - database sistem Postgres tidak boleh;
 *  - nama berakhiran "_load" selalu boleh (database khusus uji beban);
 *  - nama lain hanya boleh bila dinyatakan eksplisit (--allow-db=<nama persis>) dan bukan database uji "_test"
 *    (tes API mengosongkan database "<nama>_test");
 *  - hanya server lokal (localhost / loopback) kecuali dinyatakan --allow-remote.
 */

/** Database yang tidak pernah boleh diisi data sintetis. */
export const LOAD_PROTECTED_DATABASES: readonly string[] = ["omvi", "omvi_test", "postgres", "template0", "template1"];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface LoadGuardOptions {
  /** Nama database persis yang diizinkan walau tidak berakhiran _load (flag --allow-db). */
  allowDb?: string | undefined;
  /** Izinkan server non-lokal (flag --allow-remote). */
  allowRemote?: boolean | undefined;
}

export interface ParsedDatabaseUrl {
  host: string;
  name: string;
}

export function parseDatabaseUrl(url: string): ParsedDatabaseUrl {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error("DATABASE_URL tidak valid");
  }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("DATABASE_URL harus berskema postgres://");
  let name = u.pathname.replace(/^\//, "");
  try {
    name = decodeURIComponent(name);
  } catch {
    // pakai apa adanya; akan ditolak oleh pemeriksaan karakter
  }
  return { host: u.hostname.toLowerCase(), name };
}

/** Alasan database ini ditolak, atau null bila boleh diisi data sintetis. */
export function loadDatabaseIssue(url: string, options: LoadGuardOptions = {}): string | null {
  let parsed: ParsedDatabaseUrl;
  try {
    parsed = parseDatabaseUrl(url);
  } catch (e) {
    return (e as Error).message;
  }
  const { host, name } = parsed;
  if (!name) return "nama database kosong";
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name)) return `nama database "${name}" tidak valid (huruf kecil, angka, garis bawah)`;
  if (LOAD_PROTECTED_DATABASES.includes(name)) return `database "${name}" dilindungi: data sintetis tidak boleh masuk ke sana`;
  if (!LOCAL_HOSTS.has(host) && !options.allowRemote) return `server "${host}" bukan lokal (gunakan --allow-remote bila memang disengaja)`;
  if (name.endsWith("_load")) return null;
  if (name.endsWith("_test")) return `database "${name}" adalah database uji tes otomatis (dikosongkan tiap tes); pakai nama berakhiran _load`;
  if (options.allowDb === name) return null;
  return `database "${name}" tidak berakhiran _load. Buat database khusus (mis. ${name}_load) atau ulangi dengan --allow-db=${name} bila itu database milik Anda sendiri`;
}

/** Lempar error bila database tidak boleh diisi; kembalikan nama database bila boleh. */
export function assertLoadDatabase(url: string, options: LoadGuardOptions = {}): string {
  const issue = loadDatabaseIssue(url, options);
  if (issue) throw new Error(`Generator data uji beban menolak berjalan: ${issue}`);
  return parseDatabaseUrl(url).name;
}
