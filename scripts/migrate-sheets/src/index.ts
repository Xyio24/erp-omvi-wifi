/**
 * Migrasi data dari export spreadsheet lama ke database OMVI ERP.
 *
 *   corepack pnpm migrate:sheets topology            # dry-run: periksa + simulasi, tidak menyimpan
 *   corepack pnpm migrate:sheets topology --apply    # simpan ke database
 *
 * Opsi:
 *   --dir <folder>    folder berisi export .xlsx (default: data/sheets)
 *   --update          timpa data yang sudah ada di database dengan nilai dari sheet
 *   --olt "<nama>"    OLT tujuan (default: satu-satunya OLT, atau dibuat "OLT Utama")
 *
 * Export .xlsx berisi data pribadi: simpan hanya di data/ (di-ignore git).
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseCoordinate, type LatLng } from "@omvi/core";
import { createDb } from "@omvi/db";
import { Issues } from "./issues";
import { applyTopology, type ApplyResult } from "./topology/apply";
import { extractTopology } from "./topology/extract";
import { consoleSummary, markdownReport } from "./topology/report";
import { findWorkbook, loadWorkbooks } from "./workbook";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ROOT_ENV = join(REPO_ROOT, ".env");
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

const USAGE = `Pemakaian: corepack pnpm migrate:sheets topology [--apply] [--update] [--dir data/sheets] [--olt "Nama OLT"]`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      apply: { type: "boolean", default: false },
      update: { type: "boolean", default: false },
      dir: { type: "string" },
      olt: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || command !== "topology") {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }

  // pnpm --filter menjalankan skrip dari folder paket; path relatif dihitung dari folder pemanggil
  const baseDir = process.env.INIT_CWD ?? process.cwd();
  const dir = values.dir ? resolve(baseDir, values.dir) : join(REPO_ROOT, "data", "sheets");
  if (!existsSync(dir)) {
    console.error(`Folder ${dir} tidak ada. Download keempat spreadsheet sebagai .xlsx ke folder itu.`);
    return 1;
  }

  const books = await loadWorkbooks(dir);
  const das = findWorkbook(books, ["DAS AREA"], "DAS INPUT PELANGGAN");
  const dbAll = findWorkbook(books, ["DB RK", "DB ODP"], "DATABASE ALL");

  const issues = new Issues();
  const plan = extractTopology(das, dbAll, issues, { reference: mapCenterFromEnv() });

  let result: ApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyTopology(db, plan, { dryRun: !values.apply, update: values.update, oltName: values.olt ?? null });
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }

  const reportPath = await writeReport(markdownReport(plan, issues, result, { files: [das.file, dbAll.file], generatedAt: new Date() }));
  console.log(consoleSummary(plan, issues, result));
  console.log(`\nLaporan lengkap: ${relative(baseDir, reportPath)}`);
  if (failure) {
    console.error(`\n${failure}`);
    return 1;
  }
  if (result?.dryRun) console.log("\nIni simulasi. Bila laporan sudah benar, jalankan ulang dengan --apply untuk menyimpan.");
  return 0;
}

function mapCenterFromEnv(): LatLng | null {
  const p = parseCoordinate(process.env.VITE_MAP_CENTER);
  return p && p.source === "decimal" && p.inIndonesia ? { lat: p.lat, lng: p.lng } : null;
}

async function writeReport(content: string): Promise<string> {
  const dir = join(REPO_ROOT, "data", "reports");
  await mkdir(dir, { recursive: true });
  // Jam WIB di nama file supaya mudah dicocokkan dengan waktu menjalankan
  const wib = new Date(Date.now() + 7 * 3600_000).toISOString();
  const stamp = wib.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const path = join(dir, `migrasi-topologi-${stamp}.md`);
  await writeFile(path, content, "utf8");
  return path;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
