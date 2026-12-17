/**
 * Form hasil kerja teknisi, bertahap per jenis WO (langkah dari pwa/steps.ts, isian dari SPECS di submission-form).
 * Draf disimpan terus-menerus ke IndexedDB; "Simpan ke server" dan "Kirim hasil" masuk antrean (jalan juga tanpa sinyal).
 */
import { isOltProvisioned, WO_OLT_PROVISIONED_KEYS, WO_SUBMISSION_SCHEMAS, woChecklist } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, CircleDashed, Save, Send, Play, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Checkbox, Field, Input, LoadingBlock, Select, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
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
import { GpsField, MaterialsEditor, PhotoCaptureField, SnField } from "./fields";
import { tekOptionsQuery, tekWoQuery } from "./queries";
import { BIG_INPUT, BIG_OUTLINE, BIG_PRIMARY, Notice, Section } from "./ui";

/** ID sementara agar foto lokal lolos validasi UUID saat memeriksa isian di layar. */
const PLACEHOLDER_UUID = "00000000-0000-4000-8000-000000000000";

/** Isian tahap 1 yang diisi provisioning OLT (hanya tampil, server juga menolak penimpaannya). */
const PROVISIONED_PATHS: readonly string[] = WO_OLT_PROVISIONED_KEYS.map((k) => `stage1.${k}`);

export function WoFormPage({ woId }: { woId: string }) {
  const q = useQuery(tekWoQuery(woId));
  const [record, setRecord] = useState<DraftRecord | null | undefined>(undefined);
  useEffect(() => {
    void draftStore.get(woId).then((d) => setRecord(d ?? null));
  }, [woId]);
  if (q.isPending || record === undefined) return <LoadingBlock />;
  if (q.isError || !q.data) {
    return (
      <div className="p-4">
        <Notice tone="danger" title="Work order tidak bisa dibuka">
          {q.error?.message ?? "Gagal memuat"}
        </Notice>
      </div>
    );
  }
  return <WoForm wo={q.data} record={record} />;
}

