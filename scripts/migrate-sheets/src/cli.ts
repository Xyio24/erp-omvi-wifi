/**
 * Isi CLI migrasi: urai argumen, jalankan satu langkah impor lewat @omvi/sheet-import, tulis laporan, cetak
 * ringkasan. Semua sentuhan ke dunia luar (konsol, environment, berkas, database, jam) lewat objek `CliIo`, jadi
 * tes golden bisa memutar ulang perintah tanpa proses anak. index.ts menyambungkan `CliIo` ke proses sungguhan.
 *
 * Perilaku dan teks keluaran SAMA PERSIS dengan CLI sebelum pustaka dipisah (dikunci test/cli.golden.test.ts,
 * yang direkam dari CLI lama). Jangan ubah kalimat tanpa memperbarui rekaman golden dan mencatat alasannya.
 */
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createSecretBox, type Db } from "@omvi/db";
import {
  CLI_RANGE_NAMES,
  CLI_WORDING,
  ImportInputError,
  mapCenterFromString,
  pickBooks,
  resolveCompareRange,
  runImportStep,
  type DbProvider,
  type RunStepOutput,
  type Secrets,
  type StepId,
  type Workbook,
} from "@omvi/sheet-import";

export interface CliIo {
  /** Baris ke stdout (console.log). */
  out(line: string): void;
  /** Baris ke stderr (console.error). */
  err(line: string): void;
  env: Readonly<Record<string, string | undefined>>;
  /** Folder pemanggil: path relatif --dir dan path laporan yang dicetak dihitung dari sini (INIT_CWD pnpm). */
  cwd: string;
  /** Akar repo; folder bawaan data/sheets ada di bawahnya. */
  repoRoot: string;
  /** Folder laporan (bawaan <repoRoot>/data/reports). */
  reportsDir: string;
  now(): Date;
  dirExists(dir: string): boolean;
  loadWorkbooks(dir: string): Promise<Workbook[]>;
  /** Satu koneksi database baru; kolam ditutup lewat `end`. */
  createDb(applicationName: string): { db: Db; end(): Promise<void> };
  /** Tulis laporan ke `path` (folder dibuat bila belum ada). */
  writeReport(path: string, content: string): Promise<void>;
}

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

const COMMANDS: readonly StepId[] = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock", "compare"];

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

/** Jalankan CLI; mengembalikan kode keluar (0 sukses, 1 gagal, 2 hanya compare --strict dengan selisih). */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    return await main(argv, io);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}

