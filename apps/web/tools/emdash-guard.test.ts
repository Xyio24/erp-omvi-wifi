/**
 * Penjaga R-02 (antislop): tanda pisah panjang (U+2014) tidak boleh ada di teks antarmuka maupun komentar.
 * Pakai koma, titik, titik dua, titik koma, atau tanda kurung. Untuk nilai kosong pakai en dash (U+2013) seperti
 * di tempat lain di aplikasi.
 *
 * Cakupan (rencana 7.5): apps/web/src (termasuk komentar dan uji), apps/web/index.html, apps/web/public (manifest),
 * apps/api/src, apps/worker/src, packages/*\/src, docs/**, README.md, dan ROADMAP.md (dibersihkan dan ditambahkan
 * di tahap Finalize gelombang 7b).
 * Dikecualikan: apps/web/src/vendor/** (kode pihak ketiga disalin apa adanya dan dijaga hash-nya; lihat README
 * vendor).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const ROOT = join(WEB, "..", "..");
const EM_DASH = "\u2014";
const TEXT_FILE = /\.(ts|tsx|js|mjs|css|html|json|webmanifest|md|svg)$/;

/** Folder relatif terhadap akar repo yang tidak diperiksa (kode vendor tidak disunting). */
const EXCLUDED_DIRS = new Set(["apps/web/src/vendor"]);

function rel(full: string): string {
  return relative(ROOT, full).replace(/\\/g, "/");
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return EXCLUDED_DIRS.has(rel(full)) || name === "node_modules" ? [] : files(full);
    return TEXT_FILE.test(name) ? [full] : [];
  });
}

/** Semua berkas dalam cakupan rencana 7.5. */
function scopeFiles(): string[] {
  const packages = readdirSync(join(ROOT, "packages"))
    .map((name) => join(ROOT, "packages", name, "src"))
    .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory());
  return [
    ...files(join(WEB, "src")),
    join(WEB, "index.html"),
    ...files(join(WEB, "public")),
    ...files(join(ROOT, "apps", "api", "src")),
    ...files(join(ROOT, "apps", "worker", "src")),
    ...packages.flatMap(files),
    ...files(join(ROOT, "docs")),
    join(ROOT, "README.md"),
    join(ROOT, "ROADMAP.md"),
  ];
}

/** Murni (diuji): nomor baris (mulai 1) yang memuat tanda pisah panjang. */
export function emDashLines(text: string): number[] {
  return text.split(/\r?\n/).flatMap((line, i) => (line.includes(EM_DASH) ? [i + 1] : []));
}

describe("tanpa tanda pisah panjang (R-02)", () => {
  it("web, api, worker, packages, docs, README dan ROADMAP bebas U+2014", () => {
    const offenders: string[] = [];
    for (const file of scopeFiles()) {
      const lines = emDashLines(readFileSync(file, "utf8"));
      if (lines.length) offenders.push(`${rel(file)}:${lines.join(",")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("pemindai mengenali tanda pisah panjang dan membiarkan en dash", () => {
    expect(emDashLines(`a\nb ${EM_DASH} c\nd`)).toEqual([2]);
    expect(emDashLines("Nilai kosong –")).toEqual([]);
  });

  it("kode vendor dikecualikan, folder lain tidak", () => {
    const scanned = scopeFiles().map(rel);
    expect(scanned.some((f) => f.startsWith("apps/web/src/vendor/"))).toBe(false);
    expect(scanned.some((f) => f.startsWith("apps/web/src/components/"))).toBe(true);
    for (const prefix of ["apps/api/src/", "apps/worker/src/", "packages/core/src/", "docs/panduan/"]) {
      expect(scanned.some((f) => f.startsWith(prefix))).toBe(true);
    }
    expect(scanned).toContain("README.md");
    expect(scanned).toContain("ROADMAP.md");
  });
});
