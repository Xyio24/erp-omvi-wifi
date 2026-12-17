/**
 * Pembantu axe untuk spec 14. Memindai satu halaman dengan aturan WCAG 2.0 A/AA, 2.1 AA dan 2.2 AA, lalu
 * membandingkan pelanggaran serius/kritis dengan daftar "isu yang sudah diketahui" (known-issues.json).
 *
 * Daftar itu adalah ratchet: jumlah node per (halaman, aturan) tidak boleh naik, dan turun bila diperbaiki.
 * Paket redesain mengosongkannya sedikit demi sedikit; gerbang akhir menjalankan spec dengan E2E_AXE_STRICT=1
 * (daftar diabaikan: 0 pelanggaran serius atau kritis). Hasil "incomplete" (perlu ditinjau manusia) dilampirkan
 * ke laporan dan tidak menggagalkan tes.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";

export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
export const STRICT = process.env.E2E_AXE_STRICT === "1";

interface KnownIssue {
  page: string;
  rule: string;
  /** Jumlah node tertinggi yang masih ditoleransi pada keadaan awal (sebelum redesain). */
  maxNodes: number;
  note: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const known: KnownIssue[] = JSON.parse(readFileSync(resolve(here, "known-issues.json"), "utf8")).issues;

export interface AxeFinding {
  rule: string;
  impact: string;
  nodes: number;
  help: string;
  targets: string[];
}

export interface AxeScan {
  blocking: AxeFinding[];
  minor: AxeFinding[];
  incomplete: AxeFinding[];
}

const pick = (v: { id: string; impact?: string | null; help: string; nodes: { target: unknown[] }[] }): AxeFinding => ({
  rule: v.id,
  impact: v.impact ?? "minor",
  nodes: v.nodes.length,
  help: v.help,
  targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
});

/** Pindai halaman. `exclude` hanya untuk elemen pihak ketiga yang bukan bagian aplikasi (mis. kanvas peta). */
export async function scan(page: Page, exclude: string[] = []): Promise<AxeScan> {
  let builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
  for (const sel of exclude) builder = builder.exclude(sel);
  const res = await builder.analyze();
  return {
    blocking: res.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map(pick),
    minor: res.violations.filter((v) => v.impact !== "serious" && v.impact !== "critical").map(pick),
    incomplete: res.incomplete.map(pick),
  };
}

/**
 * Bandingkan temuan serius/kritis dengan daftar isu. Mengembalikan pesan kegagalan (kosong = lulus) dan catatan ratchet.
 * `label` adalah nama halaman di known-issues.json (mis. "login-desktop").
 */
export function judge(label: string, found: AxeFinding[]): { failures: string[]; ratchet: string[] } {
  const failures: string[] = [];
  const ratchet: string[] = [];
  for (const f of found) {
    const allowed = STRICT ? undefined : known.find((k) => k.page === label && k.rule === f.rule);
    if (!allowed) {
      failures.push(`${f.rule} (${f.impact}, ${f.nodes} node): ${f.help}; contoh: ${f.targets.slice(0, 3).join(" | ")}`);
    } else if (f.nodes > allowed.maxNodes) {
      failures.push(`${f.rule} naik dari ${allowed.maxNodes} menjadi ${f.nodes} node (isu yang diketahui: ${allowed.note})`);
    } else if (f.nodes < allowed.maxNodes) {
      ratchet.push(`${label}: ${f.rule} turun ${allowed.maxNodes} -> ${f.nodes}; perbarui known-issues.json`);
    }
  }
  if (!STRICT) {
    for (const k of known.filter((x) => x.page === label)) {
      if (!found.some((f) => f.rule === k.rule)) ratchet.push(`${label}: ${k.rule} sudah hilang; hapus dari known-issues.json`);
    }
  }
  return { failures, ratchet };
}

/** Lampirkan hasil lengkap (termasuk incomplete) ke laporan Playwright untuk ditinjau. */
export async function attach(info: TestInfo, label: string, res: AxeScan): Promise<void> {
  await info.attach(`axe-${label}.json`, { body: JSON.stringify(res, null, 2), contentType: "application/json" });
}