async function main(argv: readonly string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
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
  if (values.help || !command || !COMMANDS.includes(command as StepId)) {
    io.out(USAGE);
    return values.help ? 0 : 1;
  }

  // pnpm --filter menjalankan skrip dari folder paket; path relatif dihitung dari folder pemanggil
  const baseDir = io.cwd;
  const dir = values.dir ? resolve(baseDir, values.dir) : join(io.repoRoot, "data", "sheets");
  if (!io.dirExists(dir)) {
    io.err(`Folder ${dir} tidak ada. Download spreadsheet lama sebagai .xlsx ke folder itu.`);
    return 1;
  }
  if (command === "compare" && (values.apply || values.update)) {
    io.err("Perintah compare hanya membaca: --apply dan --update tidak berlaku.");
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
  return command === "compare" ? runCompare(args, io) : runWrite(command as Exclude<StepId, "compare">, args, io);
}

/** Penyedia database malas: koneksi dibuka saat dibutuhkan, ditutup lewat close. */
function dbProvider(io: CliIo, applicationName: string): DbProvider {
  return () => {
    const { db, end } = io.createDb(applicationName);
    return { db, close: end };
  };
}

/** Rahasia dari environment, setelah berkas sumber dipastikan ada (urutan sama seperti CLI lama). */
function secretsFor(step: Exclude<StepId, "compare">, io: CliIo): { secrets: Secrets } | { exit: number } {
  const secrets: Secrets = { encryptPppoePassword: null, encryptSecret: null };
  if (step === "customers") {
    // Password PPPoE lama: hanya dienkripsi, tidak pernah dicetak atau ditulis ke laporan
    const legacyPassword = io.env.LEGACY_PPPOE_PASSWORD ?? "";
    if (legacyPassword) {
      const key = io.env.OMVI_ENCRYPTION_KEY;
      if (!key) {
        io.err("LEGACY_PPPOE_PASSWORD diisi tetapi OMVI_ENCRYPTION_KEY kosong: password tidak bisa disimpan terenkripsi.");
        return { exit: 1 };
      }
      let box: ReturnType<typeof createSecretBox>;
      try {
        box = createSecretBox(key);
      } catch (e) {
        io.err(`OMVI_ENCRYPTION_KEY tidak valid: ${(e as Error).message}`);
        return { exit: 1 };
      }
      secrets.encryptPppoePassword = () => box.encrypt(legacyPassword);
      secrets.pppoeState = "provided";
    } else {
      secrets.pppoeState = "empty-shared";
    }
  } else if (step === "stock") {
    // Kredensial superadmin ONT hanya disimpan terenkripsi; tanpa kunci, kredensial tidak disimpan
    const key = io.env.OMVI_ENCRYPTION_KEY;
    if (key) {
      try {
        const box = createSecretBox(key);
        secrets.encryptSecret = (plain) => box.encrypt(plain);
      } catch (e) {
        io.err(`OMVI_ENCRYPTION_KEY tidak valid: ${(e as Error).message}`);
        return { exit: 1 };
      }
    }
  }
  return { secrets };
}

async function runWrite(step: Exclude<StepId, "compare">, args: Args, io: CliIo): Promise<number> {
  const books = await io.loadWorkbooks(args.dir);
  // Berkas sumber diperiksa dulu: galat "export tidak ditemukan" muncul sebelum galat kunci enkripsi
  pickBooks(step, books);
  const made = secretsFor(step, io);
  if ("exit" in made) return made.exit;

  const out = await runImportStep({
    step,
    books,
    db: dbProvider(io, "omvi-migrate-sheets"),
    update: args.update,
    options: { oltName: args.olt, mapCenter: mapCenterFromString(io.env.VITE_MAP_CENTER) },
    secrets: made.secrets,
    wording: CLI_WORDING,
    now: io.now(),
    apply: args.apply,
  });

  const reportPath = await writeReport(out, io);
  io.out(out.summary);
  return finish(args, reportPath, out.failure, out.dryRun, io);
}

/** Parallel run: bandingkan export terbaru dengan ERP. Murni baca (transaksi read-only), tidak ada --apply. */
async function runCompare(args: Args, io: CliIo): Promise<number> {
  const range = resolveCompareRange({ today: args.today, from: args.from, to: args.to }, io.now(), CLI_RANGE_NAMES);
  if (!range.ok) {
    io.err(range.message);
    return 1;
  }
  const books = await io.loadWorkbooks(args.dir);
  let out: RunStepOutput;
  try {
    out = await runImportStep({
      step: "compare",
      books,
      db: dbProvider(io, "omvi-migrate-sheets-compare"),
      update: false,
      today: range.today,
      options: { from: range.from, to: range.to, mapCenter: mapCenterFromString(io.env.VITE_MAP_CENTER) },
      secrets: { encryptPppoePassword: null, encryptSecret: null },
      wording: CLI_WORDING,
      now: io.now(),
      apply: false,
    });
  } catch (e) {
    // Export ganda: CLI lama menemukannya di dalam pembandingan, jadi dilaporkan sebagai kegagalan membandingkan
    if (e instanceof ImportInputError) {
      io.err(`Gagal membandingkan: ${e.message}. Tidak ada yang diubah.`);
      return 1;
    }
    throw e;
  }
  if (out.failure) {
    io.err(out.failure);
    return 1;
  }
  const reportPath = await writeReport(out, io);
  io.out(out.summary);
  io.out(`\nLaporan lengkap: ${relative(args.baseDir, reportPath)}`);
  return args.strict && (out.compareDiffs ?? 0) > 0 ? 2 : 0;
}

function finish(args: Args, reportPath: string, failure: string | null, dryRun: boolean, io: CliIo): number {
  io.out(`\nLaporan lengkap: ${relative(args.baseDir, reportPath)}`);
  if (failure) {
    io.err(`\n${failure}`);
    return 1;
  }
  if (dryRun) io.out("\nIni simulasi. Bila laporan sudah benar, jalankan ulang dengan --apply untuk menyimpan.");
  return 0;
}

async function writeReport(out: RunStepOutput, io: CliIo): Promise<string> {
  const now = io.now();
  // Jam WIB di nama file supaya mudah dicocokkan dengan waktu menjalankan
  const wib = new Date(now.getTime() + 7 * 3600_000).toISOString();
  const stamp = wib.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const path = join(io.reportsDir, `${out.reportPrefix}-${stamp}.md`);
  await io.writeReport(path, out.markdown(now));
  return path;
}
