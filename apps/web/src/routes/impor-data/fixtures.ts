/**
 * Bahan uji sintetis untuk menu Impor Data (hanya diimpor berkas uji). Semua nilai karangan: nama berkas, jumlah, dan
 * kalimat tidak berasal dari data nyata.
 */
import { SHEET_IMPORT_CATALOG, type FileView, type ImportState, type RunView, type SheetImportStep, type StepView } from "@omvi/core";

export const NOW = Date.parse("2026-12-27T07:00:00.000Z");
export const IN_ONE_HOUR = new Date(NOW + 60 * 60_000).toISOString();
export const AN_HOUR_AGO = new Date(NOW - 60 * 60_000).toISOString();

/** Berkas sintetis dengan tab yang diminta. */
export function fileView(over: Omit<Partial<FileView>, "tabs"> & { tabs?: string[] } = {}): FileView {
  const { tabs = ["DAS AREA"], ...rest } = over;
  return {
    id: "f1",
    name: "contoh-das.xlsx",
    sizeBytes: 12_345,
    sha256: "a".repeat(64),
    uploadedAt: AN_HOUR_AGO,
    kinds: ["DAS"],
    ...rest,
    tabs: tabs.map((name) => ({ name, rows: 10 })),
  };
}

export function stepView(step: SheetImportStep, over: Partial<StepView> = {}): StepView {
  const def = SHEET_IMPORT_CATALOG[step];
  return {
    step,
    label: def.label,
    weight: def.weight,
    required: ["topology", "customers", "payments", "cash", "stock"].includes(step),
    source: { ok: true, missing: [], ambiguous: null },
    db: { present: [], importedCount: 0, lastApplyAt: null },
    canOverwrite: def.canOverwrite,
    prerequisitesNote: def.prerequisitesNote,
    lastRun: null,
    blockers: [],
    notes: [],
    ...over,
  };
}

const ALL_STEPS: SheetImportStep[] = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock", "compare"];

export function importState(over: Partial<Omit<ImportState, "steps">> & { files?: FileView[]; steps?: Partial<Record<SheetImportStep, Partial<StepView>>> } = {}): ImportState {
  const { files = [fileView()], steps = {}, ...rest } = over;
  return {
    lock: { applyEnabled: false, openUntil: null, changedAt: null },
    session: {
      id: "s1",
      startedAt: AN_HOUR_AGO,
      idleExpiresAt: IN_ONE_HOUR,
      hardExpiresAt: new Date(NOW + 2 * 60 * 60_000).toISOString(),
      files,
      activeRun: null,
      lastRuns: [],
    },
    steps: ALL_STEPS.map((s) => stepView(s, steps[s])),
    limits: { maxFileBytes: 5 * 1024 * 1024, maxFiles: 8, idleMinutes: 30 },
    ...rest,
  };
}

export function runView(over: Partial<RunView> = {}): RunView {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    step: "topology",
    mode: "simulasi",
    update: false,
    today: "2026-12-27",
    files: [{ name: "contoh-das.xlsx", sha256: "a".repeat(64) }],
    outcome: "bersih",
    failure: null,
    committed: false,
    durationMs: 1_800,
    counts: [{ label: "Area", created: 3, updated: 0, skipped: 0 }],
    figures: [],
    tables: [],
    issueCounts: { error: 0, warning: 0, info: 0 },
    issues: [],
    issuesTruncated: false,
    summary: "Simulasi bersih",
    writes: 3,
    digest: "d".repeat(64),
    canApply: true,
    blockers: [],
    reviewId: "22222222-2222-4222-8222-222222222222",
    reviewExpiresAt: new Date(NOW + 30 * 60_000).toISOString(),
    confirmPhrase: null,
    requiresOwner: false,
    requiresBackupNote: false,
    requiresFreshSession: false,
    warningCount: 0,
    ...over,
  };
}

/** Simulasi pembayaran (tingkat keuangan) dengan angka uang dan tabel total per akun. */
export function financeRun(over: Partial<RunView> = {}): RunView {
  return runView({
    step: "payments",
    counts: [{ label: "Pembayaran", created: 40, updated: 0, skipped: 2 }],
    figures: [
      { label: "Total pembayaran", kind: "money", value: 12_500_000 },
      { label: "Baris dilewati", kind: "count", value: 2, tone: "warning" },
    ],
    tables: [
      {
        title: "Total per akun",
        columns: ["Akun", "Sheet", "Hasil", "Status"],
        rows: [{ cells: ["Kas tunai", "Rp 5.000.000", "Rp 5.000.000", "COCOK"], tone: "ok" }],
      },
    ],
    writes: 40,
    confirmPhrase: "SIMPAN 40 PEMBAYARAN",
    requiresOwner: true,
    requiresBackupNote: true,
    requiresFreshSession: true,
    ...over,
  });
}
