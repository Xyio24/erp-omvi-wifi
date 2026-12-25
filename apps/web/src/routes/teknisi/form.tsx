/**
 * Form hasil kerja teknisi, bertahap per jenis WO (langkah dari pwa/steps.ts, isian dari SPECS di submission-form).
 * Draf disimpan terus-menerus ke IndexedDB; "Simpan ke server" dan "Kirim hasil" masuk antrean (jalan juga tanpa sinyal).
 *
 * Tata letak (rencana 6, "Technician task flow"): mode fokus tanpa bilah tab, satu kolom, penunjuk langkah
 * "Langkah 2 dari 5: Redaman ONU", dan bilah bawah buram yang SELALU memegang satu aksi berikutnya di tempat
 * yang sama (Lanjut, Periksa, lalu Kirim hasil kerja). Ruang gulir bawah di <main> (layout) lebih tinggi dari
 * bilah ini, jadi kontrol yang difokus (mis. "Ambil foto", "Galeri") tidak pernah tertutup.
 */
import { isOltProvisioned, WO_OLT_PROVISIONED_KEYS, WO_SUBMISSION_SCHEMAS, woChecklist } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, CircleDashed, Lock, Save, Send, Play } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { toast } from "sonner";
import { Field, Input, LoadingState, Select, StatusGlyph, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { errorMessage } from "../../lib/api";
import { usePageTitle } from "../../lib/page-title";
import { cn } from "../../lib/utils";
import type { WoDetail } from "../../lib/types";
import { isDraftDirty, pickDraftSource } from "../../pwa/drafts";
import { enqueueAndFlush, useOnline, useOutboxItems } from "../../pwa/hooks";
import { draftStore, type DraftRecord } from "../../pwa/local-store";
import { collectLocalRefs, effectiveStatus, resolveLocalRefs } from "../../pwa/outbox";
import { buildSteps, firstIncompleteStep, stepProgress } from "../../pwa/steps";
import { workBlockedReason } from "../../pwa/wo-view";
import {
  initialDraft,
  selectOptions,
  SPECS,
  toSubmission,
  type Draft,
  type DraftValue,
  type MaterialDraft,
  type Spec,
} from "../work-orders/submission-form";
import type { LocationValue } from "../topology/location-input";
import { DbmInput } from "./dbm-input";
import { sendBlockReason } from "./field-model";
import { GpsField, MaterialsEditor, PhotoCaptureField, SnField, type OptionsState } from "./fields";
import { tekOptionsQuery, tekWoQuery } from "./queries";
import { TEK_APP } from "./shell-model";
import { BIG_INPUT, BIG_OUTLINE, BIG_PRIMARY, Notice, PwaError, Section } from "./ui";

/** ID sementara agar foto lokal lolos validasi UUID saat memeriksa isian di layar. */
const PLACEHOLDER_UUID = "00000000-0000-4000-8000-000000000000";

/** Isian tahap 1 yang diisi provisioning OLT (hanya tampil, server juga menolak penimpaannya). */
const PROVISIONED_PATHS: readonly string[] = WO_OLT_PROVISIONED_KEYS.map((k) => `stage1.${k}`);

/** Label isian 16px tebal (Q1a): label adalah jangkar mata saat menggulir form panjang di lapangan. */
const FIELD_LABEL = "text-base font-semibold text-ink";

export function WoFormPage({ woId }: { woId: string }) {
  const q = useQuery(tekWoQuery(woId));
  const online = useOnline();
  const [record, setRecord] = useState<DraftRecord | null | undefined>(undefined);
  usePageTitle(q.data ? `Isi hasil kerja ${q.data.code}` : null, TEK_APP);
  useEffect(() => {
    void draftStore.get(woId).then((d) => setRecord(d ?? null));
  }, [woId]);
  if (q.isPending || (q.data && record === undefined)) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-3">
        <LoadingState label="Memuat form hasil kerja…" rows={4} />
      </div>
    );
  }
  if (!q.data) {
    return (
      <div className="mx-auto max-w-2xl space-y-3 px-4 py-3">
        <BackToDetail woId={woId} />
        <PwaError title={online ? "Work order tidak bisa dibuka" : "Belum ada data tersimpan"} onRetry={() => void q.refetch()} retrying={q.isFetching}>
          {online ? errorMessage(q.error) : "Tidak ada sinyal dan work order ini belum pernah dibuka di HP ini."}
        </PwaError>
      </div>
    );
  }
  return <WoForm wo={q.data} record={record ?? null} />;
}

