import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Kartu Pengaturan membandingkan isian dengan nilai tersimpan dari server. Nilai itu dibaca dari kolom jsonb Postgres
 * yang mengurutkan kunci sendiri, jadi `JSON.stringify(a) !== JSON.stringify(b)` selalu berbeda setelah simpan dan
 * tulisan "Perubahan belum disimpan" tidak pernah hilang. Pembandingnya harus sameJson (lib/same-json.ts).
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));

// Dua sisinya sama-sama dibangun di browser dengan urutan kunci yang sama, bukan dari server
const SAMA_SISI = new Set(["routes/leads/detail.tsx"]);

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

describe("penanda 'belum disimpan' tidak membandingkan teks JSON", () => {
  it("tidak ada `dirty = JSON.stringify(...) !== JSON.stringify(...)` di komponen web", () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = file.slice(SRC.length + 1).replaceAll("\\", "/");
      if (SAMA_SISI.has(rel)) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/\bdirty\s*=\s*JSON\.stringify\(/.test(line)) offenders.push(`${rel}:${i + 1}`);
      });
    }
    expect(offenders, "pakai sameJson dari lib/same-json.ts").toEqual([]);
  });
});
