/**
 * Form hasil kerja teknisi per jenis WO (komponen mandiri supaya bisa dipakai ulang di PWA teknisi).
 * Isian dideklarasikan per jenis (`SPECS`), disimpan sebagai teks di `draft`, lalu `toSubmission`
 * menyusun objek bertingkat sesuai skema API (WO_SUBMISSION_SCHEMAS). Simpan sementara boleh
 * sebagian; "Kirim hasil" mensyaratkan semua isian wajib lengkap (dicek API & checklist).
 */
import {
  GANGGUAN_CAUSE_LABELS,
  GANGGUAN_CAUSES,
  OLD_DEVICE_CONDITION_LABELS,
  OLD_DEVICE_CONDITIONS,
  WO_PAYMENT_METHOD_LABELS,
  WO_PAYMENT_METHODS,
  oltLockedPaths,
  RK_PORT_COUNT,
  WO_MAX_MATERIAL_LINES,
  type AttachmentKind,
  type WoType,
} from "@omvi/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save, Send, Trash2 } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { PhotoUpload } from "../../components/attachments/photo-upload";
import { mapQuery } from "../../components/board/query-helpers";
import { Button, Checkbox, ErrorState, FactList, Field, focusWhenLost, Input, QuerySelect, Select, Textarea, type QueryLike } from "../../components/ui";
import { api } from "../../lib/api";
import { attachmentsQuery, type Attachment } from "../../lib/attachments";
import { WO_KEYS, woOptionsQuery, useApiMutation } from "../../lib/queries";
import type { LatLng, WoDetail, WoOptions } from "../../lib/types";
import { LocationInput, locationFrom, type LocationValue } from "../topology/location-input";

export type Kind = "text" | "textarea" | "number" | "int" | "dbm" | "sn" | "ponCode" | "select" | "photos" | "location" | "bool" | "powerArray" | "materials";

export interface Spec {
  path: string;
  label: string;
  kind: Kind;
  section?: string;
  /** Sumber pilihan untuk kind "select". */
  options?: "staff" | "ontModel" | "cashAccount" | "cause" | "oldCondition" | "payMethod";
  photoKind?: AttachmentKind;
  hint?: string;
}

const S1 = "Tahap 1 · Registrasi ONT";
const S2 = "Tahap 2 · Redaman ONU";
const SF = "Final · Instalasi";
const SM = "Material terpakai";

const MATERIALS: Spec = { path: "materials", label: "Material yang dipakai", kind: "materials", section: SM };

const NODE: Spec[] = [
  { path: "installLocation", label: "Titik lokasi terpasang", kind: "location" },
  { path: "cableType", label: "Tipe kabel", kind: "text" },
  { path: "cableLengthM", label: "Panjang kabel (m)", kind: "number" },
  { path: "photoInsideIds", label: "Foto tampak dalam", kind: "photos", photoKind: "install_inside" },
  { path: "photoFarIds", label: "Foto tampak jauh", kind: "photos", photoKind: "install_far" },
  { path: "inputPowerDbm", label: "Redaman input (dBm)", kind: "dbm" },
  { path: "outputPowerDbm", label: `Redaman output port 1–${RK_PORT_COUNT} (dBm)`, kind: "powerArray" },
  { path: "personInChargeStaffId", label: "Penanggung jawab", kind: "select", options: "staff" },
  { path: "notes", label: "Catatan", kind: "textarea" },
  MATERIALS,
];

const INSTALL: Spec[] = [
  { path: "stage1.oltPonCode", label: "Kode PON OLT", kind: "ponCode", section: S1, hint: "Contoh 1.1.1" },
  { path: "stage1.ontSn", label: "SN ONT", kind: "sn", section: S1 },
  { path: "stage1.ontModelId", label: "Model ONT", kind: "select", options: "ontModel", section: S1 },
  { path: "stage1.onuIndex", label: "Nomor ONU", kind: "int", section: S1 },
  { path: "stage2.onuTxDbm", label: "Redaman TX ONU (dBm)", kind: "dbm", section: S2 },
  { path: "stage2.onuRxDbm", label: "Redaman RX ONU (dBm)", kind: "dbm", section: S2 },
  { path: "final.photoHouseIds", label: "Foto rumah", kind: "photos", photoKind: "house", section: SF },
  { path: "final.photoModemIds", label: "Foto modem / ONT", kind: "photos", photoKind: "ont", section: SF },
  { path: "final.photoSpeedtestIds", label: "Foto speedtest", kind: "photos", photoKind: "other", section: SF },
  { path: "final.odpPortPowerDbm", label: "Redaman port ODP (dBm)", kind: "dbm", section: SF },
  { path: "final.dropCableLengthM", label: "Panjang kabel drop (m)", kind: "number", section: SF },
];

