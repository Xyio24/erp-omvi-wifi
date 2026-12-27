/**
 * Orkestrasi satu langkah impor: pilih berkas, ekstrak, (opsional) tulis, lalu susun keluaran (ringkasan,
 * laporan markdown, angka penting, digest). Dipakai CLI (runImportStep) dan API web (prepareStep lalu
 * executeStep) dengan logika yang sama; perbedaan hanya sumber berkas, sumber rahasia, teks (Wording), dan
 * penyedia database.
 *
 *  - prepareStep: pilih berkas, baca siklus tagihan, ekstrak, hitung planDigest. TIDAK menulis.
 *  - executeStep: menulis ke database (apply) atau simulasi (dry-run), lalu menyusun keluaran. Satu Prepared
 *    hanya boleh dieksekusi sekali (isu hasil penulisan ditambahkan ke daftar isu yang sama).
 *  - Penyedia database MALAS: dipanggil hanya saat database dibutuhkan, meniru kapan CLI lama membuka pool
 *    (pelanggan dan pembayaran lebih awal untuk membaca siklus tagihan; langkah lain hanya bila data sumber
 *    tanpa error). Galat penyedia tidak ditangkap.
 */
import { SHEET_IMPORT_CATALOG, todayLocal, type Figure, type FigureTable, type LatLng, type LocalDate, type RunCount, type SheetImportStep, type CompareView } from "@omvi/core";
import type { Db, DbOrTx } from "@omvi/db";
import { applyCash, type CashApplyResult } from "./cash/apply";
import { extractCash } from "./cash/extract";
import * as cashReport from "./cash/report";
import { readOnly } from "./compare/erp";
import * as compareReport from "./compare/report";
import { compareAll, countDiffs, type ComparisonResult } from "./compare/run";
import { compareViewOf } from "./compare/view";
import { resolveCompareRange } from "./compare-range";
import { applyCustomers, type CustomerApplyResult } from "./customers/apply";
import { extractCustomers } from "./customers/extract";
import * as customerReport from "./customers/report";
import { readBillingCycleDays } from "./db-helpers";
import { planDigest, resultDigest, digestJson } from "./digest";
import { ImportInputError, OltChoiceError } from "./errors";
import { countsOf, figuresOf, writesOf } from "./figures";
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
import { pickBooks, pickedFileNames, type PickedBooks } from "./steps";
import { applyTopology, type ApplyResult as TopologyApplyResult } from "./topology/apply";
import { extractTopology } from "./topology/extract";
import * as topologyReport from "./topology/report";
import type { Workbook } from "./workbook";
import { applyNodeWorkOrders, type NodeWoApplyResult } from "./work-orders/apply";
import { extractNodeWorkOrders } from "./work-orders/extract";
import * as nodeWoReport from "./work-orders/report";
import { CLI_WORDING, type PppoePasswordState, type Wording } from "./wording";

export type StepId = SheetImportStep;
export type WriteStepId = Exclude<StepId, "compare">;

/** Koneksi database yang dipakai satu langkah; `close` dipanggil setelah selesai (kolam CLI). Transaksi API tanpa close. */
export interface DbHandle {
  db: DbOrTx;
  close?: () => Promise<void>;
}
export type DbProvider = () => DbHandle | Promise<DbHandle>;

export interface Secrets {
  /** Enkripsi password PPPoE bersama (dipanggil per layanan); null = tidak diisi. */
  encryptPppoePassword: (() => string) | null;
  /** Enkripsi kredensial superadmin ONT; null = tidak disimpan. */
  encryptSecret: ((plain: string) => string) | null;
  /** Keadaan sandi PPPoE; bawaan "provided" bila ada fungsi enkripsi, selain itu "empty-shared". */
  pppoeState?: PppoePasswordState;
}

