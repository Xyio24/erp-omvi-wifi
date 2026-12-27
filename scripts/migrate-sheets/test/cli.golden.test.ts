/**
 * Tes golden CLI: memutar ulang 52 perintah (skenario sintetis di golden-scenarios.ts) lewat runCli dan
 * membandingkan stdout, stderr, kode keluar, dan isi laporan dengan rekaman dari CLI LAMA (commit f969329,
 * sebelum logika dipindah ke @omvi/sheet-import; lihat golden/README.md). Perbedaan sekecil apa pun gagal.
 *
 * Database sekali pakai dibuat dan dihapus oleh tes ini; dilewati bila server database tidak bisa dihubungi.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createDb } from "@omvi/db";
import { loadWorkbooks } from "@omvi/sheet-import/node";
import {
  cashWorkbook,
  customerWorkbooks,
  leadWorkbook,
  paymentWorkbook,
  stockWorkbook,
  woWorkbook,
  workbookToXlsx,
} from "@omvi/sheet-import/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli";
import { createGoldenDb, type GoldenDb } from "./golden-db";
import { normalizeReport, normalizeText, reportPrefix, extractReportPath, type Transcript } from "./golden-normalize";
import { GOLDEN_KEY, GOLDEN_MAP_CENTER, GOLDEN_PASSWORD, GOLDEN_SCRIPT, goldenFolders } from "./golden-scenarios";

interface GoldenFile {
  now: string;
  transcripts: Transcript[];
}

const golden = JSON.parse(readFileSync(new URL("./golden/transcripts.json", import.meta.url), "utf8")) as GoldenFile;

let work = "";
let reports = "";
let db: GoldenDb | null = null;

beforeAll(async () => {
  db = await createGoldenDb();
  if (!db) return;
  work = mkdtempSync(join(tmpdir(), "omvi-cli-golden-"));
  reports = join(work, "_laporan");
  const folders = goldenFolders({
    customerWorkbooks,
    cashWorkbook: cashWorkbook as never,
    stockWorkbook,
    paymentWorkbook,
    woWorkbook,
    leadWorkbook: () => leadWorkbook(),
    renamed: (book, file) => ({ ...book, file }),
  });
  for (const [name, books] of Object.entries(folders)) {
    const dir = join(work, name);
    mkdirSync(dir, { recursive: true });
    for (const book of books) writeFileSync(join(dir, book.file), workbookToXlsx(book));
  }
});

afterAll(async () => {
  if (work) rmSync(work, { recursive: true, force: true });
  await db?.drop();
});

function makeIo(env: Record<string, string>, out: string[], err: string[]): CliIo {
  return {
    out: (line) => out.push(`${line}\n`),
    err: (line) => err.push(`${line}\n`),
    env,
    cwd: work,
    repoRoot: work,
    reportsDir: reports,
    now: () => new Date(golden.now),
    dirExists: existsSync,
    loadWorkbooks,
    createDb: (applicationName) => {
      const { db: handle, pool } = createDb({ url: db!.url, max: 1, applicationName });
      return { db: handle, end: () => pool.end() };
    },
    writeReport: async (path, content) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, "utf8");
    },
  };
}

describe("CLI migrate:sheets sama dengan rekaman CLI lama", () => {
  it("rekaman memuat semua skenario", () => {
    expect(golden.transcripts.map((t) => t.id)).toEqual(GOLDEN_SCRIPT.map((s) => s.id));
  });

  for (const inv of GOLDEN_SCRIPT) {
    it(inv.id, async (ctx) => {
      if (!db) return ctx.skip();
      const recorded = golden.transcripts.find((t) => t.id === inv.id)!;
      const argv = [...inv.argv];
      if (inv.rawDir) argv.push("--dir", inv.rawDir);
      else if (inv.folder) argv.push("--dir", inv.folder);
      expect(argv).toEqual(recorded.argv);

      const env: Record<string, string> = { VITE_MAP_CENTER: GOLDEN_MAP_CENTER };
      if (inv.password === "set") env.LEGACY_PPPOE_PASSWORD = GOLDEN_PASSWORD;
      if (inv.key === "set") env.OMVI_ENCRYPTION_KEY = GOLDEN_KEY;
      if (inv.key === "invalid") env.OMVI_ENCRYPTION_KEY = "bukan-kunci";

      const out: string[] = [];
      const err: string[] = [];
      const code = await runCli(argv, makeIo(env, out, err));
      const stdout = out.join("");

      expect(code).toBe(recorded.exitCode);
      expect(normalizeText(stdout, work)).toBe(recorded.stdout);
      expect(normalizeText(err.join(""), work)).toBe(recorded.stderr);

      const path = extractReportPath(stdout);
      if (recorded.report === null) {
        expect(path).toBeNull();
      } else {
        expect(path).not.toBeNull();
        expect(reportPrefix(path!)).toBe(recorded.report.prefix);
        const full = resolve(work, path!);
        expect(normalizeReport(readFileSync(full, "utf8"), work)).toBe(recorded.report.content);
      }
    });
  }
});