const PAYMENT: Spec[] = [
  { path: "final.firstPayment.amount", label: "Nominal pembayaran pertama (Rp)", kind: "int", section: SF, hint: "Isi 0 bila belum membayar" },
  { path: "final.firstPayment.method", label: "Metode pembayaran", kind: "select", options: "payMethod", section: SF },
  { path: "final.firstPayment.cashAccountId", label: "Akun kas penerima", kind: "select", options: "cashAccount", section: SF },
];

export const SPECS: Record<WoType, Spec[]> = {
  open_area: [
    { path: "summary", label: "Ringkasan survei", kind: "textarea" },
    { path: "photoIds", label: "Foto survei", kind: "photos", photoKind: "wo_location" },
    { path: "notes", label: "Catatan", kind: "textarea" },
    MATERIALS,
  ],
  build_rk: NODE,
  build_odp: [{ path: "parentOdpPortNo", label: "Port ODP induk yang dipakai (ODP terusan)", kind: "int" }, ...NODE],
  psb: [...INSTALL, ...PAYMENT, { path: "final.notes", label: "Catatan", kind: "textarea", section: SF }, MATERIALS],
  relocate: [...INSTALL, { path: "final.notes", label: "Catatan", kind: "textarea", section: SF }, MATERIALS],
  gangguan: [
    { path: "causeCategory", label: "Penyebab gangguan", kind: "select", options: "cause" },
    { path: "actionTaken", label: "Tindakan perbaikan", kind: "textarea" },
    { path: "photoIds", label: "Foto perbaikan", kind: "photos", photoKind: "after" },
    { path: "powerAfterDbm", label: "Redaman setelah perbaikan (dBm)", kind: "dbm" },
    { path: "notes", label: "Catatan", kind: "textarea" },
    MATERIALS,
  ],
  dismantle: [
    { path: "ontReturned", label: "ONT dikembalikan", kind: "bool" },
    { path: "ontSn", label: "SN ONT yang dikembalikan", kind: "sn" },
    { path: "photoIds", label: "Foto pencabutan", kind: "photos", photoKind: "after" },
    { path: "notes", label: "Catatan", kind: "textarea" },
    MATERIALS,
  ],
  device_swap: [
    { path: "newOntSn", label: "SN ONT baru", kind: "sn" },
    { path: "newOntModelId", label: "Model ONT baru", kind: "select", options: "ontModel" },
    { path: "oldDeviceCondition", label: "Kondisi perangkat lama", kind: "select", options: "oldCondition" },
    { path: "onuRxDbm", label: "Redaman RX ONU (dBm)", kind: "dbm" },
    { path: "photoIds", label: "Foto penggantian", kind: "photos", photoKind: "ont" },
    { path: "notes", label: "Catatan", kind: "textarea" },
    MATERIALS,
  ],
};

// ---------------------------------------------------------------------------
// Isian yang dikunci provisioning OLT
// ---------------------------------------------------------------------------

export const OLT_LOCKED_HINT = "Diisi otomatis oleh provisioning OLT; tidak bisa diubah di sini, juga oleh admin.";

// ---------------------------------------------------------------------------
// Draft <-> submission
// ---------------------------------------------------------------------------