function WoForm({ wo, record }: { wo: WoDetail; record: DraftRecord | null }) {
  const navigate = useNavigate();
  const { confirm } = useConfirm();
  const online = useOnline();
  const options = useQuery(tekOptionsQuery);
  const { items: outboxItems } = useOutboxItems(wo.id);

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
        <div key={s.path} className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
          <div className="text-sm font-semibold text-slate-800">{s.label}</div>
          <div className="mt-0.5 font-mono text-base text-slate-900">{typeof v === "string" && v ? v : "—"}</div>
          <p className="mt-1 text-xs text-emerald-800">Diisi otomatis dari provisioning OLT; tidak bisa diubah di sini.</p>
        </div>
      );
    }
    if (s.kind === "bool") {
      return (
        <div key={s.path} className="rounded-xl border border-slate-200 p-3">
          <Checkbox label={<span className="text-base font-medium">{s.label}</span>} checked={v === "true"} onChange={(e) => set(s.path, e.target.checked ? "true" : "false")} />
        </div>
      );
    }
    return (
      <Field key={s.path} label={<span className="text-base font-semibold text-slate-800">{s.label}</span>} hint={s.hint} error={err}>
        {(id) => {
          switch (s.kind) {
            case "textarea":
              return <Textarea id={id} rows={4} maxLength={2000} value={v as string} onChange={(e) => set(s.path, e.target.value)} className="text-base" />;
            case "select": {
              const opts = selectOptions(s.options!, options.data);
              return (
                <>
                  <Select id={id} className={BIG_INPUT} value={v as string} onChange={(e) => set(s.path, e.target.value)}>
                    <option value="">— pilih —</option>
                    {opts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                  {opts.length === 0 && <p className="text-xs text-amber-700">Pilihan belum termuat (butuh sinyal sekali).</p>}
                </>
              );
            }
            case "photos":
              return <PhotoCaptureField woId={wo.id} woCode={wo.code} kind={s.photoKind!} value={v as string[]} onChange={(next) => set(s.path, next)} />;
            case "location":
              return <GpsField value={v as LocationValue} onChange={(loc) => set(s.path, loc)} />;
            case "powerArray":
              return (
                <div className="grid grid-cols-2 gap-2">
                  {(v as string[]).map((x, idx) => (
                    <label key={idx} className="block text-xs font-medium text-slate-600">
                      Port {idx + 1}
                      <DbmInput
                        compact
                        label={`output port ${idx + 1}`}
                        value={x}
                        error={Boolean(errorFor(`${s.path}.${idx}`))}
                        onChange={(nv) => set(s.path, (v as string[]).map((y, j) => (j === idx ? nv : y)))}
                      />
                    </label>
                  ))}
                </div>
              );
            case "materials":
              return <MaterialsEditor value={v as MaterialDraft[]} onChange={(m) => set(s.path, m)} options={options.data} />;
            case "sn":
              return <SnField id={id} value={v as string} onChange={(nv) => set(s.path, nv)} error={err} />;
            case "dbm":
              return <DbmInput id={id} value={v as string} onChange={(nv) => set(s.path, nv)} error={Boolean(err)} />;
            case "number":
            case "int":
              return <Input id={id} inputMode="decimal" value={v as string} onChange={(e) => set(s.path, e.target.value)} className={BIG_INPUT} aria-invalid={Boolean(err)} />;
            case "ponCode":
              return <Input id={id} inputMode="text" value={v as string} onChange={(e) => set(s.path, e.target.value)} placeholder="1.1.1" className={BIG_INPUT} aria-invalid={Boolean(err)} />;
            default:
              return <Input id={id} value={v as string} onChange={(e) => set(s.path, e.target.value)} className={BIG_INPUT} />;
          }
        }}
      </Field>
    );
  }

  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col">
      <div className="space-y-3 p-4 pb-2">
        <button type="button" onClick={() => void navigate({ to: "/teknisi/wo/$woId", params: { woId: wo.id } })} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand-700">
          <ArrowLeft className="size-4" aria-hidden /> {wo.code}
        </button>
        <h1 className="text-lg font-bold text-slate-900">{wo.title}</h1>
        <div className="space-y-1" role="status" aria-live="polite">
          <div className="h-2 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full rounded-full bg-brand-600 transition-[width]" style={{ width: `${checklist.length ? Math.round(((checklist.length - missing.length) / checklist.length) * 100) : 100}%` }} />
          </div>
          <p className="text-xs text-slate-600">
            {missing.length === 0 ? "Semua isian wajib sudah terisi" : `${missing.length} isian wajib belum terisi`} · draf tersimpan otomatis di HP
          </p>
        </div>

        {/* Penunjuk langkah */}
        <ol className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Langkah">
          {steps.map((s, i) => {
            const p = stepProgress(s, checklist);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => setStep(i)}
                  aria-current={i === step ? "step" : undefined}
                  className={cn(
                    "flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-medium",
                    i === step ? "border-brand-700 bg-brand-700 text-white" : p.complete && p.total > 0 ? "border-green-300 bg-green-50 text-green-800" : "border-slate-300 bg-white text-slate-700",
                  )}
                >
                  {p.complete && p.total > 0 && i !== step ? <Check className="size-4" aria-hidden /> : <span className="font-mono text-xs">{i + 1}</span>}
                  {s.title}
                </button>
              </li>
            );
          })}
          <li>
            <button
              type="button"
              onClick={() => setStep(reviewIndex)}
              aria-current={inReview ? "step" : undefined}
              className={cn("flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-medium", inReview ? "border-brand-700 bg-brand-700 text-white" : "border-slate-300 bg-white text-slate-700")}
            >
              <Send className="size-4" aria-hidden /> Periksa & kirim
            </button>
          </li>
        </ol>

        {serverChanged && (
          <Notice tone="warn" title="Data work order berubah di server">
            Draf di HP tetap dipakai. Bila admin mengubah hasil kerja (mis. mengembalikan untuk revisi), pakai data server.
            <button type="button" onClick={useServerData} className="mt-2 block min-h-11 rounded-lg border border-amber-400 bg-white px-3 font-semibold">
              Pakai data server
            </button>
          </Notice>
        )}
        {blocked && <Notice tone={wo.status === "cancelled" ? "danger" : "info"}>{blocked}</Notice>}
        {needsStart && !blocked && (
          <Notice tone="warn" title="Belum dimulai">
            Tekan Mulai kerjakan agar hasil bisa dikirim. Isian di bawah tetap tersimpan sebagai draf.
            <button type="button" onClick={() => void startWork()} className={`${BIG_PRIMARY} mt-2 w-full`}>
              <Play className="size-5" aria-hidden /> Mulai kerjakan
            </button>
          </Notice>
        )}
      </div>

      <div className="flex-1 space-y-4 px-4 pb-4">
        {!inReview && current && (
          <Section title={`Langkah ${step + 1} dari ${steps.length} · ${current.title}`}>
            <div className="space-y-5">{current.paths.map((path) => renderField(specs.find((s) => s.path === path)!))}</div>
          </Section>
        )}

        {inReview && (
          <Section title="Periksa & kirim">
            <ReviewList
              checklist={checklist}
              steps={steps}
              onJump={(i) => setStep(i)}
              issues={issues}
            />
            <div className="mt-4 space-y-2">
              <button type="button" onClick={() => void saveToServer()} className={`${BIG_OUTLINE} w-full`}>
                <Save className="size-5" aria-hidden /> Simpan ke server (belum dikirim)
              </button>
              <button type="button" onClick={() => void sendResult()} disabled={!canSend} className={`${BIG_PRIMARY} w-full`}>
                <Send className="size-5" aria-hidden /> Kirim hasil kerja
              </button>
              {!canSend && (
                <p className="text-center text-sm text-slate-500">
                  {blocked
                    ? "Work order ini tidak bisa dikirim saat ini."
                    : needsStart
                      ? "Mulai kerjakan dulu."
                      : issues.length > 0
                        ? "Perbaiki isian yang salah."
                        : `${missing.length} isian wajib belum terisi.`}
                </p>
              )}
              {!online && canSend && <p className="text-center text-sm text-slate-500">Offline: hasil masuk antrean dan terkirim otomatis saat ada sinyal.</p>}
            </div>
          </Section>
        )}
      </div>

      {/* Navigasi langkah */}
      <div className="sticky bottom-0 grid grid-cols-[1fr_1fr] gap-2 border-t border-slate-200 bg-white p-3">
        <button type="button" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))} className={BIG_OUTLINE}>
          <ArrowLeft className="size-5" aria-hidden /> Sebelumnya
        </button>
        {inReview ? (
          <button type="button" onClick={() => setStep(Math.max(0, firstIncompleteStep(steps, checklist)))} disabled={missing.length === 0} className={BIG_PRIMARY}>
            Isian kosong
          </button>
        ) : (
          <button type="button" onClick={() => setStep((s) => Math.min(reviewIndex, s + 1))} className={BIG_PRIMARY}>
            {step === steps.length - 1 ? "Periksa" : "Lanjut"} <ArrowRight className="size-5" aria-hidden />
          </button>
        )}
      </div>
    </div>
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
      <p className="text-sm text-slate-600">
        {done} dari {checklist.length} isian wajib terisi.
      </p>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
        {checklist.map((c) => (
          <li key={c.key}>
            <button type="button" onClick={() => jump(c.key)} className="flex min-h-12 w-full items-center gap-3 px-3 text-left">
              {c.done ? <Check className="size-5 shrink-0 text-green-600" aria-hidden /> : <CircleDashed className="size-5 shrink-0 text-amber-600" aria-hidden />}
              <span className={cn("flex-1 text-sm", c.done ? "text-slate-700" : "font-semibold text-slate-900")}>{c.label}</span>
              {!c.done && <span className="text-xs font-medium text-amber-700">Isi</span>}
            </button>
          </li>
        ))}
      </ul>
      {issues.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p className="mb-1 flex items-center gap-1.5 font-semibold">
            <TriangleAlert className="size-4" aria-hidden /> Isian yang salah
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
