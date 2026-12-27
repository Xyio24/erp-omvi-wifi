/**
 * Menjalankan simulasi dan penyimpanan impor untuk menu Impor Data. Logika impornya SAMA dengan CLI (pustaka
 * @omvi/sheet-import: prepareStep lalu executeStep); di sini hanya yang khas web:
 *
 *  - Simulasi dijalankan di transaksi yang SELALU di-rollback (lapisan pengaman di atas dry-run pustaka).
 *  - Penyimpanan: satu transaksi API. Di dalamnya, berurutan: kunci advisory (satu impor sekaligus), kunci penyimpanan,
 *    prasyarat server, hitung ulang rencana (planDigest harus sama dengan simulasi), tulis lewat pustaka (savepoint),
 *    bandingkan digest hasil dengan simulasi, tulis audit. Salah satu gagal = semuanya di-rollback.
 *  - Perbandingan (compare) hanya baca: transaksi level atas "read only" dari pustaka.
 *  - Simulasi (review) hanya berlaku satu kali, terikat langkah, pilihan, dan berkas sumber.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  buildConfirmPhrase,
  confirmTier,
  EXPORT_KIND_LABELS,
  normalizePhrase,
  requiresFreshSession,
  requiresOwnerApply,
  SHEET_IMPORT_ADVISORY_LOCK,
  SHEET_IMPORT_CATALOG,
  SHEET_IMPORT_LIMITS,
  todayLocal,
  type ApplyRequest,
  type Blocker,
  type RunIssue,
  type RunMode,
  type RunOutcome,
  type RunSummary,
  type RunView,
  type SheetImportStep,
  type SimulateRequest,
} from "@omvi/core";
import { sql, type DbOrTx } from "@omvi/db";
import {
  checkSources,
  executeStep,
  ImportInputError,
  mapCenterFromString,
  pickBooks,
  pickedFileNames,
  prepareStep,
  WEB_WORDING,
  type Prepared,
  type RunStepOutput,
  type Workbook,
} from "@omvi/sheet-import";
import { db } from "../../db";
import { env } from "../../env";
import type { AuditActor } from "../../lib/audit";
import type { StaffRole } from "../../types";
import { auditImport, hashPrefix, type ImportAuditFacts } from "./audit";
import { ImportApiError, formatImportError, ImportValidationError } from "./errors";
import { readLock } from "./lock";
import { stepBlockers } from "./preflight";
import { buildSecrets } from "./secrets";
import { addReview, addRun, filesOf, nowMs, sessionStore, type ImportSession, type Review, type RunRecord, type StoredFile } from "./session-store";
import { invalidateStateMemo } from "./state";

const L = SHEET_IMPORT_LIMITS;

export interface RunCtx {
  user: { id: string; roles: readonly StaffRole[] };
  actor: AuditActor;
  /** Sesi login better-auth: dasar syarat "sesi segar" untuk langkah keuangan dan timpa. */
  authSession: { id: string; createdAt: Date };
  requestId: string;
}

// ---------------------------------------------------------------------------
// Transaksi jalur tunggal

class Rollback<T> extends Error {
  constructor(readonly value: T) {
    super("rollback");
  }
}

interface LaneResult<T> {
  value: T;
  /** true = commit; false = rollback (nilai tetap dikembalikan). */
  commit: boolean;
}

/**
 * Transaksi untuk satu run: batas waktu kunci dan perintah, lalu kunci advisory tingkat transaksi (hanya satu
 * simulasi/penyimpanan impor sekaligus di seluruh server; yang lain mendapat "busy", tidak menunggu).
 */
