/**
 * Ratchet kelas warna lama (rencana 7.2, keadaan akhir 7b Finalize).
 *
 * - `text-slate-*` harus 0 di apps/web/src: semua teks sudah dipindah tangan ke token tinta (ink, ink-muted,
 *   ink-soft) selama 7b.
 * - Kelas lain yang masih memakai nama shim (`slate-<n>` atau `brand-<n>` di belakang awalan utilitas Tailwind
 *   apa pun: bg-, border-, divide-, ring-, outline-, fill-, stroke-, from-/via-/to-, placeholder-, decoration-,
 *   accent-, caret-, shadow-, dan seterusnya, termasuk varian seperti `hover:` dan `var(--color-slate-*)`) tidak
 *   boleh bertambah melewati hitungan yang dibekukan di FROZEN per keluarga awalan.
 *
 * Shim `--color-slate-*` dan `--color-brand-*` di `@theme` (styles.css) tetap ada atas keputusan rencana 7.2:
 * bg dan border lama tidak wajib dikonversi, jadi shim menjaga kelas lama tetap benar warnanya. Kode baru hanya
 * memakai token semantik. Bila hitungan turun, turunkan juga angkanya di FROZEN (ratchet hanya bergerak turun).
 *
 * Yang tidak dihitung: definisi shim itu sendiri (`--color-slate-50: ...`), berkas uji (`*.test.*`, boleh menyebut
 * nama lama untuk menguji shim), dan apps/web/src/vendor (kode pihak ketiga).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const SOURCE_FILE = /\.(ts|tsx|js|mjs|css|html)$/;
const TEST_FILE = /\.test\.[a-z]+$/;
const EXCLUDED_DIRS = new Set(["vendor"]);

export type Family =
  | "text"
  | "bg"
  | "border"
  | "divide"
  | "ring"
  | "outline"
  | "fill"
  | "stroke"
  | "gradient"
  | "placeholder"
  | "decoration"
  | "accent"
  | "caret"
  | "shadow"
  | "var"
  | "other";

/**
 * Hitungan dibekukan 19 Des 2026 (setelah 7b-2). Semua keluarga sudah 0: kelas lama habis dikonversi tangan,
 * shim tinggal sebagai jaring pengaman. `text` tidak boleh naik dari 0 dalam keadaan apa pun.
 */
const FROZEN: Readonly<Record<Family, number>> = {
  text: 0,
  bg: 0,
  border: 0,
  divide: 0,
  ring: 0,
  outline: 0,
  fill: 0,
  stroke: 0,
  gradient: 0,
  placeholder: 0,
  decoration: 0,
  accent: 0,
  caret: 0,
  shadow: 0,
  var: 0,
  other: 0,
};

/** Utilitas Tailwind dengan warna shim: awalan (bisa bertanda hubung) lalu slate-<n> atau brand-<n>. */
const UTILITY = /(?<![\w-])([a-z]+(?:-[a-z]+)*)-(slate|brand)-(\d{2,3})(?!\d)/g;
/** Pemakaian variabel shim langsung, mis. var(--color-brand-700) di gaya inline atau nilai arbitrer. */
const VAR_USE = /var\(\s*--color-(slate|brand)-(\d{2,3})\s*\)/g;

/** Murni (diuji): keluarga ratchet dari awalan utilitas. */
export function familyOf(prefix: string): Family {
  if (prefix === "text") return "text";
  if (prefix === "bg") return "bg";
  if (prefix === "border" || prefix.startsWith("border-")) return "border";
  if (prefix === "divide" || prefix.startsWith("divide-")) return "divide";
  if (prefix === "ring" || prefix === "ring-offset" || prefix === "inset-ring") return "ring";
  if (prefix === "outline") return "outline";
  if (prefix === "fill") return "fill";
  if (prefix === "stroke") return "stroke";
  if (prefix === "from" || prefix === "via" || prefix === "to") return "gradient";
  if (prefix === "placeholder") return "placeholder";
  if (prefix === "decoration") return "decoration";
  if (prefix === "accent") return "accent";
  if (prefix === "caret") return "caret";
  if (prefix === "shadow" || prefix.endsWith("-shadow")) return "shadow";
  return "other";
}

export interface LegacyUse {
  line: number;
  family: Family;
  match: string;
}

/** Murni (diuji): setiap pemakaian nama shim dalam teks, dengan nomor baris (mulai 1). */
export function legacyUses(text: string): LegacyUse[] {
  return text.split(/\r?\n/).flatMap((line, i) => {
    const uses: LegacyUse[] = [];
    for (const m of line.matchAll(UTILITY)) uses.push({ line: i + 1, family: familyOf(m[1]!), match: m[0] });
    for (const m of line.matchAll(VAR_USE)) uses.push({ line: i + 1, family: "var", match: m[0] });
    return uses;
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return EXCLUDED_DIRS.has(relative(SRC, full).replace(/\\/g, "/")) ? [] : sourceFiles(full);
    return SOURCE_FILE.test(name) && !TEST_FILE.test(name) ? [full] : [];
  });
}

function scan(): { counts: Record<Family, number>; where: Record<Family, string[]> } {
  const counts = Object.fromEntries(Object.keys(FROZEN).map((f) => [f, 0])) as Record<Family, number>;
  const where = Object.fromEntries(Object.keys(FROZEN).map((f) => [f, [] as string[]])) as Record<Family, string[]>;
  for (const file of sourceFiles(SRC)) {
    for (const use of legacyUses(readFileSync(file, "utf8"))) {
      counts[use.family] += 1;
      where[use.family].push(`src/${relative(SRC, file).replace(/\\/g, "/")}:${use.line} ${use.match}`);
    }
  }
  return { counts, where };
}

describe("ratchet kelas warna lama (rencana 7.2)", () => {
  const { counts, where } = scan();

  it("text-slate-* tidak ada lagi di apps/web/src", () => {
    expect(where.text.filter((w) => w.includes("text-slate-"))).toEqual([]);
  });

  it.each(Object.keys(FROZEN) as Family[])("keluarga %s tidak melewati hitungan yang dibekukan", (family) => {
    expect(counts[family], where[family].join("\n")).toBeLessThanOrEqual(FROZEN[family]);
  });

  it("pemindai mengenali varian, awalan bertanda hubung, dan var(), tapi bukan definisi shim", () => {
    const uses = legacyUses(
      [
        `<p className="text-slate-600 hover:bg-slate-100 border-t-brand-200">`,
        `"divide-slate-200 ring-offset-brand-50 focus:outline-brand-500 from-slate-900/75 to-brand-700"`,
        `style={{ color: "var(--color-brand-700)" }} placeholder:placeholder-slate-400 drop-shadow-slate-900`,
        `  --color-slate-50: #F8F9FA;`,
        `bg-surface text-ink border-outline slate-600 brand-tone-1`,
      ].join("\n"),
    );
    expect(uses.map((u) => `${u.line}:${u.family}`)).toEqual([
      "1:text",
      "1:bg",
      "1:border",
      "2:divide",
      "2:ring",
      "2:outline",
      "2:gradient",
      "2:gradient",
      "3:placeholder",
      "3:shadow",
      "3:var",
    ]);
  });

  it("berkas uji dan kode vendor tidak ikut dipindai", () => {
    const scanned = sourceFiles(SRC).map((f) => relative(SRC, f).replace(/\\/g, "/"));
    expect(scanned.some((f) => TEST_FILE.test(f))).toBe(false);
    expect(scanned.some((f) => f.startsWith("vendor/"))).toBe(false);
    expect(scanned).toContain("styles.css");
    expect(scanned).toContain("components/ui/button.tsx");
  });
});
