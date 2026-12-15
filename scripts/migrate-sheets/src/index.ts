/**
 * Migrasi data dari export spreadsheet lama ke database OMVI ERP.
 *
 *   corepack pnpm migrate:sheets topology             # dry-run: periksa + simulasi, tidak menyimpan
 *   corepack pnpm migrate:sheets topology --apply     # simpan ke database
 *   corepack pnpm migrate:sheets customers            # pelanggan, layanan & ONU (butuh topologi)
 *   corepack pnpm migrate:sheets customers --apply
 *   corepack pnpm migrate:sheets leads                # lead dari form F. Pem Baru (setelah pelanggan, untuk menautkan)
 *   corepack pnpm migrate:sheets work-orders          # WO RK/ODP yang masih terbuka (butuh topologi)
 *   corepack pnpm migrate:sheets payments             # riwayat pembayaran LOG Payment (butuh pelanggan)
 *   corepack pnpm migrate:sheets cash                 # buku kas CASH & TRANSFER (setelah payments)
 *   corepack pnpm migrate:sheets stock                # model ONT, ONT, barang, saldo awal, barang keluar, RAB
 *   corepack pnpm migrate:sheets compare              # parallel run: bandingkan export terbaru dengan ERP (HANYA BACA)
 *
 * Urutan: topology -> customers -> leads -> work-orders -> payments -> cash -> stock (lihat docs/migrasi.md).
 * Semua perintah dry-run kecuali --apply.
 *
 * Opsi:
 *   --dir <folder>    folder berisi export .xlsx (default: data/sheets)
 *   --update          timpa data yang sudah ada di database dengan nilai dari sheet
 *   --olt "<nama>"    (topology) OLT tujuan (default: satu-satunya OLT, atau dibuat "OLT Utama")
 *   --from/--to <YYYY-MM-DD>  (compare) periode pembayaran & kas (default: 7 hari terakhir sampai hari ini)
 *   --today <YYYY-MM-DD>      (compare) tanggal acuan status pelanggan (default: hari ini WIB)
 *   --strict                  (compare) kode keluar 2 bila ada selisih (untuk skrip/CI)
 *
 * Environment:
 *   LEGACY_PPPOE_PASSWORD   (customers) password PPPoE lama untuk semua layanan (disimpan terenkripsi
 *                           dengan OMVI_ENCRYPTION_KEY). Kosong = password tidak diisi.
 *   OMVI_ENCRYPTION_KEY     (stock) kunci enkripsi kredensial superadmin ONT. Kosong = kredensial tidak disimpan.
 *
 * Export .xlsx berisi data pribadi: simpan hanya di data/ (di-ignore git).
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isLocalDate, parseCoordinate, todayLocal, type LatLng, type LocalDate } from "@omvi/core";
import { createDb, createSecretBox } from "@omvi/db";
import { applyCash, type CashApplyResult } from "./cash/apply";
import { extractCash } from "./cash/extract";
import * as cashReport from "./cash/report";
import { compareAll, countDiffs } from "./compare/run";
import { readOnly } from "./compare/erp";
import * as compareReport from "./compare/report";
import { defaultRange } from "./compare/compare";
import { applyCustomers, type CustomerApplyResult } from "./customers/apply";
import { extractCustomers } from "./customers/extract";
import * as customerReport from "./customers/report";
import { readBillingCycleDays } from "./db-helpers";
import { Issues } from "./issues";
import { applyLeads, type LeadApplyResult } from "./leads/apply";
import { extractLeads } from "./leads/extract";
import * as leadReport from "./leads/report";
import { applyPayments, type PaymentApplyResult } from "./payments/apply";
import { extractPayments } from "./payments/extract";
import * as paymentReport from "./payments/report";
import { applyStock, type StockApplyResult } from "./stock/apply";
import { extractStock } from "./stock/extract";
import * as stockReport from "./stock/report";
import { applyTopology, type ApplyResult } from "./topology/apply";
import { extractTopology } from "./topology/extract";
import * as topologyReport from "./topology/report";
import { findOptionalWorkbook, findWorkbook, loadWorkbooks } from "./workbook";
import { applyNodeWorkOrders, type NodeWoApplyResult } from "./work-orders/apply";
import { extractNodeWorkOrders } from "./work-orders/extract";
import * as nodeWoReport from "./work-orders/report";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ROOT_ENV = join(REPO_ROOT, ".env");
if (existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

const USAGE = [
  "Pemakaian:",
  '  corepack pnpm migrate:sheets topology  [--apply] [--update] [--dir data/sheets] [--olt "Nama OLT"]',
  "  corepack pnpm migrate:sheets customers [--apply] [--update] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets leads     [--apply] [--update] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets work-orders [--apply] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets payments  [--apply] [--update] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets cash      [--apply] [--update] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets stock     [--apply] [--update] [--dir data/sheets]",
  "  corepack pnpm migrate:sheets compare   [--from 2026-06-01 --to 2026-06-07] [--today 2026-06-07] [--strict] [--dir data/sheets]   (HANYA BACA)",
  "",
  "Tanpa --apply hanya simulasi (dry-run). Urutan: topology -> customers -> leads -> work-orders -> payments -> cash -> stock.",
].join("\n");

interface Args {
  apply: boolean;
  update: boolean;
  olt: string | null;
  from: string | null;
  to: string | null;
  today: string | null;
  strict: boolean;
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
      from: { type: "string" },
      to: { type: "string" },
      today: { type: "string" },
      strict: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0];
  const commands = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock", "compare"];
  if (values.help || !command || !commands.includes(command)) {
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
  if (command === "compare" && (values.apply || values.update)) {
    console.error("Perintah compare hanya membaca: --apply dan --update tidak berlaku.");
    return 1;
  }
  const args: Args = {
    apply: values.apply,
    update: values.update,
    olt: values.olt ?? null,
    from: values.from ?? null,
    to: values.to ?? null,
    today: values.today ?? null,
    strict: values.strict,
    dir,
    baseDir,
  };
  switch (command) {
    case "topology":
      return runTopology(args);
    case "customers":
      return runCustomers(args);
    case "leads":
      return runLeads(args);
    case "work-orders":
      return runNodeWorkOrders(args);
    case "payments":
      return runPayments(args);
    case "cash":
      return runCash(args);
    case "compare":
      return runCompare(args);
    default:
      return runStock(args);
  }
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

  // Siklus tagihan dari pengaturan di database (WO belum divalidasi: jatuh tempo = PSB + siklus)
  const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
  let cycleDays: number | undefined;
  try {
    cycleDays = await readBillingCycleDays(db);
  } catch {
    cycleDays = undefined; // database belum bisa dibaca: pakai 30 hari; kegagalan sebenarnya dilaporkan saat menulis
  }

  const issues = new Issues();
  const plan = extractCustomers({ dbAll, das, stock }, issues, { today: todayLocal(), reference: mapCenterFromEnv(), ...(cycleDays ? { cycleDays } : {}) });
  if (!legacyPassword) {
    issues.info("", "LEGACY_PPPOE_PASSWORD kosong: password PPPoE layanan baru dikosongkan (bisa diisi nanti, atau jalankan ulang dengan --update)");
  }

  let result: CustomerApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    try {
      result = await applyCustomers(db, plan, issues, { dryRun: !args.apply, update: args.update, encryptPppoePassword });
      if (result.blocked) {
        failure = "Ada error terhadap isi database (mis. ODP belum dimigrasi atau port sudah dipakai). Lihat laporan. Tidak ada yang disimpan.";
      }
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    }
  }
  await pool.end();

  const files = [dbAll.file, das.file, ...(stock ? [stock.file] : [])];
  const reportPath = await writeReport(
    "migrasi-pelanggan",
    customerReport.markdownReport(plan, issues, result, { files, generatedAt: new Date(), pppoePassword: Boolean(legacyPassword) }),
  );
  console.log(customerReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runLeads(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const das = findWorkbook(books, ["F. Pem Baru"], "DAS INPUT PELANGGAN");
  const issues = new Issues();
  const plan = extractLeads(das, issues, { today: todayLocal(), reference: mapCenterFromEnv() });

  let result: LeadApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyLeads(db, plan, issues, { dryRun: !args.apply, update: args.update });
      if (result.blocked) failure = "Ada error terhadap isi database. Lihat laporan. Tidak ada yang disimpan.";
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }
  const reportPath = await writeReport("migrasi-lead", leadReport.markdownReport(plan, issues, result, { generatedAt: new Date() }));
  console.log(leadReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runNodeWorkOrders(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const das = findWorkbook(books, ["Shet Wo RK", "Shet Wo ODP"], "DAS INPUT PELANGGAN");
  const issues = new Issues();
  const plan = extractNodeWorkOrders(das, issues, { reference: mapCenterFromEnv() });

  let result: NodeWoApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyNodeWorkOrders(db, plan, issues, { dryRun: !args.apply });
      if (result.blocked) failure = "Ada error terhadap isi database (mis. area belum dimigrasi). Lihat laporan. Tidak ada yang disimpan.";
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }
  const reportPath = await writeReport("migrasi-wo-rk-odp", nodeWoReport.markdownReport(plan, issues, result, { generatedAt: new Date() }));
  console.log(nodeWoReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runPayments(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const dbAll = findWorkbook(books, ["LOG Payment", "DB Pelanggan Active"], "DATABASE ALL");
  const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
  // Siklus tagihan dari pengaturan di database, sama seperti perintah customers
  let cycleDays: number | undefined;
  try {
    cycleDays = await readBillingCycleDays(db);
  } catch {
    cycleDays = undefined; // database belum bisa dibaca: pakai 30 hari; kegagalan sebenarnya dilaporkan saat menulis
  }
  const issues = new Issues();
  const plan = extractPayments(dbAll, issues, { today: todayLocal(), ...(cycleDays ? { cycleDays } : {}) });

  let result: PaymentApplyResult | null = null;
  let failure: string | null = null;
  try {
    if (issues.hasErrors) {
      failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
    } else {
      result = await applyPayments(db, plan, issues, { dryRun: !args.apply, update: args.update });
      if (result.blocked) failure = "Ada error terhadap isi database (mis. pelanggan belum dimigrasi). Lihat laporan. Tidak ada yang disimpan.";
    }
  } catch (e) {
    failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
  } finally {
    await pool.end();
  }
  const reportPath = await writeReport("migrasi-pembayaran", paymentReport.markdownReport(plan, issues, result, { generatedAt: new Date() }));
  console.log(paymentReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runCash(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const book = findWorkbook(books, ["CASH", "TRANSFER"], "LOG UANG WIFI");
  const issues = new Issues();
  const plan = extractCash(book, issues, { today: todayLocal() });

  let result: CashApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber (mis. total sheet tidak cocok). Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyCash(db, plan, issues, { dryRun: !args.apply, update: args.update });
      if (result.blocked) failure = "Ada error terhadap isi database (mis. total impor tidak sama dengan total sheet). Lihat laporan. Tidak ada yang disimpan.";
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }
  const reportPath = await writeReport("migrasi-buku-kas", cashReport.markdownReport(plan, issues, result, { generatedAt: new Date() }));
  console.log(cashReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

async function runStock(args: Args): Promise<number> {
  const books = await loadWorkbooks(args.dir);
  const book = findWorkbook(books, ["MASTER DB ONT", "Bank", "Stock Barang"], "STOCK BARANG");

  // Kredensial superadmin ONT hanya disimpan terenkripsi; tanpa kunci, kredensial tidak disimpan
  let encryptSecret: ((plain: string) => string) | null = null;
  const key = process.env.OMVI_ENCRYPTION_KEY;
  if (key) {
    try {
      const box = createSecretBox(key);
      encryptSecret = (plain) => box.encrypt(plain);
    } catch (e) {
      console.error(`OMVI_ENCRYPTION_KEY tidak valid: ${(e as Error).message}`);
      return 1;
    }
  }

  const issues = new Issues();
  const plan = extractStock(book, issues);
  if (!encryptSecret) issues.warn("", "OMVI_ENCRYPTION_KEY kosong: kredensial superadmin ONT tidak disimpan (bisa diisi nanti dengan --update)");

  let result: StockApplyResult | null = null;
  let failure: string | null = null;
  if (issues.hasErrors) {
    failure = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
  } else {
    const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets" });
    try {
      result = await applyStock(db, plan, issues, { dryRun: !args.apply, update: args.update, encryptSecret });
      if (result.blocked) failure = "Ada error terhadap isi database. Lihat laporan. Tidak ada yang disimpan.";
    } catch (e) {
      failure = `Gagal menulis ke database: ${(e as Error).message}. Tidak ada yang disimpan.`;
    } finally {
      await pool.end();
    }
  }
  const reportPath = await writeReport(
    "migrasi-stok",
    stockReport.markdownReport(plan, issues, result, { generatedAt: new Date(), encryption: encryptSecret !== null }),
  );
  console.log(stockReport.consoleSummary(plan, issues, result));
  return finish(args, reportPath, failure, result?.dryRun ?? false);
}

/** Parallel run: bandingkan export terbaru dengan ERP. Murni baca (transaksi read-only), tidak ada --apply. */
async function runCompare(args: Args): Promise<number> {
  const today: LocalDate = args.today ?? todayLocal();
  const range = defaultRange(today);
  const from = args.from ?? range.from;
  const to = args.to ?? (args.from ? today : range.to);
  for (const [name, value] of [["--today", today], ["--from", from], ["--to", to]] as const) {
    if (!isLocalDate(value)) {
      console.error(`${name} harus berbentuk YYYY-MM-DD (nilai: ${value}).`);
      return 1;
    }
  }
  if (from > to) {
    console.error("--from tidak boleh setelah --to.");
    return 1;
  }
  const books = await loadWorkbooks(args.dir);
  const { db, pool } = createDb({ max: 1, applicationName: "omvi-migrate-sheets-compare" });
  try {
    const result = await readOnly(db, (tx) => compareAll(tx, { today, range: { from, to }, books, reference: mapCenterFromEnv() }));
    const reportPath = await writeReport("perbandingan-parallel-run", compareReport.markdownReport(result, { generatedAt: new Date() }));
    console.log(compareReport.consoleSummary(result));
    console.log(`\nLaporan lengkap: ${relative(args.baseDir, reportPath)}`);
    return args.strict && countDiffs(result).total > 0 ? 2 : 0;
  } catch (e) {
    console.error(`Gagal membandingkan: ${(e as Error).message}. Tidak ada yang diubah.`);
    return 1;
  } finally {
    await pool.end();
  }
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