export async function laneTransaction<T>(fn: (tx: DbOrTx) => Promise<LaneResult<T>>): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql.raw(`set local lock_timeout = ${L.dbLockTimeoutMs}`));
      await tx.execute(sql.raw(`set local statement_timeout = ${L.dbStatementTimeoutMs}`));
      const got = await tx.execute(sql`select pg_try_advisory_xact_lock(${SHEET_IMPORT_ADVISORY_LOCK}::bigint) as ok`);
      if (got.rows[0]?.ok !== true) throw new ImportApiError("busy");
      const result = await fn(tx);
      if (!result.commit) throw new Rollback(result.value);
      return result.value;
    });
  } catch (e) {
    if (e instanceof Rollback) return e.value as T;
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Berkas dan sumber

const booksOf = (s: ImportSession): Workbook[] => filesOf(s).map((f) => f.workbook);

/** Pastikan berkas yang diunggah cukup untuk langkah ini; galat dengan kode yang jelas bila tidak. */
function assertSources(step: SheetImportStep, books: readonly Workbook[]): void {
  if (books.length === 0) throw new ImportApiError("no_session");
  const status = checkSources(step, books);
  if (status.ambiguous) throw new ImportApiError("ambiguous_source", { detail: status.ambiguous });
  if (!status.ok) {
    const tabs = step === "compare" ? "minimal satu export untuk dibandingkan (pelanggan/pembayaran, kas, atau stok)" : status.missing.map((m) => `"${m.tab}" (${EXPORT_KIND_LABELS[m.kind]})`).join(", ");
    throw new ImportApiError("source_incomplete", { tabs }, { missing: status.missing });
  }
}

/** Sidik jari berkas sumber yang dipakai langkah ini (sha256 terurut); mengikat simulasi ke isi berkasnya. */
function fingerprintOf(session: ImportSession, step: SheetImportStep): string {
  const names = new Set(pickedFileNames(pickBooks(step, booksOf(session))));
  const hashes = filesOf(session)
    .filter((f: StoredFile) => names.has(f.name))
    .map((f) => f.sha256)
    .sort();
  return createHash("sha256").update(hashes.join(",")).digest("hex");
}

function filesView(session: ImportSession, out: { files: string[] }): { name: string; sha256: string }[] {
  const byName = new Map(filesOf(session).map((f) => [f.name, f.sha256]));
  return out.files.map((name) => ({ name, sha256: byName.get(name) ?? "" }));
}

// ---------------------------------------------------------------------------
// Persiapan

interface PrepareOpts {
  today?: string | undefined;
  oltName: string | null;
  from?: string | null | undefined;
  to?: string | null | undefined;
}

async function prepareWith(step: SheetImportStep, update: boolean, opts: PrepareOpts, books: Workbook[], at: DbOrTx, now: Date): Promise<Prepared> {
  const secrets = await buildSecrets(step, at);
  return prepareStep({
    step,
    books,
    db: () => ({ db: at }),
    update,
    ...(opts.today ? { today: opts.today } : {}),
    options: { oltName: opts.oltName, from: opts.from ?? null, to: opts.to ?? null, mapCenter: mapCenterFromString(env.VITE_MAP_CENTER) },
    secrets,
    wording: WEB_WORDING,
    now,
  });
}

/** Galat masukan yang menjadi hasil "ada error" (bentuk tab berubah); sisanya menjadi galat API. */
function inputIssue(e: unknown): string {
  if (e instanceof ImportInputError) {
    if (e.kind === "structure" || e.kind === "tab") return e.webMessage;
    if (e.kind === "range") throw new ImportValidationError("periode", e.webMessage);
    if (e.kind === "ambiguous") throw new ImportApiError("ambiguous_source", { detail: e.webMessage });
    throw new ImportApiError("source_incomplete", { tabs: (e.info.tabs ?? []).map((t) => `"${t}"`).join(", ") });
  }
  throw e;
}

// ---------------------------------------------------------------------------
// Hasil run menjadi RunView

interface Normalized {
  step: SheetImportStep;
  update: boolean;
  today: string;
  files: string[];
  failure: string | null;
  committed: boolean;
  blocked: boolean;
  hasResult: boolean;
  counts: RunView["counts"];
  figures: RunView["figures"];
  tables: RunView["tables"];
  issues: { severity: "error" | "warning" | "info"; at: string; ref?: string | undefined; message: string }[];
  summary: string;
  writes: number;
  digest: string;
  planDigest: string;
  compare: RunView["compare"];
  markdown: string | null;
  reportPrefix: string;
}

function normalizeOutput(out: RunStepOutput, now: Date): Normalized {
  return {
    step: out.step,
    update: out.update,
    today: out.today,
    files: out.files,
    failure: out.failure,
    committed: out.committed,
    blocked: out.blocked,
    hasResult: out.hasResult,
    counts: out.counts,
    figures: out.figures,
    tables: out.tables,
    issues: out.issues.list,
    summary: out.summary,
    writes: out.writes,
    digest: out.digest,
    planDigest: out.planDigest,
    compare: out.compare,
    markdown: out.hasResult || out.step !== "compare" ? out.markdown(now) : null,
    reportPrefix: out.reportPrefix,
  };
}

function normalizeInputError(step: SheetImportStep, update: boolean, today: string, files: string[], message: string): Normalized {
  return {
    step,
    update,
    today,
    files,
    failure: message,
    committed: false,
    blocked: false,
    hasResult: false,
    counts: [],
    figures: [],
    tables: [],
    issues: [{ severity: "error", at: "", message }],
    summary: message,
    writes: 0,
    digest: "",
    planDigest: "",
    compare: undefined,
    markdown: null,
    reportPrefix: SHEET_IMPORT_CATALOG[step].reportPrefix,
  };
}

function outcomeOf(n: Normalized): RunOutcome {
  if (n.step === "compare") return n.failure ? "gagal" : "dibandingkan";
  if (n.committed) return n.writes > 0 ? "tersimpan" : "tidak-ada-perubahan";
  if (n.blocked) return "diblokir";
  if (n.issues.some((i) => i.severity === "error")) return "ada-error";
  if (n.failure) return "gagal";
  if (n.issues.some((i) => i.severity === "warning")) return "ada-peringatan";
  return "bersih";
}

function issueViews(n: Normalized): { issues: RunIssue[]; truncated: boolean; counts: RunView["issueCounts"] } {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const i of n.issues) counts[i.severity]++;
  const kept: RunIssue[] = [];
  let truncated = false;
  for (const severity of ["error", "warning", "info"] as const) {
    const max = L.maxIssuesInResponse[severity];
    const mine = n.issues.filter((i) => i.severity === severity);
    if (mine.length > max) truncated = true;
    for (const i of mine.slice(0, max)) kept.push({ severity, where: i.ref ? `${i.at} (${i.ref})` : i.at, message: i.message });
  }
  return { issues: kept, truncated, counts };
}

