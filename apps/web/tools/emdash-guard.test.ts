/**
 * Penjaga R-02 (antislop): tanda pisah panjang (U+2014) tidak boleh ada di teks antarmuka maupun komentar.
 * Pakai koma, titik, titik dua, titik koma, atau tanda kurung. Untuk nilai kosong pakai en dash (U+2013) seperti
 * di tempat lain di aplikasi.
 *
 * Cakupan saat ini: apps/web/src (termasuk komentar dan uji), apps/web/index.html, dan apps/web/public (manifest).
 * Dikecualikan: apps/web/src/vendor/** (kode pihak ketiga disalin apa adanya dan dijaga hash-nya; lihat README
 * vendor). Integrator gelombang 7 memperluas cakupan ke apps/api/src, apps/worker/src, packages/*\/src, docs/**,
 * dan README.md setelah w7a-api membersihkan bagiannya.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const EM_DASH = "—";
const TEXT_FILE = /\.(ts|tsx|js|mjs|css|html|json|webmanifest|md|svg)$/;

/** Folder relatif terhadap apps/web yang tidak diperiksa (kode vendor tidak disunting). */
const EXCLUDED_DIRS = new Set(["src/vendor"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    const rel = relative(WEB, full).replace(/\\/g, "/");
    if (statSync(full).isDirectory()) return EXCLUDED_DIRS.has(rel) ? [] : files(full);
    return TEXT_FILE.test(name) ? [full] : [];
  });
}

/** Murni (diuji): nomor baris (mulai 1) yang memuat tanda pisah panjang. */
export function emDashLines(text: string): number[] {
  return text.split(/\r?\n/).flatMap((line, i) => (line.includes(EM_DASH) ? [i + 1] : []));
}

describe("tanpa tanda pisah panjang (R-02)", () => {
  it("apps/web/src, index.html, dan public bebas U+2014", () => {
    const targets = [...files(join(WEB, "src")), join(WEB, "index.html"), ...files(join(WEB, "public"))];
    const offenders: string[] = [];
    for (const file of targets) {
      const lines = emDashLines(readFileSync(file, "utf8"));
      if (lines.length) offenders.push(`${relative(WEB, file).replace(/\\/g, "/")}:${lines.join(",")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("pemindai mengenali tanda pisah panjang dan membiarkan en dash", () => {
    expect(emDashLines(`a\nb ${EM_DASH} c\nd`)).toEqual([2]);
    expect(emDashLines("Nilai kosong –")).toEqual([]);
  });

  it("kode vendor dikecualikan, folder lain tidak", () => {
    const scanned = files(join(WEB, "src")).map((f) => relative(WEB, f).replace(/\\/g, "/"));
    expect(scanned.some((f) => f.startsWith("src/vendor/"))).toBe(false);
    expect(scanned.some((f) => f.startsWith("src/components/"))).toBe(true);
  });
});