export interface PrepareInput {
  step: StepId;
  books: ReadonlyArray<Workbook>;
  db: DbProvider;
  update: boolean;
  /** Tanggal acuan YYYY-MM-DD; bawaan hari ini WIB dari `now`. Web mem-pin nilai dari simulasi. */
  today?: string;
  options: {
    oltName?: string | null;
    from?: string | null;
    to?: string | null;
    mapCenter?: LatLng | null;
    /** Siklus tagihan; bila tidak diberikan dibaca dari database (langkah pelanggan dan pembayaran). */
    cycleDays?: number;
  };
  secrets: Secrets;
  wording: Wording;
  now?: Date;
}

export interface Prepared {
  step: StepId;
  update: boolean;
  today: LocalDate;
  wording: Wording;
  picked: PickedBooks;
  /** Nama berkas sumber (urutan seperti laporan CLI). */
  pickedFiles: string[];
  plan: unknown;
  issues: Issues;
  /** Jumlah baris rencana (untuk batas ukuran lewat web). */
  plannedRows: number;
  planDigest: string;
  /** Kalimat gagal bila ekstraksi sudah menemukan error; null bila boleh lanjut ke database. */
  failure: string | null;
  options: PrepareInput["options"] & { cycleDays: number | undefined };
  secrets: Secrets;
  /** Hanya compare: periode yang dipakai. */
  range: { from: LocalDate; to: LocalDate } | null;
}

export interface ExecInput {
  apply: boolean;
  db: DbProvider;
  /** Dipanggil di awal transaksi read-only compare (mis. statement_timeout untuk web). */
  txSetup?: (tx: DbOrTx) => Promise<void>;
  /** Pesan galat tulis; bawaan e.message (perilaku CLI). API memberi fungsi yang tidak pernah memuat data. */
  formatError?: (e: unknown) => string;
  /** Tanda waktu laporan (tes dan CLI). */
  now?: Date;
}

export interface RunStepOutput {
  step: StepId;
  update: boolean;
  today: LocalDate;
  /** Hasil penulisan memang dijalankan sebagai simulasi (hanya bermakna bila hasil ada). */
  dryRun: boolean;
  /** Ada hasil penulisan (bukan berhenti karena error sumber atau galat tulis). */
  hasResult: boolean;
  /** Diblokir oleh isi database: semua di-rollback. */
  blocked: boolean;
  failure: string | null;
  /** apply diminta, tidak ada kegagalan, tidak diblokir, tanpa error: data tersimpan bila dijalankan di luar simulasi. */
  committed: boolean;
  issues: Issues;
  summary: string;
  markdown(generatedAt: Date): string;
  reportPrefix: string;
  files: string[];
  counts: RunCount[];
  figures: Figure[];
  tables: FigureTable[];
  writes: number;
  digest: string;
  planDigest: string;
  plannedRows: number;
  /** Hanya compare. */
  compare?: CompareView;
  compareDiffs?: number;
  /** Hasil mentah penulisan (untuk tes dan pembuatan angka). */
  raw: unknown;
}

const defaultFormatError = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// Implementasi per langkah

interface ExtractCtx {
  picked: PickedBooks;
  issues: Issues;
  today: LocalDate;
  cycleDays: number | undefined;
  reference: LatLng | null;
  wording: Wording;
}

interface ApplyCtx {
  dryRun: boolean;
  update: boolean;
  oltName: string | null;
  secrets: Secrets;
  wording: Wording;
}

interface ReportMeta {
  files: string[];
  generatedAt: Date;
  secrets: Secrets;
  wording: Wording;
}

interface StepImpl {
  needsCycleDays: boolean;
  extract(c: ExtractCtx): unknown;
  addIssues?(c: { issues: Issues; secrets: Secrets; wording: Wording }): void;
  plannedRows(plan: unknown): number;
  apply(db: DbOrTx, plan: unknown, issues: Issues, a: ApplyCtx): Promise<unknown>;
  /** Kalimat gagal bila hasil menyatakan diblokir; null bila tidak. */
  blockedFailure(result: unknown, wording: Wording): string | null;
  summary(plan: unknown, issues: Issues, result: unknown, wording: Wording): string;
  markdown(plan: unknown, issues: Issues, result: unknown, meta: ReportMeta): string;
  /** Kalimat gagal bila ada error sumber (bawaan sourceErrors). */
  sourceFailure?(wording: Wording): string;
}