function clipReport(markdown: string | null): string | null {
  if (markdown === null || markdown === "") return null;
  if (Buffer.byteLength(markdown, "utf8") <= L.maxReportBytes) return markdown;
  const note = "\n\n> Laporan dipotong karena melebihi batas 1 MB. Isu yang tidak tampil bisa dilihat dengan menjalankan simulasi lagi per bagian.\n";
  return Buffer.from(markdown, "utf8").subarray(0, L.maxReportBytes - Buffer.byteLength(note, "utf8")).toString("utf8") + note;
}

interface ViewInput {
  session: ImportSession;
  runId: string;
  mode: RunMode;
  n: Normalized;
  durationMs: number;
  blockers: Blocker[];
  at: Date;
}

/** Susun RunView (tanpa review) beserta catatan run; belum disimpan di sesi (lihat storeRun). */
function buildRun(i: ViewInput): RunRecord {
  const { n } = i;
  const { issues, truncated, counts } = issueViews(n);
  const outcome = outcomeOf(n);
  const isWrite = n.step !== "compare";
  const canApply = i.mode === "simulasi" && isWrite && !n.failure && n.hasResult && !n.blocked && counts.error === 0 && n.writes > 0 && i.blockers.length === 0;
  const view: RunView = {
    runId: i.runId,
    step: n.step,
    mode: i.mode,
    update: n.update,
    today: n.today,
    files: filesView(i.session, n),
    outcome,
    failure: n.failure,
    committed: n.committed,
    durationMs: i.durationMs,
    counts: n.counts,
    figures: n.figures,
    tables: n.tables,
    issueCounts: counts,
    issues,
    issuesTruncated: truncated,
    summary: n.summary,
    writes: n.writes,
    digest: n.digest,
    canApply,
    blockers: i.blockers,
    reviewId: null,
    reviewExpiresAt: null,
    confirmPhrase: null,
    requiresOwner: isWrite && requiresOwnerApply(n.step, n.update),
    requiresBackupNote: isWrite && confirmTier(n.step, n.update) !== "standar",
    requiresFreshSession: isWrite && requiresFreshSession(n.step, n.update),
    warningCount: counts.warning,
    ...(n.compare ? { compare: n.compare } : {}),
  };
  const report = clipReport(n.markdown);
  const summary: RunSummary = {
    runId: i.runId,
    step: n.step,
    mode: i.mode,
    update: n.update,
    outcome,
    committed: n.committed,
    writes: n.writes,
    at: i.at.toISOString(),
    durationMs: i.durationMs,
    issueCounts: counts,
  };
  return { view, summary, report: report === null ? null : { reportPrefix: n.reportPrefix, markdown: report } };
}

