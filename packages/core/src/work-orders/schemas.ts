/**
 * Skema zod per jenis WO, dipakai bersama API & web:
 * - payload    = data saat WO dibuat (admin/NOC), divalidasi ketat.
 * - submission = data lapangan dari teknisi. Skemanya sengaja longgar (semua isian opsional) supaya
 *   teknisi bisa menyimpan bertahap (PSB: tahap 1 & 2 dulu, final belakangan); nilai yang diisi
 *   tetap divalidasi (rentang redaman, format SN, ...). Kelengkapan dicek checklist (checklist.ts)
 *   saat hasil dikirim: lihat woFinalSubmissionSchema.
 * Foto di submission = ID lampiran (ownerType "work_order") milik WO yang sama; API memeriksanya.
 */
import { z } from "zod";
import { isInIndonesia } from "../coordinates";
import { ODP_PORT_COUNT, RK_PORT_COUNT } from "../topology";
import type { WoType } from "./status";

// ---------------------------------------------------------------------------
// Isian dasar
// ---------------------------------------------------------------------------

/** Rentang redaman yang masuk akal di lapangan (dBm). */
export const WO_DBM_MIN = -40;
export const WO_DBM_MAX = 10;

export const dbmSchema = z
  .number({ error: "Redaman harus berupa angka (dBm)" })
  .min(WO_DBM_MIN, `Redaman minimal ${WO_DBM_MIN} dBm`)
  .max(WO_DBM_MAX, `Redaman maksimal +${WO_DBM_MAX} dBm`);

export const woLatLngSchema = z
  .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })
  .refine(isInIndonesia, "Koordinat berada di luar Indonesia (cek urutan lat/lng)");

/** Teks opsional dari form: "" -> null. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `maksimal ${max} karakter`)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const reqText = (max: number, message: string) => z.string().trim().min(1, message).max(max, `maksimal ${max} karakter`);

export const WO_MAX_PHOTOS_PER_FIELD = 10;
const photoIds = z.array(z.uuid("ID foto tidak valid")).max(WO_MAX_PHOTOS_PER_FIELD, `maksimal ${WO_MAX_PHOTOS_PER_FIELD} foto`);

/** SN GPON: 4 huruf kode vendor + 8 heksadesimal (sama dengan aturan @omvi/zte). */
export const gponSnSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{4}[0-9A-F]{8}$/, "SN ONT harus 4 huruf kode vendor + 8 heksadesimal (contoh ZTEG00000001)");

