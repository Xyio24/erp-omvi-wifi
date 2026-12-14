/**
 * Migrasi data dari export spreadsheet lama ke database OMVI ERP.
 *
 *   corepack pnpm migrate:sheets topology             # dry-run: periksa + simulasi, tidak menyimpan
 *   corepack pnpm migrate:sheets topology --apply     # simpan ke database
 *   corepack pnpm migrate:sheets customers            # pelanggan, layanan & ONU (butuh topologi)
 *   corepack pnpm migrate:sheets customers --apply
 *
 * Opsi:
 *   --dir <folder>    folder berisi export .xlsx (default: data/sheets)
 *   --update          timpa data yang sudah ada di database dengan nilai dari sheet
 *   --olt "<nama>"    (topology) OLT tujuan (default: satu-satunya OLT, atau dibuat "OLT Utama")
 *
 * Environment (customers):
 *   LEGACY_PPPOE_PASSWORD   password PPPoE lama untuk semua layanan (disimpan terenkripsi
 *                           dengan OMVI_ENCRYPTION_KEY). Kosong = password tidak diisi.
 *
 * Export .xlsx berisi data pribadi: simpan hanya di data/ (di-ignore git).
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseCoordinate, todayLocal, type LatLng } from "@omvi/core";
import { createDb, createSecretBox } from "@omvi/db";
import { applyCustomers, type CustomerApplyResult } from "./customers/apply";
import { extractCustomers } from "./customers/extract";
import * as customerReport from "./customers/report";
import { Issues } from "./issues";
import { applyTopology, type ApplyResult } from "./topology/apply";
import { extractTopology } from "./topology/extract";
import * as topologyReport from "./topology/report";
import { findOptionalWorkbook, findWorkbook, loadWorkbooks } from "./workbook";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ROOT_ENV = join(REPO_ROOT, ".env");
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

const USAGE = [
  "Pemakaian:",
  '  corepack pnpm migrate:sheets topology  [--apply] [--update] [--dir data/sheets] [--olt "Nama OLT"]',
  "  corepack pnpm migrate:sheets customers [--apply] [--update] [--dir data/sheets]",
  "",
  "Tanpa --apply hanya simulasi (dry-run). Jalankan topology lebih dulu, baru customers.",
].join("\n");

interface Args {
  apply: boolean;
  update: boolean;
  olt: string | null;
  dir: string;
  baseDir: string;
}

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
  if (values.help || (command !== "topology" && command !== "customers")) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }

  // pnpm --filter menjalankan skrip dari folder paket; path relatif dihitung dari folder pemanggil
  const baseDir = process.env.INIT_CWD ?? process.cwd();
  const dir = values.dir ? resolve(baseDir, values.dir) : join(REPO_ROOT, "data", "sheets");
  if (!existsSync(dir)) {
    console.error(`Folder ${dir} tidak ada. Download spreadsheet lama sebagai .xlsx ke folder itu.`);
    return 1;
  }
  const args: Args = { apply: values.apply, update: values.update, olt: values.olt ?? null, dir, baseDir };
  return command === "topology" ? runTopology(args) : runCustomers(args);
}

async function runTopology(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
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
      result = await applyTopology(db, plan, { dryRun: !args.apply, update: args.update, oltName: args.olt });
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }

  const reportPath = await writeReport(
    "migrasi-topologi",
    topologyReport.markdownReport(plan, issues, result, { files: [das.file, dbAll.file], generatedAt: new Date() }),
  );
  console.log(topologyReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runCustomers(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const dbAll = findWorkbook(books, ["DB Pelanggan Active", "DB ODP"], "DATABASE ALL");
  const das = findWorkbook(books, ["WO.Pasng Baru"], "DAS INPUT PELANGGAN");
  const stock = findOptionalWorkbook(books, ["MASTER DB ONT"], "STOCK BARANG");

  // Password PPPoE lama: hanya dienkripsi, tidak pernah dicetak atau ditulis ke laporan
  const legacyPassword = process.env.LEGACY_PPPOE_PASSWORD ?? "";
  let encryptPppoePassword: (() => string) | null = null;
  if (legacyPassword) {
    const key = process.env.OMVI_ENCRYPTION_KEY;
    if (!key) {
      console.error("LEGACY_PPPOE_PASSWORD diisi tetapi OMVI_ENCRYPTION_KEY kosong: password tidak bisa disimpan terenkripsi.");
      return 1;
    }
    let box: ReturnType<typeof createSecretBox>;
    try {
      box = createSecretBox(key);
    } catch (e) {
      console.error(`OMVI_ENCRYPTION_KEY tidak valid: ${(e as Error).message}`);
      return 1;
    }
    encryptPppoePassword = () => box.encrypt(legacyPassword);
  }

  const issues = new Issues();
  const plan = extractCustomers({ dbAll, das, stock }, issues, { today: todayLocal(), reference: mapCenterFromEnv() });
  if (!legacyPassword) {
    issues.info("", "LEGACY_PPPOE_PASSWORD kosong: password PPPoE layanan baru dikosongkan (bisa diisi nanti, atau jalankan ulang dengan --update)");
  }

  let result: CustomerApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyCustomers(db, plan, issues, { dryRun: !args.apply, update: args.update, encryptPppoePassword });
      if (result.blocked) {
        failure = "Ada error terhadap isi database (mis. ODP belum dimigrasi atau port sudah dipakai). Lihat laporan. Tidak ada yang disimpan.";
      }
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }

  const files = [dbAll.file, das.file, ...(stock ? [stock.file] : [])];
  const reportPath = await writeReport(
    "migrasi-pelanggan",
    customerReport.markdownReport(plan, issues, result, { files, generatedAt: new Date(), pppoePassword: Boolean(legacyPassword) }),
  );
  console.log(customerReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

function finish(args: Args, reportPath: string, failure: string | null, dryRun: boolean): number {
  console.log(`\nLaporan lengkap: ${relative(args.baseDir, reportPath)}`);
  if (failure) {
    console.error(`\n${failure}`);
    return 1;
  }
  if (dryRun) console.log("\nIni simulasi. Bila laporan sudah benar, jalankan ulang dengan --apply untuk menyimpan.");
  return 0;
}

function mapCenterFromEnv(): LatLng | null {
  const p = parseCoordinate(process.env.VITE_MAP_CENTER);
  return p && p.source === "decimal" && p.inIndonesia ? { lat: p.lat, lng: p.lng } : null;
}

async function writeReport(prefix: string, content: string): Promise<string> {
  const dir = join(REPO_ROOT, "data", "reports");
  await mkdir(dir, { recursive: true });
  // Jam WIB di nama file supaya mudah dicocokkan dengan waktu menjalankan
  const wib = new Date(Date.now() + 7 * 3600_000).toISOString();
  const stamp = wib.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const path = join(dir, `${prefix}-${stamp}.md`);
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
