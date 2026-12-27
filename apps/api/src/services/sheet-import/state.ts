/**
 * Keadaan menu Impor Data untuk GET /api/sheet-import/state: kunci, sesi (berkas, run aktif, riwayat), dan per
 * langkah: kelengkapan sumber, isi database saat ini, catatan impor sebelumnya, dan penghalang. Hitungan database
 * diingat singkat (memo) supaya halaman yang sering disegarkan tidak membebani database; memo dibuang setelah
 * penyimpanan berhasil.
 */
import {
  IMPORT_AUDIT_ACTIONS,
  READINESS_REQUIRED_IMPORTS,
  SHEET_IMPORT_CATALOG,
  SHEET_IMPORT_LIMITS,
  SHEET_IMPORT_STEPS,
  SHEET_PARSE_LIMITS,
  type FileView,
  type ImportState,
  type ReadinessImport,
  type SheetImportStep,
  type StepView,
} from "@omvi/core";
import { areas, cashTransactions, count, customers, items, leads, odps, ontModels, onuDevices, payments, rks, subscriptions, workOrders, type DbOrTx } from "@omvi/db";
import { checkSources } from "@omvi/sheet-import";
import { db } from "../../db";
import { countImportsByAction } from "../go-live";
import { readLock } from "./lock";
import { stepBlockers } from "./preflight";
import { filesOf, idleExpiresAt, nowMs, type ImportSession } from "./session-store";

/** Tabel yang dihitung per langkah (label tampilan, tabel). */
const PRESENT: Record<SheetImportStep, { label: string; count: (tx: DbOrTx) => Promise<number> }[]> = {
  topology: [
    { label: "Area", count: (tx) => countOf(tx.select({ n: count() }).from(areas)) },
    { label: "RK", count: (tx) => countOf(tx.select({ n: count() }).from(rks)) },
    { label: "ODP", count: (tx) => countOf(tx.select({ n: count() }).from(odps)) },
  ],
  customers: [
    { label: "Pelanggan", count: (tx) => countOf(tx.select({ n: count() }).from(customers)) },
    { label: "Layanan", count: (tx) => countOf(tx.select({ n: count() }).from(subscriptions)) },
  ],
  leads: [{ label: "Lead", count: (tx) => countOf(tx.select({ n: count() }).from(leads)) }],
  "work-orders": [{ label: "Work order", count: (tx) => countOf(tx.select({ n: count() }).from(workOrders)) }],
  payments: [{ label: "Pembayaran", count: (tx) => countOf(tx.select({ n: count() }).from(payments)) }],
  cash: [{ label: "Transaksi kas", count: (tx) => countOf(tx.select({ n: count() }).from(cashTransactions)) }],
  stock: [
    { label: "Barang", count: (tx) => countOf(tx.select({ n: count() }).from(items)) },
    { label: "Model ONT", count: (tx) => countOf(tx.select({ n: count() }).from(ontModels)) },
    { label: "Perangkat ONT", count: (tx) => countOf(tx.select({ n: count() }).from(onuDevices)) },
  ],
  compare: [],
};

async function countOf(q: PromiseLike<{ n: number }[]>): Promise<number> {
  return (await q)[0]?.n ?? 0;
}

interface DbFacts {
  present: Record<SheetImportStep, { label: string; count: number }[]>;
  imported: Record<ReadinessImport, number>;
  lastApply: Record<ReadinessImport, string | null>;
}

const MEMO_MS = 10_000;
let memo: { at: number; facts: DbFacts } | null = null;

/** Buang memo hitungan (setelah penyimpanan berhasil, dan di tes). */
export function invalidateStateMemo(): void {
  memo = null;
}