/** Bungkus implementasi bertipe menjadi bentuk umum; tipe rencana dan hasil dijaga di dalam objeknya. */
function defineStep<P, R>(impl: {
  needsCycleDays: boolean;
  extract(c: ExtractCtx): P;
  addIssues?(c: { issues: Issues; secrets: Secrets; wording: Wording }): void;
  plannedRows(plan: P): number;
  apply(db: DbOrTx, plan: P, issues: Issues, a: ApplyCtx): Promise<R>;
  blockedFailure(result: R, wording: Wording): string | null;
  summary(plan: P, issues: Issues, result: R | null, wording: Wording): string;
  markdown(plan: P, issues: Issues, result: R | null, meta: ReportMeta): string;
  sourceFailure?(wording: Wording): string;
}): StepImpl {
  return impl as unknown as StepImpl;
}

const only = <K extends PickedBooks["step"]>(picked: PickedBooks, step: K): Extract<PickedBooks, { step: K }> => {
  if (picked.step !== step) throw new Error(`Berkas sumber bukan untuk langkah ${step}`);
  return picked as Extract<PickedBooks, { step: K }>;
};

/** Opsi titik referensi untuk extractor yang memakainya. */
const refOpts = (c: ExtractCtx) => ({ reference: c.reference, referenceLabel: c.wording.referenceSource });

