/**
 * Impor Data: unggah export spreadsheet lama, simulasikan, lalu simpan ke database langsung dari web (hanya owner dan
 * super admin). Halaman ini kontainer: keadaan, permintaan, dan alur; tampilan ada di components/impor-data, keputusan
 * ("apa yang harus dilakukan berikutnya", alasan tombol nonaktif) di ./model.ts dan ./apply-dialog-model.ts.
 *
 * Design Read: halaman kerja sekali pakai untuk dua owner saat cutover, desktop utama tetapi tetap nyaman di 390px,
 * terang system-ui sesuai DESIGN.md, dial ENERGY 1 / RHYTHM 2 / MOTION 1.
 *
 * Alasan (R-31):
 * - Titik fokus = satu kalimat vonis di bawah judul. Satu tombol terisi per layar: "Simpan" (di hasil simulasi), jadi
 *   tombol lain (kunci, pilih berkas, simulasikan) berbentuk outline.
 * - Berkas, hasil, dan sesi hidup di memori server dan di state halaman ini; tidak ada yang ditulis ke penyimpanan
 *   peramban atau cache PWA, dan query status dibuang 30 detik setelah halaman ditutup (gcTime).
 * - Hasil run hanya disimpan di state halaman dan dibuang bila berkas berubah, supaya angka di layar selalu sesuai
 *   berkas yang sedang ada.
 * - Bila jawaban server hilang (jaringan putus, proxy 502/504) halaman tidak menebak: ia menanyakan status ke server
 *   dan hanya melaporkan apa yang tercatat di sana, tanpa menawarkan simpan ulang.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { FileView, ImportState, RunView, SheetImportStep } from "@omvi/core";
import { HelpLink } from "../../components/help-link";
import { ApplyDialog } from "../../components/impor-data/apply-dialog";
import { FilesSection, type UploadItem } from "../../components/impor-data/files-section";
import { LockPanel } from "../../components/impor-data/lock-panel";
import { ResultPanel } from "../../components/impor-data/result-panel";
import { CompareSection, StepRow } from "../../components/impor-data/steps-section";
import { Page } from "../../components/layout/app-shell";
import { settingsAnchorFor } from "../../components/settings/anchors";
import { DeviceNotice, ErrorBlock, ForbiddenState, LoadingState, PageHeader, StatusTag } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { buildApplyRequest, type ApplyForm } from "./apply-dialog-model";
import {
  ambiguousFiles,
  DEFAULT_COMPARE_OPTIONS,
  DEFAULT_STEP_OPTIONS,
  errorCodeOf,
  errorSpendsReview,
  formatClock,
  formatCount,
  importErrorMessage,
  importVerdict,
  isOutcomeUnknown,
  lockIsOpen,
  nextStep,
  precheckUpload,
  resolveUncertain,
  saveBlockReasons,
  simulateBody,
  stepLabel,
  WRITE_STEPS,
  type CompareOptions,
  type StepOptions,
  type UncertainRun,
} from "./model";
import { applyImport, deleteImportFile, deleteImportSession, extendImportSession, importReportHref, importStateQuery, setImportLock, simulateImport, uploadImportFile } from "../../lib/sheet-import-api";
import { meQuery } from "../../lib/queries";

/** Hasil run di layar: hanya berlaku untuk himpunan berkas yang sama (`key`). */
interface ResultStore {
  key: string;
  byStep: Partial<Record<SheetImportStep, RunView>>;
  latest: SheetImportStep | null;
  /** Id simulasi yang sudah dipakai atau ditolak server (tidak berlaku lagi). */
  spent: readonly string[];
  errors: Partial<Record<SheetImportStep, string>>;
}

const EMPTY_STORE: ResultStore = { key: "", byStep: {}, latest: null, spent: [], errors: {} };

/** Catatan hasil setelah jawaban server hilang dan status sudah dicek. */
interface Resolution {
  tone: "success" | "warning" | "info";
  text: string;
  runId?: string;
}