async function dbFacts(): Promise<DbFacts> {
  const now = Date.now();
  if (memo && now - memo.at < MEMO_MS) return memo.facts;
  const present = {} as DbFacts["present"];
  for (const step of SHEET_IMPORT_STEPS) {
    present[step] = await Promise.all(PRESENT[step].map(async (p) => ({ label: p.label, count: await p.count(db) })));
  }
  const rows = await countImportsByAction(db);
  const imported = {} as DbFacts["imported"];
  const lastApply = {} as DbFacts["lastApply"];
  for (const step of Object.keys(IMPORT_AUDIT_ACTIONS) as ReadinessImport[]) {
    const mine = rows.filter((r) => IMPORT_AUDIT_ACTIONS[step].includes(r.action));
    imported[step] = mine.reduce((sum, r) => sum + r.n, 0);
    const last = mine.map((r) => r.last?.getTime() ?? 0).reduce((a, b) => Math.max(a, b), 0);
    lastApply[step] = last > 0 ? new Date(last).toISOString() : null;
  }
  const facts = { present, imported, lastApply };
  memo = { at: now, facts };
  return facts;
}

export function fileViewOf(f: ReturnType<typeof filesOf>[number]): FileView {
  return {
    id: f.id,
    name: f.name,
    sizeBytes: f.sizeBytes,
    sha256: f.sha256,
    uploadedAt: f.uploadedAt.toISOString(),
    kinds: f.description.kinds,
    tabs: f.description.tabs.slice(0, SHEET_PARSE_LIMITS.maxTabsListed),
  };
}

const NOTES: Partial<Record<SheetImportStep, string[]>> = {
  payments: ["Mengubah angka uang: hanya owner yang bisa menyimpan, dengan frasa konfirmasi dan catatan cadangan."],
  cash: ["Mengubah angka uang: hanya owner yang bisa menyimpan, dengan frasa konfirmasi dan catatan cadangan."],
  stock: ["Mengubah angka stok: hanya owner yang bisa menyimpan, dengan frasa konfirmasi dan catatan cadangan."],
  topology: ["Mode timpa mengubah data yang sudah ada: hanya owner, dengan frasa konfirmasi dan catatan cadangan."],
  leads: ["Mode timpa mengubah data yang sudah ada: hanya owner, dengan frasa konfirmasi dan catatan cadangan."],
  compare: ["Hanya membaca. Tidak ada yang ditulis ke database."],
};

export async function buildState(session: ImportSession | null): Promise<ImportState> {
  const now = nowMs();
  const [lock, facts] = await Promise.all([readLock(db, now), dbFacts()]);
  const files = session ? filesOf(session) : [];
  const books = files.map((f) => f.workbook);
  const runs = session ? [...session.runs.values()].map((r) => r.summary).sort((a, b) => b.at.localeCompare(a.at)) : [];

  const steps: StepView[] = [];
  for (const step of SHEET_IMPORT_STEPS) {
    const def = SHEET_IMPORT_CATALOG[step];
    const source = checkSources(step, books);
    const key = step as ReadinessImport;
    const isWrite = step !== "compare";
    steps.push({
      step,
      label: def.label,
      weight: def.weight,
      required: isWrite && READINESS_REQUIRED_IMPORTS.includes(key),
      source: { ok: source.ok, missing: source.missing, ambiguous: source.ambiguous },
      db: {
        present: facts.present[step],
        importedCount: isWrite ? facts.imported[key] : 0,
        lastApplyAt: isWrite ? facts.lastApply[key] : null,
      },
      canOverwrite: def.canOverwrite,
      prerequisitesNote: def.prerequisitesNote,
      lastRun: runs.find((r) => r.step === step) ?? null,
      blockers: await stepBlockers(step, db),
      notes: NOTES[step] ?? [],
    });
  }

  return {
    lock,
    session: session
      ? {
          id: session.id,
          startedAt: new Date(session.startedAt).toISOString(),
          idleExpiresAt: new Date(idleExpiresAt(session)).toISOString(),
          hardExpiresAt: new Date(session.hardExpiresAt).toISOString(),
          files: files.map(fileViewOf),
          activeRun: session.activeRun
            ? { runId: session.activeRun.runId, step: session.activeRun.step, mode: session.activeRun.mode, startedAt: new Date(session.activeRun.startedAt).toISOString() }
            : null,
          lastRuns: runs,
        }
      : null,
    steps,
    limits: { maxFileBytes: SHEET_IMPORT_LIMITS.maxFileBytes, maxFiles: SHEET_IMPORT_LIMITS.maxFiles, idleMinutes: SHEET_IMPORT_LIMITS.idleMinutes },
  };
}