/** Kode PON OLT "1.1.1" (juga menerima "1/1/1"). */
export const ponCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{1,2}[./]\d{1,2}[./]\d{1,2}$/, "Kode PON contoh 1.1.1 (rak.slot.port)")
  .transform((s) => s.replace(/\//g, "."));

export const materialLineSchema = z.object({
  itemId: z.uuid("ID barang tidak valid"),
  qty: z.number({ error: "Jumlah harus angka" }).positive("Jumlah harus lebih dari 0").max(100_000, "Jumlah terlalu besar"),
});
export const WO_MAX_MATERIAL_LINES = 50;
const materialsSchema = z.array(materialLineSchema).max(WO_MAX_MATERIAL_LINES, `maksimal ${WO_MAX_MATERIAL_LINES} baris material`);

const isoDate = z.iso.date("Format tanggal YYYY-MM-DD");
const subscriptionRef = z.uuid("Layanan pelanggan wajib dipilih");

// ---------------------------------------------------------------------------
// Payload (saat WO dibuat)
// ---------------------------------------------------------------------------

export const GANGGUAN_SOURCES = ["manual", "ticket", "alarm"] as const;
export type GangguanSource = (typeof GANGGUAN_SOURCES)[number];
export const GANGGUAN_SOURCE_LABELS: Record<GangguanSource, string> = {
  manual: "Laporan manual",
  ticket: "Tiket pelanggan",
  alarm: "Alarm NOC",
};

const plannedNodeFields = {
  plannedLocation: woLatLngSchema.nullish(),
  placement: optText(200),
  cableType: optText(60),
  distanceM: z.number().min(0).max(50_000, "Jarak terlalu jauh").nullish(),
};

export const WO_PAYLOAD_SCHEMAS = {
  open_area: z.object({
    areaId: z.uuid("ID area tidak valid").nullish(),
    proposedName: reqText(80, "Nama calon area wajib diisi"),
    location: woLatLngSchema.nullish(),
    description: optText(2000),
  }),
  build_rk: z.object({
    areaId: z.uuid("Area wajib dipilih"),
    rkNo: z.number().int().min(1, "Nomor RK hanya 1 atau 2 (splitter 1:2)").max(2, "Nomor RK hanya 1 atau 2 (splitter 1:2)"),
    ...plannedNodeFields,
  }),
  build_odp: z.object({
    rkId: z.uuid("RK wajib dipilih"),
    rkPort: z.number().int().min(1, `Port RK 1–${RK_PORT_COUNT}`).max(RK_PORT_COUNT, `Port RK 1–${RK_PORT_COUNT}`),
    /** ODP induk untuk "ODP terusan" (opsional). */
    parentOdpId: z.uuid("ID ODP induk tidak valid").nullish(),
    ...plannedNodeFields,
  }),
  psb: z.object({
    subscriptionId: subscriptionRef,
    requestedDate: isoDate.nullish(),
    closingByStaffId: z.uuid("ID pegawai tidak valid").nullish(),
    closingByLabel: optText(60),
  }),
  gangguan: z.object({
    subscriptionId: subscriptionRef,
    complaint: reqText(2000, "Keluhan wajib diisi"),
    source: z.enum(GANGGUAN_SOURCES).default("manual"),
    /** Nomor tiket / ID alarm bila ada. */
    sourceRef: optText(80),
  }),
  dismantle: z.object({
    subscriptionId: subscriptionRef,
    reason: optText(500),
  }),
  relocate: z.object({
    subscriptionId: subscriptionRef,
    newLocation: woLatLngSchema,
    newAddress: optText(500),
    newOdpPortId: z.uuid("Port ODP baru wajib dipilih"),
  }),
  device_swap: z.object({
    subscriptionId: subscriptionRef,
    oldOnuSn: gponSnSchema.nullish(),
    reason: optText(500),
  }),
} as const satisfies Record<WoType, z.ZodType>;

export type WoPayloadInput<T extends WoType> = z.input<(typeof WO_PAYLOAD_SCHEMAS)[T]>;
export type WoPayload<T extends WoType> = z.output<(typeof WO_PAYLOAD_SCHEMAS)[T]>;

/**
 * Isian payload yang menentukan identitas WO dan tidak boleh diubah setelah dibuat
 * (ganti = batalkan WO lalu buat baru), supaya cek kapasitas & reservasi port tetap benar.
 */
export const WO_PAYLOAD_IDENTITY_KEYS: Record<WoType, readonly string[]> = {
  open_area: [],
  build_rk: ["areaId", "rkNo"],
  build_odp: ["rkId", "rkPort"],
  psb: ["subscriptionId"],
  gangguan: ["subscriptionId"],
  dismantle: ["subscriptionId"],
  relocate: ["subscriptionId"],
  device_swap: ["subscriptionId"],
};

/** Jenis WO yang wajib terhubung ke layanan pelanggan. */
export const WO_SUBSCRIPTION_TYPES: readonly WoType[] = ["psb", "gangguan", "dismantle", "relocate", "device_swap"];

// ---------------------------------------------------------------------------
// Submission (data teknisi)
// ---------------------------------------------------------------------------

const nodeBuildSubmission = z.object({
  installLocation: woLatLngSchema.nullish(),
  cableType: optText(60),
  cableLengthM: z.number().positive("Panjang kabel harus > 0").max(50_000, "Panjang kabel terlalu besar").nullish(),
  photoInsideIds: photoIds.optional(),
  photoFarIds: photoIds.optional(),
  inputPowerDbm: dbmSchema.nullish(),
  /** Redaman output port 1..8 (index 0 = port 1); null = belum diukur. */
  outputPowerDbm: z.array(dbmSchema.nullable()).max(RK_PORT_COUNT, `maksimal ${RK_PORT_COUNT} port`).optional(),
  personInChargeStaffId: z.uuid("ID penanggung jawab tidak valid").nullish(),
  notes: optText(1000),
  materials: materialsSchema.optional(),
});

const installStage1 = z.object({
  oltPonCode: ponCodeSchema.nullish(),
  ontSn: gponSnSchema.nullish(),
  ontModelId: z.uuid("ID model ONT tidak valid").nullish(),
  onuIndex: z.number().int().min(1, "Nomor ONU 1–128").max(128, "Nomor ONU 1–128").nullish(),
  /** true = PON, SN & nomor ONU diisi otomatis oleh provisioning OLT (apps/worker olt-actions); isian itu dikunci. */
  oltProvisioned: z.boolean().nullish(),
});

const installStage2 = z.object({
  onuTxDbm: dbmSchema.nullish(),
  onuRxDbm: dbmSchema.nullish(),
});

export const WO_PAYMENT_METHODS = ["cash", "transfer"] as const;
export type WoPaymentMethod = (typeof WO_PAYMENT_METHODS)[number];
export const WO_PAYMENT_METHOD_LABELS: Record<WoPaymentMethod, string> = { cash: "Tunai", transfer: "Transfer" };

const firstPayment = z.object({
  amount: z.number().int("Nominal tanpa desimal").min(0, "Nominal tidak boleh negatif").max(100_000_000, "Nominal terlalu besar").nullish(),
  method: z.enum(WO_PAYMENT_METHODS).nullish(),
  cashAccountId: z.uuid("ID akun kas tidak valid").nullish(),
});

const installFinal = z.object({
  /** Tanggal pemasangan (YYYY-MM-DD); kosong = tanggal validasi. Dipakai sebagai tanggal PSB & awal siklus tagihan. */
  installDate: isoDate.nullish(),
  photoHouseIds: photoIds.optional(),
  photoModemIds: photoIds.optional(),
  photoSpeedtestIds: photoIds.optional(),
  odpPortPowerDbm: dbmSchema.nullish(),
  dropCableLengthM: z.number().positive("Panjang kabel harus > 0").max(5_000, "Panjang kabel drop terlalu besar").nullish(),
  notes: optText(1000),
});

export const GANGGUAN_CAUSES = [
  "drop_cable",
  "connector",
  "ont",
  "adaptor",
  "odp",
  "high_loss",
  "config",
  "customer_device",
  "power_outage",
  "other",
] as const;
export type GangguanCause = (typeof GANGGUAN_CAUSES)[number];
export const GANGGUAN_CAUSE_LABELS: Record<GangguanCause, string> = {
  drop_cable: "Kabel drop putus/rusak",
  connector: "Konektor / sambungan",
  ont: "ONT rusak",
  adaptor: "Adaptor ONT",
  odp: "Masalah di ODP",
  high_loss: "Redaman tinggi",
  config: "Konfigurasi ONT/PPPoE",
  customer_device: "Perangkat pelanggan (router/HP)",
  power_outage: "Listrik padam",
  other: "Lainnya",
};

export const OLD_DEVICE_CONDITIONS = ["faulty", "good", "lost"] as const;
export type OldDeviceCondition = (typeof OLD_DEVICE_CONDITIONS)[number];
export const OLD_DEVICE_CONDITION_LABELS: Record<OldDeviceCondition, string> = {
  faulty: "Rusak",
  good: "Masih normal",
  lost: "Tidak kembali / hilang",
};

export const WO_SUBMISSION_SCHEMAS = {
  open_area: z.object({
    summary: optText(2000),
    photoIds: photoIds.optional(),
    notes: optText(1000),
    materials: materialsSchema.optional(),
  }),
  build_rk: nodeBuildSubmission,
  build_odp: nodeBuildSubmission.extend({
    /** ODP terusan: ODP induk & port induk yang dipakai. */
    parentOdpId: z.uuid("ID ODP induk tidak valid").nullish(),
    parentOdpPortNo: z.number().int().min(1).max(ODP_PORT_COUNT, `Port ODP 1–${ODP_PORT_COUNT}`).nullish(),
  }),
  psb: z.object({
    stage1: installStage1.optional(),
    stage2: installStage2.optional(),
    final: installFinal.extend({ firstPayment: firstPayment.nullish() }).optional(),
    materials: materialsSchema.optional(),
  }),
  gangguan: z.object({
    causeCategory: z.enum(GANGGUAN_CAUSES).nullish(),
    actionTaken: optText(2000),
    photoIds: photoIds.optional(),
    powerAfterDbm: dbmSchema.nullish(),
    notes: optText(1000),
    materials: materialsSchema.optional(),
  }),
  dismantle: z.object({
    ontReturned: z.boolean().nullish(),
    ontSn: gponSnSchema.nullish(),
    photoIds: photoIds.optional(),
    notes: optText(1000),
    materials: materialsSchema.optional(),
  }),
  relocate: z.object({
    stage1: installStage1.optional(),
    stage2: installStage2.optional(),
    final: installFinal.optional(),
    materials: materialsSchema.optional(),
  }),
  device_swap: z.object({
    newOntSn: gponSnSchema.nullish(),
    newOntModelId: z.uuid("ID model ONT tidak valid").nullish(),
    oldDeviceCondition: z.enum(OLD_DEVICE_CONDITIONS).nullish(),
    onuRxDbm: dbmSchema.nullish(),
    photoIds: photoIds.optional(),
    notes: optText(1000),
    materials: materialsSchema.optional(),
  }),
} as const satisfies Record<WoType, z.ZodType>;

export type WoSubmissionInput<T extends WoType> = z.input<(typeof WO_SUBMISSION_SCHEMAS)[T]>;
export type WoSubmission<T extends WoType> = z.output<(typeof WO_SUBMISSION_SCHEMAS)[T]>;

/** Jenis yang submission-nya bertahap (stage1, stage2, final). */
export const WO_STAGED_TYPES: readonly WoType[] = ["psb", "relocate"];
const SECTION_KEYS = ["stage1", "stage2", "final"] as const;

type AnyRecord = Record<string, unknown>;
const isRecord = (v: unknown): v is AnyRecord => typeof v === "object" && v !== null && !Array.isArray(v);

/** Isian tahap 1 yang dikunci setelah provisioning OLT berhasil (teknisi tidak bisa menimpanya). */
export const WO_OLT_PROVISIONED_KEYS = ["oltPonCode", "ontSn", "onuIndex", "oltProvisioned"] as const;

/** true bila tahap 1 PSB/pindah alamat sudah diisi oleh provisioning OLT. */
export function isOltProvisioned(submission: unknown): boolean {
  if (!isRecord(submission)) return false;
  const stage1 = submission.stage1;
  return isRecord(stage1) && stage1.oltProvisioned === true;
}

/**
 * Jalur isian tahap 1 (PON, SN ONT, nomor ONU) yang diisi provisioning OLT dan tidak bisa diubah siapa pun,
 * termasuk admin (server mengabaikan perubahannya). Kosong bila WO belum diprovisioning atau bukan jenis bertahap.
 */
export function oltLockedPaths(type: WoType, submission: unknown): readonly string[] {
  if (!WO_STAGED_TYPES.includes(type) || !isOltProvisioned(submission)) return [];
  return WO_OLT_PROVISIONED_KEYS.filter((k) => k !== "oltProvisioned").map((k) => `stage1.${k}`);
}

/**
 * Gabungkan simpanan sebagian ke submission yang sudah ada. Kunci yang tidak dikirim tetap;
 * untuk PSB/pindah alamat, isian di dalam stage1/stage2/final digabung per kunci juga.
 */
export function mergeWoSubmission(type: WoType, base: unknown, patch: unknown): AnyRecord {
  const out: AnyRecord = isRecord(base) ? { ...base } : {};
  if (!isRecord(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (WO_STAGED_TYPES.includes(type) && (SECTION_KEYS as readonly string[]).includes(k) && isRecord(v)) {
      const cur = out[k];
      // Hasil provisioning OLT tidak bisa ditimpa simpanan teknisi (mis. draf offline yang lebih lama);
      // penanda oltProvisioned hanya ditulis worker provisioning, tidak pernah dari simpanan.
      const locked: readonly string[] = k !== "stage1" ? [] : isOltProvisioned(base) ? WO_OLT_PROVISIONED_KEYS : ["oltProvisioned"];
      out[k] = { ...(isRecord(cur) ? cur : {}), ...Object.fromEntries(Object.entries(v).filter(([key, x]) => x !== undefined && !locked.includes(key))) };
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Rujukan di submission yang harus dicek API (lampiran milik WO ini, barang, pegawai, model ONT, ...). */
export interface WoSubmissionRefs {
  attachmentIds: string[];
  itemIds: string[];
  staffIds: string[];
  ontModelIds: string[];
  cashAccountIds: string[];
  odpIds: string[];
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const one = (v: unknown): string[] => (typeof v === "string" && v ? [v] : []);

export function woSubmissionRefs(type: WoType, submission: unknown): WoSubmissionRefs {
  const s = isRecord(submission) ? submission : {};
  const sec = (k: string): AnyRecord => (isRecord(s[k]) ? (s[k] as AnyRecord) : {});
  const refs: WoSubmissionRefs = { attachmentIds: [], itemIds: [], staffIds: [], ontModelIds: [], cashAccountIds: [], odpIds: [] };
  refs.itemIds = Array.isArray(s.materials) ? s.materials.flatMap((m) => (isRecord(m) ? one(m.itemId) : [])) : [];
  switch (type) {
    case "build_rk":
    case "build_odp":
      refs.attachmentIds = [...ids(s.photoInsideIds), ...ids(s.photoFarIds)];
      refs.staffIds = one(s.personInChargeStaffId);
      refs.odpIds = one(s.parentOdpId);
      break;
    case "psb":
    case "relocate": {
      const fin = sec("final");
      refs.attachmentIds = [...ids(fin.photoHouseIds), ...ids(fin.photoModemIds), ...ids(fin.photoSpeedtestIds)];
      refs.ontModelIds = one(sec("stage1").ontModelId);
      if (isRecord(fin.firstPayment)) refs.cashAccountIds = one(fin.firstPayment.cashAccountId);
      break;
    }
    case "device_swap":
      refs.attachmentIds = ids(s.photoIds);
      refs.ontModelIds = one(s.newOntModelId);
      break;
    default:
      refs.attachmentIds = ids(s.photoIds);
  }
  for (const k of Object.keys(refs) as (keyof WoSubmissionRefs)[]) refs[k] = [...new Set(refs[k])];
  return refs;
}

/**
 * Buang satu ID (mis. lampiran foto yang dihapus) dari semua daftar di dalam submission, di kedalaman mana pun.
 * Mengembalikan objek yang SAMA bila ID tidak ditemukan, supaya pemanggil tahu tidak ada yang berubah.
 */
export function stripIdFromSubmission<T>(value: T, id: string): T {
  if (Array.isArray(value)) {
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      if (item === id) {
        changed = true;
        continue;
      }
      const next = stripIdFromSubmission(item, id);
      if (next !== item) changed = true;
      out.push(next);
    }
    return (changed ? out : value) as T;
  }
  if (isRecord(value)) {
    let changed = false;
    const out: AnyRecord = {};
    for (const [k, v] of Object.entries(value)) {
      const next = stripIdFromSubmission(v, id);
      if (next !== v) changed = true;
      out[k] = next;
    }
    return (changed ? out : value) as T;
  }
  return value;
}