/** Susun dan simpan run di sesi (untuk run yang tidak menunggu commit). */
function recordRun(i: ViewInput): RunView {
  const record = buildRun(i);
  addRun(i.session, record);
  return record.view;
}

function auditFactsOf(view: RunView, session: ImportSession): ImportAuditFacts {
  return {
    step: view.step,
    update: view.update,
    outcome: view.outcome,
    committed: view.committed,
    writes: view.writes,
    digest: view.digest,
    issueCounts: view.issueCounts,
    fileHashes: view.files.map((f) => hashPrefix(f.sha256)).filter(Boolean),
    fileCount: session.files.size,
  };
}

// ---------------------------------------------------------------------------
// Run aktif per sesi

function beginRun(session: ImportSession, step: SheetImportStep, mode: RunMode): string {
  if (session.activeRun) throw new ImportApiError("busy");
  const runId = randomUUID();
  session.activeRun = { runId, step, mode, startedAt: nowMs() };
  sessionStore.touch(session);
  return runId;
}

const endRun = (session: ImportSession): void => {
  session.activeRun = null;
};

// ---------------------------------------------------------------------------
// Simulasi

/** Perbandingan: hanya baca (transaksi level atas read-only dari pustaka), tanpa kunci advisory dan tanpa review. */
async function runCompare(opts: PrepareOpts, books: Workbook[], at: Date): Promise<Normalized> {
  let prepared: Prepared;
  try {
    prepared = await prepareWith("compare", false, opts, books, db, at);
  } catch (e) {
    // Periode salah menjadi 400 (ImportValidationError); bentuk tab berubah menjadi hasil "ada error"
    return normalizeInputError("compare", false, opts.today ?? todayLocal(at), [], inputIssue(e));
  }
  const out = await executeStep(prepared, {
    apply: false,
    db: () => ({ db }),
    txSetup: async (tx) => {
      await tx.execute(sql.raw(`set local lock_timeout = ${L.dbLockTimeoutMs}`));
      await tx.execute(sql.raw(`set local statement_timeout = ${L.dbStatementTimeoutMs}`));
    },
    formatError: formatImportError,
    now: at,
  });
  return normalizeOutput(out, at);
}