function fileKeyOf(state: ImportState | undefined): string {
  const s = state?.session;
  return s ? `${s.id}:${s.files.map((f) => `${f.id}.${f.sha256}`).join(",")}` : "";
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Satu-satunya penahan langkah yang menunjuk ke Pengaturan adalah Password PPPoE bersama: tautan langsung ke bloknya. */
const PPPOE_SETTINGS_ANCHOR = settingsAnchorFor("Pengaturan > Password PPPoE");

/** Id run yang sudah ada di sesi (untuk mengenali run baru setelah jawaban hilang). */
const knownRunIds = (state: ImportState | undefined): string[] => state?.session?.lastRuns.map((r) => r.runId) ?? [];

export function ImporDataPage() {
  const me = useQuery(meQuery);
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const now = useNow(15_000);

  // Sama dengan server: hanya owner dan super admin; peran lain tidak memicu permintaan 403
  const canUse = me.data ? me.data.roles.some((r) => r === "owner" || r === "super_admin") : undefined;
  const isOwner = me.data?.roles.includes("owner") ?? false;

  const [uncertain, setUncertain] = useState<UncertainRun | null>(null);
  const stateQuery = useQuery({
    ...importStateQuery,
    enabled: canUse === true,
    refetchInterval: (q) => (q.state.data?.session?.activeRun || uncertain ? 3000 : false),
  });
  const state = stateQuery.data;
  const session = state?.session ?? null;
  const files: readonly FileView[] = session?.files ?? [];
  const fileKey = fileKeyOf(state);

  const [rawStore, setStore] = useState<ResultStore>(EMPTY_STORE);
  const store = rawStore.key === fileKey ? rawStore : EMPTY_STORE;

  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const uploadSeq = useRef(0);
  const [uploading, setUploading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [pending, setPending] = useState({ extend: false, deleteAll: false, deleteId: null as string | null });
  const [op, setOp] = useState<{ step: SheetImportStep; mode: "simulasi" | "simpan" } | null>(null);
  const [lockPending, setLockPending] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const [stepOptions, setStepOptions] = useState<Partial<Record<SheetImportStep, StepOptions>>>({});
  const [compareOptions, setCompareOptions] = useState<CompareOptions>(DEFAULT_COMPARE_OPTIONS);
  const [openOverride, setOpenOverride] = useState<Partial<Record<SheetImportStep, boolean>>>({});
  const [applyFor, setApplyFor] = useState<RunView | null>(null);
  const [applyPending, setApplyPending] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [backupAckSession, setBackupAckSession] = useState<string | null>(null);
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);

  const setState = (next: ImportState) => qc.setQueryData(importStateQuery.queryKey, next);
  const refreshState = () => void stateQuery.refetch();

  // Fokus ke judul hasil setelah run selesai (pembaca layar langsung membacakan hasilnya)
  useEffect(() => {
    if (!focusId) return;
    document.getElementById(focusId)?.focus();
    setFocusId(null);
  }, [focusId, store]);

  // Jawaban hilang: status server menentukan, bukan tebakan. Hanya status yang diambil sesudah jawaban hilang yang dihitung
  // (status lama belum memuat run itu dan akan terbaca "tidak ada jejak").
  const stateFetchedAt = stateQuery.dataUpdatedAt;
  useEffect(() => {
    if (!uncertain || !state) return;
    const r = resolveUncertain(state, uncertain, stateFetchedAt);
    if (r.kind === "pending") return;
    setUncertain(null);
    const label = stepLabel(uncertain.step);
    if (r.kind === "none") {
      setResolution({
        tone: "info",
        text: uncertain.mode === "simpan" ? `Server tidak mencatat penyimpanan ${label}. Tidak ada yang tersimpan.` : `Server tidak mencatat simulasi ${label}. Simulasikan lagi.`,
      });
    } else if (uncertain.mode === "simpan") {
      setResolution(
        r.run.committed
          ? { tone: "success", text: `Server mencatat penyimpanan ${label} selesai, ${formatCount(r.run.writes)} baris ditulis. Rincian hasilnya tidak sampai ke layar ini.`, runId: r.run.runId }
          : { tone: "warning", text: `Server mencatat penyimpanan ${label} dibatalkan. Tidak ada yang tersimpan.`, runId: r.run.runId },
      );
    } else {
      setResolution({ tone: "info", text: `Simulasi ${label} selesai di server, tetapi hasilnya tidak sampai ke layar ini. Simulasikan lagi untuk melihatnya.` });
    }
  }, [uncertain, state, stateFetchedAt]);

  const resetResults = () => {
    setStore(EMPTY_STORE);
    setApplyFor(null);
    setResolution(null);
  };

  const putResult = (run: RunView, spentId?: string | null) =>
    setStore((s) => {
      const base = s.key === fileKey ? s : { ...EMPTY_STORE, key: fileKey };
      return {
        ...base,
        key: fileKey,
        byStep: { ...base.byStep, [run.step]: run },
        latest: run.step,
        spent: spentId ? [...base.spent, spentId] : base.spent,
        errors: { ...base.errors, [run.step]: undefined },
      };
    });

  const setStepError = (step: SheetImportStep, message: string | undefined, spentId?: string | null) =>
    setStore((s) => {
      const base = s.key === fileKey ? s : { ...EMPTY_STORE, key: fileKey };
      return { ...base, key: fileKey, errors: { ...base.errors, [step]: message }, spent: spentId ? [...base.spent, spentId] : base.spent };
    });

  const dropResult = (step: SheetImportStep) =>
    setStore((s) => {
      if (s.key !== fileKey) return s;
      const byStep = { ...s.byStep };
      delete byStep[step];
      return { ...s, byStep, latest: s.latest === step ? null : s.latest, errors: { ...s.errors, [step]: undefined } };
    });

  // ---------------------------------------------------------------------------
  // Berkas dan sesi

  async function pickFiles(picked: File[]) {
    if (!state) return;
    const items: UploadItem[] = picked.map((f) => ({ id: ++uploadSeq.current, name: f.name, status: "menunggu" }));
    const patch = (id: number, p: Partial<UploadItem>) => setUploads((u) => u.map((x) => (x.id === id ? { ...x, ...p } : x)));
    setUploads(items);
    setUploading(true);
    setFilesError(null);
    resetResults();
    for (const [i, file] of picked.entries()) {
      const id = items[i]!.id;
      const pre = precheckUpload(file, state.limits.maxFileBytes);
      if (pre) {
        patch(id, { status: "ditolak", message: pre });
        continue;
      }
      patch(id, { status: "mengunggah" });
      try {
        const res = await uploadImportFile(file);
        setState(res.state);
        setUploads((u) => u.filter((x) => x.id !== id));
        setAnnouncement(`Berkas ${file.name} dibaca.`);
      } catch (e) {
        patch(id, { status: "ditolak", message: importErrorMessage(e) });
        setAnnouncement(`Berkas ${file.name} ditolak.`);
        // Pembatas laju atau sesi penuh berlaku untuk berkas berikutnya juga
        if (["rate_limited", "too_many_sessions", "session_superseded"].includes(errorCodeOf(e) ?? "")) {
          for (const rest of items.slice(i + 1)) patch(rest.id, { status: "ditolak", message: "Tidak dikirim karena berkas sebelumnya ditolak." });
          break;
        }
      }
    }
    setUploading(false);
    refreshState();
  }

  async function removeFile(file: FileView) {
    setPending((p) => ({ ...p, deleteId: file.id }));
    setFilesError(null);
    try {
      setState(await deleteImportFile(file.id));
      resetResults();
      setAnnouncement(`Berkas ${file.name} dihapus.`);
    } catch (e) {
      setFilesError(importErrorMessage(e));
      refreshState();
    } finally {
      setPending((p) => ({ ...p, deleteId: null }));
    }
  }

  async function removeAll() {
    const ok = await confirm({
      title: "Hapus semua berkas?",
      message: "Berkas dan semua hasil simulasi di server dibuang. Data yang sudah tersimpan di database tidak berubah.",
      confirmLabel: "Hapus semua berkas",
      destructive: true,
    });
    if (!ok) return;
    setPending((p) => ({ ...p, deleteAll: true }));
    setFilesError(null);
    try {
      setState(await deleteImportSession());
      resetResults();
      setUploads([]);
      setAnnouncement("Semua berkas dihapus.");
    } catch (e) {
      setFilesError(importErrorMessage(e));
      refreshState();
    } finally {
      setPending((p) => ({ ...p, deleteAll: false }));
    }
  }

  async function extendSession() {
    setPending((p) => ({ ...p, extend: true }));
    setFilesError(null);
    try {
      const next = await extendImportSession();
      setState(next);
      setAnnouncement(`Sesi diperpanjang sampai pukul ${formatClock(next.session?.idleExpiresAt)}.`);
    } catch (e) {
      setFilesError(importErrorMessage(e));
      refreshState();
    } finally {
      setPending((p) => ({ ...p, extend: false }));
    }
  }

  async function toggleLock(applyEnabled: boolean) {
    setLockPending(true);
    setLockError(null);
    try {
      const lock = await setImportLock(applyEnabled);
      qc.setQueryData<ImportState>(importStateQuery.queryKey, (s) => (s ? { ...s, lock } : s));
      setAnnouncement(applyEnabled ? "Penyimpanan dibuka." : "Penyimpanan dikunci.");
    } catch (e) {
      setLockError(importErrorMessage(e));
      refreshState();
    } finally {
      setLockPending(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Simulasi dan simpan

  const optionsOf = (step: SheetImportStep): StepOptions => stepOptions[step] ?? DEFAULT_STEP_OPTIONS;

  async function simulate(step: SheetImportStep) {
    if (!state) return;
    const known = knownRunIds(state);
    setOp({ step, mode: "simulasi" });
    setResolution(null);
    setOpenOverride((o) => ({ ...o, [step]: true }));
    dropResult(step);
    try {
      const run = await simulateImport(simulateBody(step, optionsOf(step), compareOptions));
      putResult(run);
      setFocusId(`impor-hasil-${step}`);
      const label = stepLabel(step);
      setAnnouncement(run.outcome === "gagal" || run.outcome === "diblokir" ? `Simulasi ${label} tidak berhasil.` : step === "compare" ? "Perbandingan selesai." : `Simulasi ${label} selesai.`);
    } catch (e) {
      setStepError(step, importErrorMessage(e));
      if (isOutcomeUnknown(e)) setUncertain({ step, mode: "simulasi", knownRunIds: known, since: Date.now() });
    } finally {
      setOp(null);
      refreshState();
    }
  }

  async function apply(run: RunView, form: ApplyForm) {
    if (!state) return;
    const known = knownRunIds(state);
    setApplyPending(true);
    setApplyError(null);
    setOp({ step: run.step, mode: "simpan" });
    setResolution(null);
    try {
      const result = await applyImport(buildApplyRequest(run, form));
      putResult(result, run.reviewId);
      setApplyFor(null);
      if (session && form.backupConfirmed) setBackupAckSession(session.id);
      setFocusId(`impor-hasil-${run.step}`);
      setAnnouncement(result.committed ? "Tersimpan." : "Penyimpanan dibatalkan, tidak ada yang tertulis.");
    } catch (e) {
      const message = importErrorMessage(e);
      if (isOutcomeUnknown(e)) {
        setApplyFor(null);
        setStepError(run.step, message, run.reviewId);
        setUncertain({ step: run.step, mode: "simpan", knownRunIds: known, since: Date.now() });
      } else if (errorSpendsReview(e)) {
        setApplyFor(null);
        setStepError(run.step, `${message} Simulasikan lagi sebelum menyimpan.`, run.reviewId);
        setFocusId(`impor-hasil-${run.step}`);
      } else {
        setApplyError(message);
      }
    } finally {
      setApplyPending(false);
      setOp(null);
      refreshState();
    }
  }

  // ---------------------------------------------------------------------------
  // Tampilan

  const activeRun = session?.activeRun ?? null;
  const busy = activeRun !== null || op !== null || applyPending;
  const lockOpen = state ? lockIsOpen(state.lock, now) : false;
  // Tanpa sesi (kedaluwarsa atau dihapus di tab lain) hasil terakhir tetap menjadi dasar kalimat "Sesi berkas berakhir"
  const latestOf = (s: ResultStore): RunView | null => (s.latest ? (s.byStep[s.latest] ?? null) : null);
  const verdict = state ? importVerdict({ state, latest: latestOf(session ? store : rawStore), now, isOwner, uncertain: uncertain !== null }) : null;
  const next = state ? nextStep(state.steps) : null;
  const pppoeBlocker = state?.steps.find((s) => s.step === "customers")?.blockers.find((b) => b.link);

  const ambiguousIdsByStep = (step: SheetImportStep) => new Set(ambiguousFiles(step, files).map((f) => f.id));
  const allAmbiguous = new Set<string>();
  for (const id of [...WRITE_STEPS, "compare" as const]) for (const fid of ambiguousIdsByStep(id)) allAmbiguous.add(fid);

  function resultPanel(step: SheetImportStep) {
    const run = store.byStep[step];
    if (!run) return null;
    const spent = run.reviewId !== null && store.spent.includes(run.reviewId);
    const canSave = run.mode === "simulasi" && step !== "compare" && !spent;
    return (
      <ResultPanel
        run={run}
        label={stepLabel(step)}
        now={now}
        headingId={`impor-hasil-${step}`}
        reportHref={importReportHref(run.runId)}
        save={
          canSave
            ? {
                reasons: saveBlockReasons(run, { lockOpen, isOwner, busy, uncertain: uncertain !== null, now, spent }),
                onOpen: () => {
                  setApplyError(null);
                  setApplyFor(run);
                },
                reasonsId: `impor-simpan-alasan-${step}`,
              }
            : undefined
        }
        renderLink={(to, label) => (
          <Link
            to={to as never}
            hash={to === "/settings" ? PPPOE_SETTINGS_ANCHOR : undefined}
            className="inline-flex min-h-6 items-center text-sm font-medium text-primary-ink underline-offset-2 hover:underline hover:text-primary-active pointer-coarse:min-h-11"
          >
            {label}
          </Link>
        )}
      />
    );
  }

  const stepRows = state ? WRITE_STEPS.map((id) => state.steps.find((s) => s.step === id)).filter((s): s is NonNullable<typeof s> => s !== undefined) : [];
  const compareView = state?.steps.find((s) => s.step === "compare");
  const isRunning = (step: SheetImportStep) => op?.step === step || activeRun?.step === step;

  return (
    <Page>
      <PageHeader
        title="Impor Data"
        description="Unggah export spreadsheet lama, simulasikan, lalu simpan ke database."
        actions={canUse === true ? <HelpLink target="imporData" /> : undefined}
      />
      {me.isError && <ErrorBlock error={me.error} onRetry={() => void me.refetch()} />}
      {canUse === false && <ForbiddenState message="Impor Data hanya untuk owner dan super admin." />}
      {(me.isPending || (canUse === true && stateQuery.isPending)) && <LoadingState label="Memuat status impor…" />}
      {canUse === true && stateQuery.isError && !state && <ErrorBlock error={stateQuery.error} onRetry={() => void stateQuery.refetch()} />}

      {state && verdict && (
        <div className="space-y-10">
          <div className="space-y-5">
            <section aria-label="Langkah berikutnya" className="max-w-read space-y-2">
              <StatusTag meta={verdict.meta} size="md" />
              <p className="text-lg font-semibold text-ink" data-testid="vonis-impor">
                {verdict.sentence}
              </p>
            </section>

            {stateQuery.isError && (
              <DeviceNotice tone="warning" role="status">
                Status terbaru dari server belum bisa dimuat. Yang tampil mungkin sudah usang.
              </DeviceNotice>
            )}
            {resolution && (
              <DeviceNotice tone={resolution.tone} role="status">
                {resolution.text}{" "}
                {resolution.runId && (
                  <a href={importReportHref(resolution.runId)} download className="font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active">
                    Unduh laporan
                  </a>
                )}
              </DeviceNotice>
            )}

            <LockPanel lock={state.lock} now={now} isOwner={isOwner} pending={lockPending} error={lockError} onToggle={(v) => void toggleLock(v)} />

            {files.length > 0 && (
              <DeviceNotice tone="warning">
                Sebelum menyimpan, buat cadangan database dengan pg_dump (docs/cutover.md bagian 6). Halaman ini tidak bisa memeriksa cadangan.
              </DeviceNotice>
            )}
            {pppoeBlocker && (
              <DeviceNotice tone="warning" role="status">
                {pppoeBlocker.message}{" "}
                <Link to="/settings" hash={PPPOE_SETTINGS_ANCHOR} className="font-medium text-primary-ink underline underline-offset-2 hover:text-primary-active">
                  Buka Pengaturan
                </Link>
              </DeviceNotice>
            )}
          </div>

          <FilesSection
            state={state}
            uploads={uploads}
            uploading={uploading}
            busy={busy}
            ambiguousIds={allAmbiguous}
            pending={pending}
            error={filesError}
            onPick={(f) => void pickFiles(f)}
            onDismissUpload={(id) => setUploads((u) => u.filter((x) => x.id !== id))}
            onDeleteFile={(f) => void removeFile(f)}
            onExtend={() => void extendSession()}
            onDeleteAll={() => void removeAll()}
          />

          <section aria-labelledby="impor-langkah" className="space-y-3" data-testid="bagian-langkah">
            <div>
              <h2 id="impor-langkah" className="text-base font-semibold text-ink">
                2. Langkah impor
              </h2>
              <p className="mt-0.5 max-w-prose text-sm text-ink-muted">Jalankan dari atas ke bawah. Tiap langkah disimulasikan dulu; simulasi tidak menulis apa pun. Pembayaran, kas, dan stok mengubah angka keuangan dan hanya bisa disimpan oleh owner.</p>
            </div>
            <ol className="border-t border-outline" aria-label="Langkah impor">
              {stepRows.map((view, i) => (
                <StepRow
                  key={view.step}
                  index={i + 1}
                  view={view}
                  steps={state.steps}
                  files={files}
                  ambiguous={ambiguousIdsByStep(view.step).size > 0}
                  isOwner={isOwner}
                  now={now}
                  options={optionsOf(view.step)}
                  onOptions={(o) => setStepOptions((s) => ({ ...s, [view.step]: o }))}
                  running={isRunning(view.step)}
                  busy={busy}
                  uncertain={uncertain !== null}
                  result={store.byStep[view.step] ?? null}
                  error={store.errors[view.step] ?? null}
                  open={openOverride[view.step] ?? (store.byStep[view.step] !== undefined || next?.step === view.step)}
                  onToggle={(open) => setOpenOverride((o) => ({ ...o, [view.step]: open }))}
                  onSimulate={() => void simulate(view.step)}
                >
                  {resultPanel(view.step)}
                </StepRow>
              ))}
            </ol>
          </section>

          {compareView && (
            <CompareSection
              view={compareView}
              files={files}
              now={now}
              options={compareOptions}
              onOptions={setCompareOptions}
              running={isRunning("compare")}
              busy={busy}
              uncertain={uncertain !== null}
              result={store.byStep.compare ?? null}
              error={store.errors.compare ?? null}
              onRun={() => void simulate("compare")}
            >
              {resultPanel("compare")}
            </CompareSection>
          )}
        </div>
      )}

      {applyFor && state && (
        <ApplyDialog
          key={applyFor.runId}
          run={applyFor}
          rememberedBackup={session !== null && backupAckSession === session.id}
          pending={applyPending}
          error={applyError}
          onSubmit={(form) => void apply(applyFor, form)}
          onClose={() => {
            setApplyFor(null);
            setApplyError(null);
          }}
        />
      )}

      <div role="status" aria-live="polite" className="sr-only" data-testid="pengumuman-impor">
        {announcement}
      </div>
    </Page>
  );
}