const IMPLS: Record<WriteStepId, StepImpl> = {
  topology: defineStep<ReturnType<typeof extractTopology>, TopologyApplyResult>({
    needsCycleDays: false,
    extract: (c) => {
      const b = only(c.picked, "topology");
      return extractTopology(b.das, b.dbAll, c.issues, refOpts(c));
    },
    plannedRows: (p) => p.areas.length + p.rks.length + p.odps.length,
    apply: (db, plan, _issues, a) => applyTopology(db, plan, { dryRun: a.dryRun, update: a.update, oltName: a.oltName, wording: a.wording }),
    blockedFailure: () => null,
    summary: (p, i, r) => topologyReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) => topologyReport.markdownReport(p, i, r, { files: m.files, generatedAt: m.generatedAt, wording: m.wording }),
  }),
  customers: defineStep<ReturnType<typeof extractCustomers>, CustomerApplyResult>({
    needsCycleDays: true,
    extract: (c) => {
      const b = only(c.picked, "customers");
      return extractCustomers({ dbAll: b.dbAll, das: b.das, stock: b.stock }, c.issues, {
        today: c.today,
        ...refOpts(c),
        ...(c.cycleDays ? { cycleDays: c.cycleDays } : {}),
      });
    },
    addIssues: ({ issues, secrets, wording }) => {
      const issue = wording.pppoeIssue(pppoeStateOf(secrets));
      if (issue) issues.add(issue.severity, "", issue.message);
    },
    plannedRows: (p) => p.customers.length,
    apply: (db, plan, issues, a) => applyCustomers(db, plan, issues, { dryRun: a.dryRun, update: a.update, encryptPppoePassword: a.secrets.encryptPppoePassword, wording: a.wording }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked.customers : null),
    summary: (p, i, r) => customerReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) =>
      customerReport.markdownReport(p, i, r, { files: m.files, generatedAt: m.generatedAt, pppoePassword: pppoeStateOf(m.secrets) === "provided", wording: m.wording }),
  }),
  leads: defineStep<ReturnType<typeof extractLeads>, LeadApplyResult>({
    needsCycleDays: false,
    extract: (c) => extractLeads(only(c.picked, "leads").das, c.issues, { today: c.today, ...refOpts(c) }),
    plannedRows: (p) => p.leads.length,
    apply: (db, plan, issues, a) => applyLeads(db, plan, issues, { dryRun: a.dryRun, update: a.update }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked.leads : null),
    summary: (p, i, r) => leadReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) => leadReport.markdownReport(p, i, r, { generatedAt: m.generatedAt, wording: m.wording }),
  }),
  "work-orders": defineStep<ReturnType<typeof extractNodeWorkOrders>, NodeWoApplyResult>({
    needsCycleDays: false,
    extract: (c) => extractNodeWorkOrders(only(c.picked, "work-orders").das, c.issues, refOpts(c)),
    plannedRows: (p) => p.workOrders.length,
    apply: (db, plan, issues, a) => applyNodeWorkOrders(db, plan, issues, { dryRun: a.dryRun }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked["work-orders"] : null),
    summary: (p, i, r) => nodeWoReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) => nodeWoReport.markdownReport(p, i, r, { generatedAt: m.generatedAt, wording: m.wording }),
  }),
  payments: defineStep<ReturnType<typeof extractPayments>, PaymentApplyResult>({
    needsCycleDays: true,
    extract: (c) => extractPayments(only(c.picked, "payments").dbAll, c.issues, { today: c.today, ...(c.cycleDays ? { cycleDays: c.cycleDays } : {}) }),
    plannedRows: (p) => p.payments.length,
    apply: (db, plan, issues, a) => applyPayments(db, plan, issues, { dryRun: a.dryRun, update: a.update, wording: a.wording }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked.payments : null),
    summary: (p, i, r) => paymentReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) => paymentReport.markdownReport(p, i, r, { generatedAt: m.generatedAt, wording: m.wording }),
  }),
  cash: defineStep<ReturnType<typeof extractCash>, CashApplyResult>({
    needsCycleDays: false,
    extract: (c) => extractCash(only(c.picked, "cash").book, c.issues, { today: c.today }),
    plannedRows: (p) => p.rows.length,
    apply: (db, plan, issues, a) => applyCash(db, plan, issues, { dryRun: a.dryRun, update: a.update }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked.cash : null),
    summary: (p, i, r) => cashReport.consoleSummary(p, i, r),
    markdown: (p, i, r, m) => cashReport.markdownReport(p, i, r, { generatedAt: m.generatedAt, wording: m.wording }),
    sourceFailure: (w) => w.failures.sourceErrorsCash,
  }),
  stock: defineStep<ReturnType<typeof extractStock>, StockApplyResult>({
    needsCycleDays: false,
    extract: (c) => extractStock(only(c.picked, "stock").book, c.issues),
    addIssues: ({ issues, secrets, wording }) => {
      if (!secrets.encryptSecret) issues.warn("", wording.stockKeyIssue);
    },
    plannedRows: (p) => p.models.length + p.items.length + p.onts.length,
    apply: (db, plan, issues, a) => applyStock(db, plan, issues, { dryRun: a.dryRun, update: a.update, encryptSecret: a.secrets.encryptSecret, wording: a.wording }),
    blockedFailure: (r, w) => (r.blocked ? w.failures.blocked.stock : null),
    summary: (p, i, r, w) => stockReport.consoleSummary(p, i, r, w),
    markdown: (p, i, r, m) => stockReport.markdownReport(p, i, r, { generatedAt: m.generatedAt, encryption: m.secrets.encryptSecret !== null, wording: m.wording }),
  }),
};

function pppoeStateOf(secrets: Secrets): PppoePasswordState {
  return secrets.pppoeState ?? (secrets.encryptPppoePassword ? "provided" : "empty-shared");
}

// ---------------------------------------------------------------------------
// prepareStep