export interface MaterialDraft {
  itemId: string;
  qty: string;
}
export type DraftValue = string | string[] | LocationValue | MaterialDraft[];
export type Draft = Record<string, DraftValue>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function getPath(obj: unknown, path: string): unknown {
  let cur = obj;
  for (const k of path.split(".")) {
    if (!isRecord(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (!isRecord(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keys.at(-1)!] = value;
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function initialDraft(type: WoType, submission: unknown): Draft {
  const d: Draft = {};
  for (const s of SPECS[type]) {
    const v = getPath(submission, s.path);
    switch (s.kind) {
      case "photos":
        d[s.path] = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
        break;
      case "location":
        d[s.path] = locationFrom(isRecord(v) && typeof v.lat === "number" && typeof v.lng === "number" ? (v as unknown as LatLng) : null);
        break;
      case "powerArray":
        d[s.path] = Array.from({ length: RK_PORT_COUNT }, (_, i) => str(Array.isArray(v) ? v[i] : ""));
        break;
      case "materials":
        d[s.path] = Array.isArray(v) ? v.map((m) => ({ itemId: str(getPath(m, "itemId")), qty: str(getPath(m, "qty")) })) : [];
        break;
      case "bool":
        d[s.path] = v === true ? "true" : v === false ? "false" : "";
        break;
      default:
        d[s.path] = str(v);
    }
  }
  return d;
}

/** Objek submission dari draft; isian kosong dilewati (simpan sementara boleh sebagian). */
export function toSubmission(type: WoType, draft: Draft, wo: WoDetail): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // Isian hasil provisioning OLT tidak dikirim ulang (server mengabaikannya; jangan sampai terlihat seperti perubahan)
  const locked = oltLockedPaths(type, wo.submission);
  for (const s of SPECS[type]) {
    if (locked.includes(s.path)) continue;
    const v = draft[s.path];
    switch (s.kind) {
      case "photos":
        if ((v as string[]).length) setPath(out, s.path, v);
        break;
      case "location": {
        const p = (v as LocationValue).point;
        if (p) setPath(out, s.path, p);
        break;
      }
      case "powerArray": {
        const arr = (v as string[]).map((x) => (x.trim() === "" ? null : Number(x.replace(",", "."))));
        if (arr.some((x) => x !== null)) setPath(out, s.path, arr);
        break;
      }
      case "materials": {
        const lines = (v as MaterialDraft[]).filter((m) => m.itemId && m.qty.trim() !== "").map((m) => ({ itemId: m.itemId, qty: Number(m.qty.replace(",", ".")) }));
        if (lines.length) setPath(out, s.path, lines);
        break;
      }
      case "bool":
        if (v === "true" || v === "false") setPath(out, s.path, v === "true");
        break;
      case "number":
      case "int":
      case "dbm":
        if ((v as string).trim() !== "") setPath(out, s.path, Number((v as string).replace(",", ".")));
        break;
      case "sn":
        if ((v as string).trim() !== "") setPath(out, s.path, (v as string).trim().toUpperCase());
        break;
      default:
        if ((v as string).trim() !== "") setPath(out, s.path, (v as string).trim());
    }
  }
  // ODP terusan: ODP induk diambil dari data awal WO
  if (type === "build_odp" && typeof wo.payload.parentOdpId === "string" && getPath(out, "parentOdpPortNo") !== undefined) {
    out.parentOdpId = wo.payload.parentOdpId;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Isian
// ---------------------------------------------------------------------------

/** Ukuran gambar mini (px): atribut width/height mencegah pergeseran tata letak saat foto termuat (R-40). */
const THUMB = 80;
const PICK_THUMB = 44;

/** Elemen ke-i (atau terakhir bila i = -1) yang cocok dengan selektor di dalam wadah. */
function nthIn(wrap: HTMLElement | null, selector: string, i: number): HTMLElement | null {
  const all = wrap ? [...wrap.querySelectorAll<HTMLElement>(selector)] : [];
  return (i < 0 ? all.at(i) : all[i]) ?? null;
}

function PhotoField({ woId, kind, label, value, onAdd, onRemove }: { woId: string; kind: AttachmentKind; label: string; value: string[]; onAdd: (id: string) => void; onRemove: (id: string) => void }) {
  const qc = useQueryClient();
  const query = attachmentsQuery("work_order", woId);
  const list = useQuery(query);
  const byId = new Map((list.data ?? []).map((a) => [a.id, a]));
  const available = (list.data ?? []).filter((a) => a.isImage && !value.includes(a.id));
  // "Lepas" dan "Pakai foto lain" menghapus tombolnya sendiri: fokus ke tombol yang menggantikan posisinya
  const wrapRef = useRef<HTMLDivElement>(null);
  const at = (selector: string, i: number) => () => nthIn(wrapRef.current, selector, i);
  const remove = (id: string, i: number) => {
    onRemove(id);
    focusWhenLost(at("[data-photo-remove]", i), at("[data-photo-remove]", i - 1), at("[data-photo-pick]", 0), at("[data-photo-upload] button", 0));
  };
  const pick = (id: string, i: number) => {
    onAdd(id);
    focusWhenLost(at("[data-photo-pick]", i), at("[data-photo-pick]", i - 1), at("[data-photo-remove]", -1));
  };
  // Foto yang baru diunggah langsung masuk daftar (tanpa menunggu daftar dimuat ulang), jadi kotaknya tidak sempat
  // menulis "Foto tidak ada" padahal unggahan berhasil
  const uploaded = (a: Attachment) => {
    qc.setQueryData(query.queryKey, (old) => (old && !old.some((x) => x.id === a.id) ? [...old, a] : old));
    onAdd(a.id);
  };
  return (
    <div ref={wrapRef} className="space-y-3">
      {value.length > 0 && (
        <ul aria-label={`${label} terpilih`} className="flex flex-wrap gap-3">
          {value.map((id, i) => {
            const a = byId.get(id);
            return (
              <li key={id} className="flex w-20 flex-col items-center gap-1">
                {a?.fileUrl ? (
                  <img src={a.fileUrl} alt={`${label} ${i + 1}`} width={THUMB} height={THUMB} className="size-20 rounded-chip border border-outline object-cover" />
                ) : (
                  <span className="flex size-20 items-center justify-center rounded-chip bg-surface-sunken px-1 text-center text-xs text-ink-soft">
                    {list.isPending || list.isFetching ? "Memuat foto" : list.isError ? "Foto gagal dimuat" : "Foto tidak ada"}
                  </span>
                )}
                <Button variant="ghost" size="sm" onClick={() => remove(id, i)} aria-label={`Lepas ${label.toLowerCase()} ${i + 1} dari isian ini`} data-photo-remove>
                  Lepas
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {available.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-ink-muted">Pakai foto lain yang sudah diunggah ke WO ini:</p>
          <div className="flex flex-wrap gap-2">
            {available.slice(0, 8).map((a, i) => (
              <button
                key={a.id}
                type="button"
                onClick={() => pick(a.id, i)}
                className="size-11 overflow-hidden rounded-chip border border-outline-strong hover:border-ink-muted hover:ring-2 hover:ring-ink/15 active:opacity-80"
                aria-label={`Pakai foto lain ${i + 1} untuk ${label.toLowerCase()}`}
                data-photo-pick
              >
                {a.fileUrl && <img src={a.fileUrl} alt="" width={PICK_THUMB} height={PICK_THUMB} className="size-full object-cover" />}
              </button>
            ))}
          </div>
        </div>
      )}
      {list.isError && <ErrorState title="Daftar foto WO gagal dimuat" error={list.error} onRetry={() => void list.refetch()} />}
      <div data-photo-upload>
        <PhotoUpload ownerType="work_order" ownerId={woId} kinds={[kind]} defaultKind={kind} onUploaded={uploaded} />
      </div>
    </div>
  );
}

function MaterialsField({ value, onChange, options }: { value: MaterialDraft[]; onChange: (v: MaterialDraft[]) => void; options: QueryLike<WoOptions> }) {
  const items = mapQuery(options, (o) => o.items);
  // Baris yang dihapus membawa tombolnya: fokus ke pilihan barang baris yang menggantikan posisinya, baris
  // sebelumnya, atau "Tambah material" bila tidak ada baris lagi
  const wrapRef = useRef<HTMLDivElement>(null);
  const at = (selector: string, i: number) => () => nthIn(wrapRef.current, selector, i);
  const removeRow = (i: number) => {
    onChange(value.filter((_, j) => j !== i));
    focusWhenLost(at("[data-material-row] select", i), at("[data-material-row] select", i - 1), at("[data-material-add]", 0));
  };
  const baseId = useId();
  return (
    <div ref={wrapRef} className="space-y-2">
      {value.length > 0 && (
        // Kepala kolom terlihat; nama tiap kontrol di baris menunjuk ke sini lewat aria-labelledby (R-39)
        <div className="flex items-end gap-2 text-sm font-medium text-ink">
          <span id={`${baseId}-barang`} className="min-w-0 flex-1">
            Barang
          </span>
          <span id={`${baseId}-jumlah`} className="w-24 shrink-0">
            Jumlah
          </span>
          <span aria-hidden className="w-9 shrink-0 pointer-coarse:w-11" />
        </div>
      )}
      {value.map((m, i) => (
        <div key={i} className="flex items-start gap-2" data-material-row>
          <QuerySelect
            aria-labelledby={`${baseId}-barang`}
            className="min-w-0 flex-1"
            query={items}
            placeholder="Pilih barang"
            emptyLabel="Belum ada barang di inventaris"
            optionValue={(it) => it.id}
            optionLabel={(it) => `${it.name} (${it.unit})`}
            value={m.itemId}
            onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, itemId: e.target.value } : x)))}
          />
          <Input aria-labelledby={`${baseId}-jumlah`} inputMode="decimal" className="w-24" value={m.qty} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
          <Button variant="ghost" size="icon" onClick={() => removeRow(i)} aria-label={`Hapus baris material ${i + 1}`}>
            <Trash2 className="size-4 text-danger" aria-hidden />
          </Button>
        </div>
      ))}
      {value.length < WO_MAX_MATERIAL_LINES && (
        <Button variant="outline" size="sm" onClick={() => onChange([...value, { itemId: "", qty: "" }])} data-material-add>
          <Plus className="size-4" aria-hidden /> Tambah material
        </Button>
      )}
    </div>
  );
}

/** Teks pilihan kosong per sumber pilihan ("Pilih …" yang spesifik, bukan "Pilih" saja). */
const SELECT_PLACEHOLDER: Record<NonNullable<Spec["options"]>, string> = {
  staff: "Pilih penanggung jawab",
  ontModel: "Pilih model ONT",
  cashAccount: "Pilih akun kas",
  cause: "Pilih penyebab",
  oldCondition: "Pilih kondisi",
  payMethod: "Pilih metode",
};

/** Pilihan yang datang dari /work-orders/options (punya keadaan memuat dan galat sendiri). */
const QUERY_OPTION_KINDS = new Set<NonNullable<Spec["options"]>>(["staff", "ontModel", "cashAccount"]);

export function selectOptions(kind: NonNullable<Spec["options"]>, options: WoOptions | undefined): { value: string; label: string }[] {
  switch (kind) {
    case "staff":
      return (options?.technicians ?? []).map((t) => ({ value: t.id, label: t.name }));
    case "ontModel":
      return (options?.ontModels ?? []).map((m) => ({ value: m.id, label: m.name }));
    case "cashAccount":
      return (options?.cashAccounts ?? []).map((a) => ({ value: a.id, label: a.name }));
    case "cause":
      return GANGGUAN_CAUSES.map((c) => ({ value: c, label: GANGGUAN_CAUSE_LABELS[c] }));
    case "oldCondition":
      return OLD_DEVICE_CONDITIONS.map((c) => ({ value: c, label: OLD_DEVICE_CONDITION_LABELS[c] }));
    case "payMethod":
      return WO_PAYMENT_METHODS.map((m) => ({ value: m, label: WO_PAYMENT_METHOD_LABELS[m] }));
  }
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

export function SubmissionForm({ wo, onDone }: { wo: WoDetail; onDone?: () => void }) {
  const options = useQuery(woOptionsQuery);
  const [draft, setDraft] = useState<Draft>(() => initialDraft(wo.type, wo.submission));
  // Isian diisi ulang dari data terbaru setiap kali WO berubah (simpan sendiri atau perubahan dari perangkat lain),
  // tanpa memasang ulang form: tombol yang baru dipakai tetap ada dan fokus tidak jatuh ke body
  const [draftOf, setDraftOf] = useState(wo.updatedAt);
  if (draftOf !== wo.updatedAt) {
    setDraftOf(wo.updatedAt);
    setDraft(initialDraft(wo.type, wo.submission));
  }
  const specs = SPECS[wo.type];
  const locked = oltLockedPaths(wo.type, wo.submission);
  const set = (path: string, v: DraftValue) => setDraft((d) => ({ ...d, [path]: v }));
  const addPhoto = (path: string, id: string) =>
    setDraft((d) => {
      const cur = d[path] as string[];
      return cur.includes(id) ? d : { ...d, [path]: [...cur, id] };
    });

  const save = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/submission`, { method: "PATCH", body: { submission: toSubmission(wo.type, draft, wo) } }),
    invalidate: WO_KEYS,
    success: "Hasil kerja disimpan sementara",
  });
  const submit = useApiMutation({
    fn: () => api<WoDetail>(`/work-orders/${wo.id}/submit`, { method: "POST", body: { submission: toSubmission(wo.type, draft, wo) } }),
    invalidate: WO_KEYS,
    success: "Hasil kerja dikirim untuk validasi",
    onSuccess: () => onDone?.(),
  });
  const busy = save.isPending || submit.isPending;

  // Kelompokkan per bagian, urutan kemunculan dipertahankan
  const sections: { title: string | null; specs: Spec[] }[] = [];
  for (const s of specs) {
    const title = s.section ?? null;
    const last = sections.at(-1);
    if (last && last.title === title) last.specs.push(s);
    else sections.push({ title, specs: [s] });
  }

  /** Isian berupa kelompok kontrol (foto, port, material) memakai fieldset + legend, bukan label tanpa sasaran. */
  function group(s: Spec, body: ReactNode) {
    return (
      <fieldset key={s.path} className="min-w-0 space-y-1.5 sm:col-span-2">
        <legend className="text-sm font-medium text-ink">{s.label}</legend>
        {s.hint && <p className="text-xs text-ink-muted">{s.hint}</p>}
        {body}
      </fieldset>
    );
  }

  return (
    <div className="space-y-8">
      {sections.map((sec, i) => (
        <section key={i} className="space-y-4">
          {sec.title && <h3 className="text-base font-semibold text-ink">{sec.title}</h3>}
          <div className="grid gap-4 sm:grid-cols-2">
            {sec.specs.map((s) => {
              const v = draft[s.path]!;
              if (s.kind === "bool") {
                return (
                  <div key={s.path} className="sm:col-span-2">
                    <Checkbox label={s.label} checked={v === "true"} onChange={(e) => set(s.path, e.target.checked ? "true" : "false")} />
                  </div>
                );
              }
              if (s.kind === "location") {
                return <LocationInput key={s.path} label={s.label} value={v as LocationValue} onChange={(loc) => set(s.path, loc)} className="sm:col-span-2" bigGpsButton />;
              }
              if (locked.includes(s.path)) {
                return (
                  <Field key={s.path} label={s.label} hint={OLT_LOCKED_HINT}>
                    {(id, describedBy) => (
                      // uppercase dipertahankan untuk SN: nomor seri ditulis kapital di perangkat (7.5)
                      <Input id={id} aria-describedby={describedBy} value={v as string} readOnly disabled className={s.kind === "sn" ? "font-mono uppercase" : undefined} />
                    )}
                  </Field>
                );
              }
              if (s.kind === "photos") {
                return group(
                  s,
                  <PhotoField
                    woId={wo.id}
                    kind={s.photoKind!}
                    label={s.label}
                    value={v as string[]}
                    onAdd={(pid) => addPhoto(s.path, pid)}
                    onRemove={(pid) => set(s.path, (v as string[]).filter((x) => x !== pid))}
                  />,
                );
              }
              if (s.kind === "powerArray") {
                return group(
                  s,
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
                    {(v as string[]).map((x, idx) => (
                      <label key={idx} className="text-center text-xs text-ink-muted">
                        Port {idx + 1}
                        <Input
                          inputMode="decimal"
                          value={x}
                          onChange={(e) => set(s.path, (v as string[]).map((y, j) => (j === idx ? e.target.value : y)))}
                          className="mt-0.5 px-1.5 text-center"
                          aria-label={`Redaman output port ${idx + 1}`}
                        />
                      </label>
                    ))}
                  </div>,
                );
              }
              if (s.kind === "materials") return group(s, <MaterialsField value={v as MaterialDraft[]} onChange={(m) => set(s.path, m)} options={options} />);
              return (
                <Field key={s.path} label={s.label} hint={s.hint} className={s.kind === "textarea" ? "sm:col-span-2" : undefined}>
                  {(id, describedBy) => {
                    switch (s.kind) {
                      case "textarea":
                        return <Textarea id={id} aria-describedby={describedBy} rows={3} maxLength={2000} value={v as string} onChange={(e) => set(s.path, e.target.value)} />;
                      case "select":
                        return QUERY_OPTION_KINDS.has(s.options!) ? (
                          <QuerySelect
                            id={id}
                            aria-describedby={describedBy}
                            query={mapQuery(options, (o) => selectOptions(s.options!, o))}
                            placeholder={SELECT_PLACEHOLDER[s.options!]}
                            optionValue={(o) => o.value}
                            optionLabel={(o) => o.label}
                            value={v as string}
                            onChange={(e) => set(s.path, e.target.value)}
                          />
                        ) : (
                          <Select id={id} aria-describedby={describedBy} value={v as string} onChange={(e) => set(s.path, e.target.value)}>
                            <option value="">{SELECT_PLACEHOLDER[s.options!]}</option>
                            {selectOptions(s.options!, undefined).map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </Select>
                        );
                      case "sn":
                        // uppercase dipertahankan untuk SN: nomor seri ditulis kapital di perangkat (7.5)
                        return <Input id={id} aria-describedby={describedBy} value={v as string} maxLength={12} onChange={(e) => set(s.path, e.target.value)} placeholder="ZTEG00000001" className="font-mono uppercase" />;
                      case "dbm":
                        return <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={v as string} onChange={(e) => set(s.path, e.target.value)} placeholder="-20.5" />;
                      case "number":
                      case "int":
                        return <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={v as string} onChange={(e) => set(s.path, e.target.value)} />;
                      default:
                        return <Input id={id} aria-describedby={describedBy} value={v as string} onChange={(e) => set(s.path, e.target.value)} />;
                    }
                  }}
                </Field>
              );
            })}
          </div>
        </section>
      ))}

      <div className="flex flex-wrap justify-end gap-2 border-t border-outline pt-4">
        <Button variant="outline" disabled={busy} loading={save.isPending} onClick={() => save.mutate(undefined)}>
          {/* Save: simpan draf tanpa mengirim; Send: kirim untuk validasi */}
          <Save className="size-4" aria-hidden /> Simpan sementara
        </Button>
        <Button disabled={busy} loading={submit.isPending} onClick={() => submit.mutate(undefined)}>
          <Send className="size-4" aria-hidden /> Kirim hasil
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tampilan baca-saja hasil kerja
// ---------------------------------------------------------------------------

/** Hasil kerja tersimpan dalam bentuk "label: nilai", dikelompokkan per bagian. */
export function SubmissionView({ wo }: { wo: WoDetail }) {
  const options = useQuery({ ...woOptionsQuery, retry: false });
  const sections: { title: string | null; rows: { label: string; value: string; mono?: boolean }[] }[] = [];
  for (const s of SPECS[wo.type]) {
    const v = getPath(wo.submission, s.path);
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    let value: string;
    switch (s.kind) {
      case "photos":
        value = `${(v as unknown[]).length} foto (lihat galeri di bawah)`;
        break;
      case "location":
        value = isRecord(v) ? `${Number(v.lat).toFixed(6)}, ${Number(v.lng).toFixed(6)}` : "–";
        break;
      case "powerArray":
        value = (v as unknown[]).map((x, i) => `P${i + 1}: ${x ?? "–"}`).join(" · ");
        break;
      case "materials":
        value = (v as { itemId: string; qty: number }[])
          .map((m) => `${options.data?.items.find((it) => it.id === m.itemId)?.name ?? "Barang"} × ${m.qty}`)
          .join(", ");
        break;
      case "bool":
        value = v ? "Ya" : "Tidak";
        break;
      case "select": {
        const label = selectOptions(s.options!, options.data).find((o) => o.value === v)?.label;
        value = label ?? String(v);
        break;
      }
      default:
        value = String(v);
    }
    const title = s.section ?? null;
    let sec = sections.find((x) => x.title === title);
    if (!sec) sections.push((sec = { title, rows: [] }));
    sec.rows.push({ label: s.label, value, mono: s.kind === "sn" || s.kind === "ponCode" || s.kind === "location" });
  }
  if (sections.length === 0) return <p className="text-sm text-ink-muted">Belum ada hasil kerja yang diisi.</p>;
  return (
    <div className="space-y-5">
      {sections.map((sec, i) => (
        <section key={i}>
          {sec.title && <h3 className="mb-1 text-sm font-semibold text-ink">{sec.title}</h3>}
          <FactList facts={sec.rows.map((r) => ({ label: r.label, value: r.value, mono: r.mono }))} />
        </section>
      ))}
    </div>
  );
}