export async function runSimulate(ctx: RunCtx, session: ImportSession, req: SimulateRequest): Promise<RunView> {
  const step = req.step;
  const update = req.update ?? false;
  if (step === "compare" && update) throw new ImportValidationError("update", "Perbandingan hanya membaca; mode timpa tidak berlaku.");
  if (update && !SHEET_IMPORT_CATALOG[step].canOverwrite) throw new ImportApiError("update_not_allowed");
  const books = booksOf(session);
  assertSources(step, books);

  const runId = beginRun(session, step, "simulasi");
  const started = performance.now();
  const at = new Date();
  try {
    const opts: PrepareOpts = { today: req.today, oltName: req.oltName?.trim() || null, from: req.from ?? null, to: req.to ?? null };
    let n: Normalized;
    let blockers: Blocker[] = [];

    if (step === "compare") {
      n = await runCompare(opts, books, at);
    } else {
      const lane = await laneTransaction<{ n: Normalized; blockers: Blocker[] }>(async (tx) => {
        const found = await stepBlockers(step, tx);
        const today = opts.today ?? todayLocal(at);
        let prepared: Prepared;
        try {
          prepared = await prepareWith(step, update, { ...opts, today }, books, tx, at);
        } catch (e) {
          return { value: { n: normalizeInputError(step, update, today, [], inputIssue(e)), blockers: found }, commit: false };
        }
        const max = SHEET_IMPORT_CATALOG[step].maxPlannedRows;
        if (max !== null && prepared.plannedRows > max) throw new ImportApiError("too_many_rows", { n: prepared.plannedRows, max });
        const out = await executeStep(prepared, { apply: false, db: () => ({ db: tx }), formatError: formatImportError, now: at });
        return { value: { n: normalizeOutput(out, at), blockers: found }, commit: false };
      });
      n = lane.n;
      blockers = lane.blockers;
    }

    const view = recordRun({ session, runId, mode: "simulasi", n, durationMs: Math.round(performance.now() - started), blockers, at });
    if (view.canApply && step !== "compare") {
      const review = addReview(session, {
        step,
        update,
        today: n.today,
        oltName: opts.oltName,
        fileFingerprint: fingerprintOf(session, step),
        planDigest: n.planDigest,
        digest: n.digest,
        writes: n.writes,
        warningCount: view.warningCount,
      });
      view.reviewId = review.id;
      view.reviewExpiresAt = new Date(review.expiresAt).toISOString();
      view.confirmPhrase = buildConfirmPhrase(step, n.writes, update);
    }
    await auditImport(db, ctx.actor, "sheet_import.simulate", session.id, auditFactsOf(view, session)).catch(() => undefined);
    return view;
  } finally {
    endRun(session);
  }
}

// ---------------------------------------------------------------------------
// Penyimpanan

/** Kode penolakan yang tidak menghabiskan simulasi (prasyarat belum terpenuhi; pengguna boleh mencoba lagi). */
const KEEPS_REVIEW = new Set(["busy", "lock_closed", "pppoe_password_required"]);

function lookupReview(session: ImportSession, req: ApplyRequest): Review {
  const review = session.reviews.get(req.reviewId);
  if (!review || review.consumed || nowMs() >= review.expiresAt) throw new ImportApiError("review_missing");
  if (review.step !== req.step || review.update !== req.update) throw new ImportApiError("review_mismatch");
  let fingerprint: string;
  try {
    fingerprint = fingerprintOf(session, review.step);
  } catch {
    throw new ImportApiError("review_mismatch");
  }
  if (fingerprint !== review.fileFingerprint) throw new ImportApiError("review_mismatch");
  return review;
}

function checkConfirmations(req: ApplyRequest, review: Review): void {
  const tier = confirmTier(req.step, req.update);
  const phrase = buildConfirmPhrase(req.step, review.writes, req.update);
  if (phrase !== null && normalizePhrase(req.confirmPhrase ?? "") !== normalizePhrase(phrase)) throw new ImportApiError("phrase_mismatch");
  if (tier !== "standar") {
    const note = req.backup?.note?.trim() ?? "";
    if (req.backup?.confirmed !== true || note.length < L.backupNoteMin || note.length > L.backupNoteMax) throw new ImportApiError("backup_required");
  }
  if (review.warningCount > 0 && req.warningsAcknowledged !== review.warningCount) throw new ImportApiError("warnings_not_acknowledged");
}