export async function prepareStep(input: PrepareInput): Promise<Prepared> {
  const { step, wording } = input;
  const now = input.now ?? new Date();
  const picked = pickBooks(step, input.books);
  const pickedFiles = pickedFileNames(picked);

  if (step === "compare") {
    const range = resolveCompareRange({ today: input.today ?? null, from: input.options.from ?? null, to: input.options.to ?? null }, now);
    if (!range.ok) throw new ImportInputError("range", range.message);
    const plan = { today: range.today, range: { from: range.from, to: range.to } };
    return {
      step,
      update: false,
      today: range.today,
      wording,
      picked,
      pickedFiles,
      plan,
      issues: new Issues(),
      plannedRows: 0,
      planDigest: planDigest({ step, update: false, today: range.today, plan, issues: [], cycleDays: null, reference: null, oltName: null, hasSharedPassword: false, pppoeMode: null, hasEncryptionKey: false, range: plan.range }),
      failure: null,
      options: { ...input.options, cycleDays: undefined },
      secrets: input.secrets,
      range: plan.range,
    };
  }

  const impl = IMPLS[step];
  const today = input.today ?? todayLocal(now);
  let cycleDays = input.options.cycleDays;
  if (impl.needsCycleDays && cycleDays === undefined) {
    // Siklus tagihan dari pengaturan di database (WO belum divalidasi: jatuh tempo = PSB + siklus)
    const handle = await input.db();
    try {
      cycleDays = await readBillingCycleDays(handle.db);
    } catch {
      cycleDays = undefined; // database belum bisa dibaca: pakai 30 hari; kegagalan sebenarnya dilaporkan saat menulis
    } finally {
      await handle.close?.();
    }
  }

  const issues = new Issues();
  const plan = impl.extract({ picked, issues, today, cycleDays, reference: input.options.mapCenter ?? null, wording });
  impl.addIssues?.({ issues, secrets: input.secrets, wording });
  const failure = issues.hasErrors ? (impl.sourceFailure ?? ((w: Wording) => w.failures.sourceErrors))(wording) : null;
  const state = pppoeStateOf(input.secrets);
  return {
    step,
    update: input.update,
    today,
    wording,
    picked,
    pickedFiles,
    plan,
    issues,
    plannedRows: impl.plannedRows(plan),
    planDigest: planDigest({
      step,
      update: input.update,
      today,
      plan,
      issues: issues.list,
      cycleDays: cycleDays ?? null,
      reference: (plan as { reference?: unknown }).reference ?? null,
      oltName: input.options.oltName ?? null,
      hasSharedPassword: state === "provided",
      pppoeMode: state,
      hasEncryptionKey: input.secrets.encryptSecret !== null,
    }),
    failure,
    options: { ...input.options, cycleDays },
    secrets: input.secrets,
    range: null,
  };
}

// ---------------------------------------------------------------------------
// executeStep