function BackToDetail({ woId, code }: { woId: string; code?: string }) {
  return (
    <Link to="/teknisi/wo/$woId" params={{ woId }} className="-ml-1 inline-flex min-h-12 items-center gap-2 rounded-chip px-1 text-base font-medium text-primary-ink hover:text-primary-active">
      <ArrowLeft className="size-5" aria-hidden />
      <span className="sr-only">Kembali ke detail </span>
      <span className={cn(code && "font-mono")}>{code ?? "Detail work order"}</span>
    </Link>
  );
}

function WoForm({ wo, record }: { wo: WoDetail; record: DraftRecord | null }) {
  const navigate = useNavigate();
  const { confirm } = useConfirm();
  const online = useOnline();
  const options = useQuery(tekOptionsQuery);
  const optionsState: OptionsState = options.data ? "ready" : options.isError ? "error" : "loading";
  const { items: outboxItems } = useOutboxItems(wo.id);
  const sendReasonId = useId();

  const specs = SPECS[wo.type];
  const steps = useMemo(
    () => buildSteps(
      wo.type,
      specs.map((s) => s.path),
    ),
    [wo.type, specs],
  );
  const initial = useMemo(() => initialDraft(wo.type, wo.submission), [wo.type, wo.submission]);
  const pick = pickDraftSource(record ?? undefined, wo.updatedAt);
  // PSB yang sudah diprovisioning lewat OLT: PON, SN & nomor ONU selalu dari server (draf lama tidak menimpanya)
  const provisioned = isOltProvisioned(wo.submission);
  const lockedFromServer = useMemo(
    () => (provisioned ? Object.fromEntries(Object.entries(initial).filter(([p]) => PROVISIONED_PATHS.includes(p))) : {}),
    [provisioned, initial],
  );

  const [draft, setDraft] = useState<Draft>(() => (record ? { ...initial, ...(record.values as Draft), ...lockedFromServer } : initial));
  const [step, setStep] = useState(() => Math.min(record?.step ?? 0, steps.length));
  const [serverChanged, setServerChanged] = useState(pick.serverChanged);
  const reviewIndex = steps.length;
  const inReview = step >= reviewIndex;

  // --- Simpan draf terus-menerus ---
  const latest = useRef({ draft, step });
  latest.current = { draft, step };
  const stopSaving = useRef(false);
  const hadRecord = useRef(record !== null);

  function persist() {
    if (stopSaving.current) return;
    const { draft: d, step: s } = latest.current;
    if (!hadRecord.current && !isDraftDirty(d, initial)) return;
    hadRecord.current = true;
    void draftStore.put({ woId: wo.id, woCode: wo.code, type: wo.type, values: d, step: s, baseUpdatedAt: wo.updatedAt, updatedAt: Date.now() });
  }
  useEffect(() => {
    const t = setTimeout(persist, 400);
    return () => clearTimeout(t);
    // persist membaca nilai terbaru lewat ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, step]);
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && persist();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", persist);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", persist);
      persist();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pindah langkah: kembali ke atas form, geser penunjuk langkah supaya langkah aktif terlihat, dan pindahkan
  // fokus ke judul langkah (pengguna papan ketik dan pembaca layar mulai dari isian pertama, bukan dari bilah bawah)
  const topRef = useRef<HTMLDivElement>(null);
  const currentStepRef = useRef<HTMLButtonElement>(null);
  const stepHeadingRef = useRef<HTMLSpanElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    currentStepRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    stepHeadingRef.current?.focus({ preventScroll: true });
    topRef.current?.scrollIntoView({ block: "start" });
  }, [step]);

  const set = (path: string, v: DraftValue) => setDraft((d) => ({ ...d, [path]: v }));

  // --- Validasi langsung dari skema core ---
  const submission = useMemo(() => toSubmission(wo.type, draft, wo), [wo, draft]);
  const forCheck = useMemo(() => {
    const map = new Map(collectLocalRefs(submission).map((id) => [id, PLACEHOLDER_UUID]));
    return resolveLocalRefs(submission, map).value;
  }, [submission]);
  const checklist = useMemo(() => woChecklist(wo.type, forCheck), [wo.type, forCheck]);
  const issues = useMemo(() => {
    const r = WO_SUBMISSION_SCHEMAS[wo.type].safeParse(forCheck);
    return r.success ? [] : r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  }, [wo.type, forCheck]);
  const errorFor = (path: string) => issues.find((i) => i.path === path || i.path.startsWith(`${path}.`))?.message;

  const missing = checklist.filter((c) => !c.done);
  const status = effectiveStatus(wo.status, outboxItems);
  const pendingStart = outboxItems.some((i) => i.op.type === "start" && i.status === "pending");
  const blocked = status === "assigned" ? null : status === "in_progress" ? null : workBlockedReason(status);
  const needsStart = wo.status === "assigned" && !pendingStart;
  const canSend = !blocked && !needsStart && missing.length === 0 && issues.length === 0;
  const percent = checklist.length ? Math.round(((checklist.length - missing.length) / checklist.length) * 100) : 100;

  async function startWork() {
    await enqueueAndFlush({ woId: wo.id, woCode: wo.code, op: { type: "start" } });
    toast.success(online ? "Mulai dikerjakan" : "Mulai kerja diantrekan");
  }

  async function saveToServer() {
    persist();
    await enqueueAndFlush({ woId: wo.id, woCode: wo.code, op: { type: "save", submission } });
    toast.success(online ? "Disimpan ke server" : "Disimpan di HP; dikirim saat ada sinyal");
  }

  async function sendResult() {
    if (!(await confirm({ title: "Kirim hasil kerja?", message: "Setelah dikirim, hasil hanya bisa diubah bila admin mengembalikannya untuk revisi.", confirmLabel: "Ya, kirim" }))) return;
    persist();
    stopSaving.current = true;
    await enqueueAndFlush({ woId: wo.id, woCode: wo.code, op: { type: "submit", submission } });
    toast.success(online ? "Hasil kerja dikirim" : "Hasil kerja diantrekan; terkirim saat ada sinyal");
    await navigate({ to: "/teknisi/wo/$woId", params: { woId: wo.id } });
  }

  function useServerData() {
    setDraft(initial);
    setServerChanged(false);
    toast.success("Isian diganti dengan data terbaru dari server");
  }

  const current = steps[step];

  function renderField(s: Spec) {
    const v = draft[s.path]!;
    const err = errorFor(s.path);
    if (provisioned && PROVISIONED_PATHS.includes(s.path)) {
      return (
        <div key={s.path} className="rounded-control bg-success-tint p-3">
          <p className={FIELD_LABEL}>{s.label}</p>
          <p className="mt-1 font-mono text-base text-ink">{typeof v === "string" && v ? v : "–"}</p>
          <p className="mt-1 flex items-start gap-1.5 text-sm text-ink-soft">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden /> Diisi otomatis dari provisioning OLT; tidak bisa diubah di sini.
          </p>
        </div>
      );
    }
    if (s.kind === "bool") {
      // Seluruh baris adalah label: target sentuh selebar layar, keadaan terpilih ditandai centang + tint + tepi biru
      return (
        <label
          key={s.path}
          className="flex min-h-12 items-center gap-3 rounded-control border border-outline-strong bg-surface px-4 py-3 text-base font-medium text-ink transition-colors hover:bg-surface-raised has-checked:border-primary-strong has-checked:bg-primary-subtle"
        >
          <input type="checkbox" className="size-6 shrink-0 rounded-chip accent-primary-strong" checked={v === "true"} onChange={(e) => set(s.path, e.target.checked ? "true" : "false")} />
          <span className="min-w-0">{s.label}</span>
        </label>
      );
    }
    // Isian berkelompok (beberapa kontrol): label jadi judul grup, bukan <label for> tanpa kontrol
    if (s.kind === "photos" || s.kind === "location" || s.kind === "powerArray" || s.kind === "materials") {
      return (
        <FieldGroup key={s.path} label={s.label} hint={s.hint} error={s.kind === "powerArray" ? undefined : err}>
          {s.kind === "photos" ? (
            <PhotoCaptureField woId={wo.id} woCode={wo.code} kind={s.photoKind!} value={v as string[]} onChange={(next) => set(s.path, next)} />
          ) : s.kind === "location" ? (
            <GpsField value={v as LocationValue} onChange={(loc) => set(s.path, loc)} />
          ) : s.kind === "powerArray" ? (
            <PowerArrayField value={v as string[]} errorAt={(idx) => errorFor(`${s.path}.${idx}`)} onChange={(next) => set(s.path, next)} />
          ) : (
            <MaterialsEditor value={v as MaterialDraft[]} onChange={(m) => set(s.path, m)} options={options.data} optionsState={optionsState} />
          )}
        </FieldGroup>
      );
    }
    return (
      <Field key={s.path} label={<span className={FIELD_LABEL}>{s.label}</span>} hint={s.hint} error={err}>
        {(id, describedBy) => {
          switch (s.kind) {
            case "textarea":
              return <Textarea id={id} rows={4} maxLength={2000} value={v as string} onChange={(e) => set(s.path, e.target.value)} aria-describedby={describedBy} className="text-base" />;
            case "select": {
              const opts = selectOptions(s.options!, options.data);
              return (
                <>
                  <Select id={id} className={BIG_INPUT} value={v as string} onChange={(e) => set(s.path, e.target.value)} aria-describedby={describedBy} aria-invalid={Boolean(err) || undefined}>
                    <option value="">{optionsState === "loading" && opts.length === 0 ? "Memuat pilihan…" : "Pilih"}</option>
                    {opts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                  {optionsState !== "loading" && opts.length === 0 && (
                    <p className="text-sm text-ink-muted">{optionsState === "error" ? "Pilihan belum termuat (butuh sinyal sekali). Tekan Coba lagi di atas." : "Belum ada pilihan. Minta admin melengkapinya."}</p>
                  )}
                </>
              );
            }
            case "sn":
              return <SnField id={id} value={v as string} onChange={(nv) => set(s.path, nv)} error={err} describedBy={describedBy} />;
            case "dbm":
              return <DbmInput id={id} value={v as string} onChange={(nv) => set(s.path, nv)} error={Boolean(err)} describedBy={describedBy} />;
            case "int":
              // Bilangan bulat (nomor ONU, port, rupiah): papan angka tanpa koma
              return <Input id={id} inputMode="numeric" value={v as string} onChange={(e) => set(s.path, e.target.value)} className={cn(BIG_INPUT, "tabular-nums")} aria-describedby={describedBy} aria-invalid={Boolean(err) || undefined} />;
            case "number":
              // Panjang kabel bisa berkoma (mis. 12.5 m)
              return <Input id={id} inputMode="decimal" value={v as string} onChange={(e) => set(s.path, e.target.value)} className={cn(BIG_INPUT, "tabular-nums")} aria-describedby={describedBy} aria-invalid={Boolean(err) || undefined} />;
            case "ponCode":
              // Papan teks: papan desimal berbahasa Indonesia hanya punya koma, padahal kode PON memakai titik
              return <Input id={id} inputMode="text" value={v as string} onChange={(e) => set(s.path, e.target.value)} placeholder="1.1.1" className={cn(BIG_INPUT, "font-mono")} aria-describedby={describedBy} aria-invalid={Boolean(err) || undefined} />;
            default:
              return <Input id={id} value={v as string} onChange={(e) => set(s.path, e.target.value)} className={BIG_INPUT} aria-describedby={describedBy} />;
          }
        }}
      </Field>
    );
  }

  const nextLabel = step === steps.length - 1 ? "Periksa" : "Lanjut";
  const sendReason = sendBlockReason({ blocked: Boolean(blocked), needsStart, issueCount: issues.length, missingCount: missing.length });

  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col">
      <div ref={topRef} className="scroll-mt-4 space-y-3 px-4 pt-3 pb-2">
        <BackToDetail woId={wo.id} code={wo.code} />
        <h1 className="text-2xl leading-tight font-semibold tracking-[-0.01em] text-ink">{wo.title}</h1>
        <div className="space-y-1.5">
          <div
            role="progressbar"
            aria-label="Isian wajib terisi"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 overflow-hidden rounded-pill bg-surface-sunken"
          >
            <div className="h-full rounded-pill bg-primary-strong" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-sm text-ink-soft" role="status" aria-live="polite">
            {missing.length === 0 ? "Semua isian wajib sudah terisi" : `${missing.length} isian wajib belum terisi`} · draf tersimpan otomatis di HP
          </p>
        </div>

        {/* Penunjuk langkah: langkah aktif = tebal + garis aksen 2px (gestur "yang ini"), selesai = centang hijau */}
        <nav aria-label="Langkah">
          <ol className="-mx-4 flex gap-2 overflow-x-auto px-4 pt-1 pb-2">
            {steps.map((s, i) => {
              const p = stepProgress(s, checklist);
              const done = p.complete && p.total > 0;
              return (
                <li key={s.id} className="shrink-0">
                  <StepPill ref={i === step ? currentStepRef : undefined} current={i === step} done={done} onClick={() => setStep(i)} marker={done && i !== step ? <Check className="size-5 text-success" aria-hidden /> : <span className="font-mono text-sm tabular-nums">{i + 1}</span>}>
                    {s.title}
                    {done && i !== step && <span className="sr-only"> (lengkap)</span>}
                  </StepPill>
                </li>
              );
            })}
            <li className="shrink-0">
              <StepPill ref={inReview ? currentStepRef : undefined} current={inReview} done={false} onClick={() => setStep(reviewIndex)} marker={<Send className="size-5" aria-hidden />}>
                Periksa & kirim
              </StepPill>
            </li>
          </ol>
        </nav>

        {optionsState === "error" && (
          <PwaError title="Pilihan isian belum termuat" onRetry={() => void options.refetch()} retrying={options.isFetching}>
            Daftar model ONT, barang, dan akun kas perlu sinyal sekali. Isian lain tetap bisa diisi.
          </PwaError>
        )}
        {serverChanged && (
          <Notice tone="warn" title="Data work order berubah di server">
            Draf di HP tetap dipakai. Bila admin mengubah hasil kerja (mis. mengembalikan untuk revisi), pakai data server.
            <button type="button" onClick={useServerData} className={cn(BIG_OUTLINE, "mt-2 w-full")}>
              Pakai data server
            </button>
          </Notice>
        )}
        {blocked && <Notice tone={wo.status === "cancelled" ? "danger" : "info"}>{blocked}</Notice>}
        {needsStart && !blocked && (
          // Pil putih, bukan biru: aksi terisi satu-satunya tetap di bilah bawah (RHYTHM 1); kotak kuning ini yang menonjol
          <Notice tone="warn" title="Belum dimulai">
            Tekan Mulai kerjakan agar hasil bisa dikirim. Isian di bawah tetap tersimpan sebagai draf.
            <button type="button" onClick={() => void startWork()} className={cn(BIG_OUTLINE, "mt-2 w-full")}>
              <Play className="size-5" aria-hidden /> Mulai kerjakan
            </button>
          </Notice>
        )}
      </div>

      <div className="flex-1 space-y-4 px-4 pb-4">
        {!inReview && current && (
          <Section
            title={
              <span ref={stepHeadingRef} tabIndex={-1}>
                Langkah {step + 1} dari {steps.length}: {current.title}
              </span>
            }
          >
            <div className="space-y-6">{current.paths.map((path) => renderField(specs.find((s) => s.path === path)!))}</div>
          </Section>
        )}

        {inReview && (
          <Section
            title={
              <span ref={stepHeadingRef} tabIndex={-1}>
                Periksa & kirim
              </span>
            }
          >
            <ReviewList checklist={checklist} steps={steps} onJump={(i) => setStep(i)} issues={issues} />
            <div className="mt-4 space-y-3">
              {missing.length > 0 && (
                <button type="button" onClick={() => setStep(Math.max(0, firstIncompleteStep(steps, checklist)))} className={cn(BIG_OUTLINE, "w-full")}>
                  <CircleDashed className="size-5" aria-hidden /> Ke isian kosong pertama
                </button>
              )}
              <button type="button" onClick={() => void saveToServer()} className={cn(BIG_OUTLINE, "w-full")}>
                <Save className="size-5" aria-hidden /> Simpan ke server (belum dikirim)
              </button>
              {sendReason && (
                <p id={sendReasonId} className="text-center text-base text-ink">
                  {sendReason}
                </p>
              )}
              {!online && canSend && <p className="text-center text-base text-ink-muted">Offline: hasil masuk antrean dan terkirim otomatis saat ada sinyal.</p>}
            </div>
          </Section>
        )}
      </div>

      {/* Bilah langkah: buram (bukan kaca) karena form adalah lapisan isi; jarak aman bawah karena bilah tab disembunyikan */}
      <div className="sticky bottom-0 z-10 grid grid-cols-[auto_1fr] gap-2 border-t border-outline bg-surface px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button type="button" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))} className={cn(BIG_OUTLINE, "px-4")}>
          <ArrowLeft className="size-5" aria-hidden />
          {/* Di layar 360px hanya ikon (nama tetap "Sebelumnya") agar aksi utama di kanan muat satu baris */}
          <span className="max-[23rem]:sr-only">Sebelumnya</span>
        </button>
        {inReview ? (
          <button type="button" onClick={() => void sendResult()} disabled={!canSend} aria-describedby={sendReason ? sendReasonId : undefined} className={BIG_PRIMARY}>
            <Send className="size-5" aria-hidden /> Kirim hasil kerja
          </button>
        ) : (
          <button type="button" onClick={() => setStep((s) => Math.min(reviewIndex, s + 1))} className={BIG_PRIMARY}>
            {nextLabel} <ArrowRight className="size-5" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

const StepPill = ({
  ref,
  current,
  done,
  marker,
  onClick,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  current: boolean;
  done: boolean;
  marker: ReactNode;
  onClick: () => void;
  children: ReactNode;
}) => (
  <button
    ref={ref}
    type="button"
    onClick={onClick}
    aria-current={current ? "step" : undefined}
    className={cn(
      "relative inline-flex min-h-12 items-center gap-2 rounded-pill px-4 text-base whitespace-nowrap transition-colors",
      current
        ? "bg-surface font-semibold text-ink shadow-raised ring-1 ring-outline-strong"
        : done
          ? "bg-success-tint font-medium text-ink hover:bg-surface"
          : "bg-surface font-medium text-ink-soft ring-1 ring-outline hover:text-ink",
    )}
  >
    {current && <span aria-hidden className="absolute inset-x-4 bottom-0 h-0.5 rounded-t-chip bg-primary" />}
    {marker}
    {children}
  </button>
);

/** Grup isian dengan beberapa kontrol (foto, GPS, port, material): judul grup terhubung lewat aria-labelledby. */
function FieldGroup({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={`${id}-label`} aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined} className="space-y-2">
      <p id={`${id}-label`} className={FIELD_LABEL}>
        {label}
      </p>
      {children}
      {error ? (
        <p id={`${id}-error`} className="flex items-start gap-1.5 text-sm text-danger">
          <StatusGlyph shape="square" className="mt-[5px]" /> <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Redaman output per port (RK 1:8): satu baris per port dengan label terlihat, kontrol 48px. */
function PowerArrayField({ value, errorAt, onChange }: { value: string[]; errorAt: (idx: number) => string | undefined; onChange: (next: string[]) => void }) {
  const base = useId();
  return (
    <ul className="space-y-2">
      {value.map((x, idx) => {
        const id = `${base}-p${idx}`;
        const err = errorAt(idx);
        return (
          <li key={idx} className="grid grid-cols-[4.5rem_1fr] items-center gap-2">
            <label htmlFor={id} className="text-base font-medium text-ink">
              Port {idx + 1}
            </label>
            <div className="min-w-0">
              <DbmInput id={id} label={`port ${idx + 1}`} value={x} error={Boolean(err)} onChange={(nv) => onChange(value.map((y, j) => (j === idx ? nv : y)))} />
              {err && <p className="mt-1 text-sm text-danger">{err}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ReviewList({
  checklist,
  steps,
  onJump,
  issues,
}: {
  checklist: { key: string; label: string; section: string | null; done: boolean }[];
  steps: { id: string; title: string; paths: string[] }[];
  onJump: (index: number) => void;
  issues: { path: string; message: string }[];
}) {
  const done = checklist.filter((c) => c.done).length;
  const jump = (key: string) => {
    const i = steps.findIndex((s) => s.paths.includes(key));
    if (i >= 0) onJump(i);
  };
  return (
    <div className="space-y-3">
      <p className="text-base text-ink-muted">
        {done} dari {checklist.length} isian wajib terisi.
      </p>
      <ul className="divide-y divide-outline rounded-control border border-outline">
        {checklist.map((c) => (
          <li key={c.key}>
            <button type="button" onClick={() => jump(c.key)} className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-surface-raised">
              {c.done ? <Check className="size-5 shrink-0 text-success" aria-hidden /> : <CircleDashed className="size-5 shrink-0 text-warning-ink" aria-hidden />}
              <span className={cn("min-w-0 flex-1 text-base", c.done ? "text-ink-soft" : "font-semibold text-ink")}>{c.label}</span>
              <span className={cn("shrink-0 text-sm font-medium", c.done ? "text-ink-muted" : "text-primary-ink")}>{c.done ? "Terisi" : "Isi"}</span>
            </button>
          </li>
        ))}
      </ul>
      {issues.length > 0 && (
        <div className="rounded-control bg-danger-tint p-3 text-base text-ink">
          <p className="mb-1 flex items-center gap-2 font-semibold text-danger-strong">
            <StatusGlyph shape="square" /> Isian yang salah
          </p>
          <ul className="list-disc space-y-0.5 pl-5">
            {issues.map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