export async function runApply(ctx: RunCtx, session: ImportSession, req: ApplyRequest): Promise<RunView> {
  const reject = async (e: ImportApiError): Promise<never> => {
    await auditImport(db, ctx.actor, "sheet_import.apply_rejected", session.id, { step: req.step, update: req.update, code: e.code }).catch(() => undefined);
    throw e;
  };

  try {
    if (req.update && !SHEET_IMPORT_CATALOG[req.step].canOverwrite) throw new ImportApiError("update_not_allowed");
    // Langkah keuangan dan mode timpa: hanya peran owner (super admin boleh langkah standar), dan sesi login segar
    if (requiresOwnerApply(req.step, req.update) && !ctx.user.roles.includes("owner")) throw new ImportApiError("owner_only");
    if (requiresFreshSession(req.step, req.update) && nowMs() - ctx.authSession.createdAt.getTime() > L.freshSessionMs) throw new ImportApiError("reauth_required");
  } catch (e) {
    if (e instanceof ImportApiError) return reject(e);
    throw e;
  }

  const review = lookupReview(session, req);
  try {
    checkConfirmations(req, review);
    if (!(await readLock(db, nowMs())).applyEnabled) throw new ImportApiError("lock_closed");
  } catch (e) {
    if (e instanceof ImportApiError) return reject(e);
    throw e;
  }

  const runId = beginRun(session, req.step, "simpan");
  const started = performance.now();
  const at = new Date();
  const books = booksOf(session);
  try {
    const result = await laneTransaction<{ n: Normalized; committed: RunRecord | null }>(async (tx) => {
      // Pemeriksaan penentu ada DI SINI, di dalam transaksi yang sama dengan penulisan
      if (!(await readLock(tx, nowMs())).applyEnabled) throw new ImportApiError("lock_closed");
      if ((await stepBlockers(req.step, tx)).length > 0) throw new ImportApiError("pppoe_password_required");

      let prepared: Prepared;
      try {
        prepared = await prepareWith(req.step, req.update, { today: review.today, oltName: review.oltName }, books, tx, at);
      } catch (e) {
        return { value: { n: normalizeInputError(req.step, req.update, review.today, [], inputIssue(e)), committed: null }, commit: false };
      }
      if (prepared.planDigest !== review.planDigest) throw new ImportApiError("plan_changed");
      const out = await executeStep(prepared, { apply: true, db: () => ({ db: tx }), formatError: formatImportError, now: at });
      if (out.committed && out.digest !== review.digest) throw new ImportApiError("digest_changed");
      const n = normalizeOutput(out, at);
      if (!out.committed) return { value: { n, committed: null }, commit: false };
      const record = buildRun({ session, runId, mode: "simpan", n, durationMs: Math.round(performance.now() - started), blockers: [], at });
      // Audit di transaksi yang sama: tersimpan bersama datanya atau tidak sama sekali
      await auditImport(tx, ctx.actor, "sheet_import.apply", session.id, { ...auditFactsOf(record.view, session), backupNoteGiven: req.backup?.confirmed === true });
      return { value: { n, committed: record }, commit: true };
    });

    review.consumed = true;
    if (result.committed) {
      addRun(session, result.committed);
      invalidateStateMemo();
      return result.committed.view;
    }
    const view = recordRun({ session, runId, mode: "simpan", n: result.n, durationMs: Math.round(performance.now() - started), blockers: [], at });
    await auditImport(db, ctx.actor, "sheet_import.apply", session.id, auditFactsOf(view, session)).catch(() => undefined);
    return view;
  } catch (e) {
    if (e instanceof ImportApiError) {
      if (!KEEPS_REVIEW.has(e.code)) review.consumed = true;
      await auditImport(db, ctx.actor, "sheet_import.apply_rejected", session.id, { step: req.step, update: req.update, code: e.code }).catch(() => undefined);
    } else {
      review.consumed = true;
    }
    throw e;
  } finally {
    endRun(session);
  }
}