export async function executeStep(p: Prepared, x: ExecInput): Promise<RunStepOutput> {
  if (p.step === "compare") return executeCompare(p, x);
  const impl = IMPLS[p.step];
  const formatError = x.formatError ?? defaultFormatError;
  let result: unknown = null;
  let failure = p.failure;

  if (!failure) {
    // Penyedia dipanggil di luar try: galatnya (mis. DATABASE_URL kosong) tidak dianggap kegagalan tulis
    const handle = await x.db();
    try {
      result = await impl.apply(handle.db, p.plan, p.issues, {
        dryRun: !x.apply,
        update: p.update,
        oltName: p.options.oltName ?? null,
        secrets: p.secrets,
        wording: p.wording,
      });
      failure = impl.blockedFailure(result, p.wording);
    } catch (e) {
      result = null;
      if (e instanceof OltChoiceError && p.wording.kind === "web") {
        p.issues.error("", e.message);
        failure = p.wording.failures.blocked.topology;
      } else {
        failure = p.wording.failures.write(formatError(e));
      }
    } finally {
      await handle.close?.();
    }
  }

  const measures = figuresOf(p.step, p.plan, result);
  const blocked = Boolean(result && (result as { blocked?: boolean }).blocked);
  const generatedAtDefault = x.now ?? new Date();
  return {
    step: p.step,
    update: p.update,
    today: p.today,
    dryRun: result ? Boolean((result as { dryRun: boolean }).dryRun) : false,
    hasResult: result !== null,
    blocked,
    failure,
    committed: x.apply && result !== null && !blocked && failure === null && !p.issues.hasErrors,
    issues: p.issues,
    summary: impl.summary(p.plan, p.issues, result, p.wording),
    markdown: (generatedAt = generatedAtDefault) => impl.markdown(p.plan, p.issues, result, { files: p.pickedFiles, generatedAt, secrets: p.secrets, wording: p.wording }),
    reportPrefix: SHEET_IMPORT_CATALOG[p.step].reportPrefix,
    files: p.pickedFiles,
    counts: countsOf(p.step, result),
    figures: measures.figures,
    tables: measures.tables,
    writes: writesOf(p.step, result),
    digest: resultDigest({ step: p.step, result, issues: p.issues.list, figures: measures.figures, tables: measures.tables }),
    planDigest: p.planDigest,
    plannedRows: p.plannedRows,
    raw: result,
  };
}

async function executeCompare(p: Prepared, x: ExecInput): Promise<RunStepOutput> {
  const picked = only(p.picked, "compare");
  const formatError = x.formatError ?? defaultFormatError;
  const range = p.range!;
  let result: ComparisonResult | null = null;
  let failure: string | null = null;
  const handle = await x.db();
  try {
    result = await readOnly(handle.db as Db, async (tx) => {
      await x.txSetup?.(tx);
      return compareAll(tx, {
        today: p.today,
        range,
        books: picked.books,
        reference: p.options.mapCenter ?? null,
        formatError,
      });
    });
  } catch (e) {
    failure = `Gagal membandingkan: ${formatError(e)}. Tidak ada yang diubah.`;
  } finally {
    await handle.close?.();
  }
  const view = result ? compareViewOf(result) : undefined;
  const generatedAtDefault = x.now ?? new Date();
  return {
    step: "compare",
    update: false,
    today: p.today,
    dryRun: false,
    hasResult: result !== null,
    blocked: false,
    failure,
    committed: false,
    issues: p.issues,
    summary: result ? compareReport.consoleSummary(result) : "",
    markdown: (generatedAt = generatedAtDefault) => (result ? compareReport.markdownReport(result, { generatedAt }) : ""),
    reportPrefix: SHEET_IMPORT_CATALOG.compare.reportPrefix,
    files: p.pickedFiles,
    counts: [],
    figures: [],
    tables: [],
    writes: 0,
    digest: view ? digestJson(view) : "",
    planDigest: p.planDigest,
    plannedRows: 0,
    ...(view ? { compare: view } : {}),
    ...(result ? { compareDiffs: countDiffs(result).total } : {}),
    raw: result,
  };
}

// ---------------------------------------------------------------------------
// runImportStep (dipakai CLI)

/**
 * prepare + execute dengan satu koneksi database yang dibagi (dibuka sekali, ditutup di akhir), seperti CLI lama
 * yang membuka satu pool per perintah.
 */
export async function runImportStep(i: PrepareInput & ExecInput): Promise<RunStepOutput> {
  let handle: DbHandle | null = null;
  const shared: DbProvider = async () => {
    handle ??= await i.db();
    return { db: handle.db };
  };
  try {
    const prepared = await prepareStep({ ...i, db: shared });
    return await executeStep(prepared, {
      apply: i.apply,
      db: shared,
      ...(i.txSetup ? { txSetup: i.txSetup } : {}),
      ...(i.formatError ? { formatError: i.formatError } : {}),
      ...(i.now ? { now: i.now } : {}),
    });
  } finally {
    await (handle as DbHandle | null)?.close?.();
  }
}

export { CLI_WORDING };
