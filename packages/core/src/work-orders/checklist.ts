/**
 * Checklist kelengkapan submission per jenis WO (murni). Dipakai UI teknisi sekarang, validasi
 * saat "Kirim hasil", dan validasi super admin di gelombang 3.
 */
import { RK_PORT_COUNT } from "../topology";
import { WO_SUBMISSION_SCHEMAS } from "./schemas";
import type { WoType } from "./status";

export interface WoChecklistItem {
  /** Path isian, mis. "stage1.ontSn" (dipakai sebagai path error validasi). */
  key: string;
  label: string;
  /** Kelompok tampilan, mis. "Tahap 1 · Registrasi ONT". */
  section: string | null;
  done: boolean;
}

type AnyRecord = Record<string, unknown>;
const isRecord = (v: unknown): v is AnyRecord => typeof v === "object" && v !== null && !Array.isArray(v);

function get(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const k of path.split(".")) {
    if (!isRecord(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

const filled = (v: unknown) => v !== undefined && v !== null && v !== "" && !(typeof v === "number" && Number.isNaN(v));
const nonEmptyList = (v: unknown) => Array.isArray(v) && v.length > 0;

interface CheckDef {
  key: string;
  label: string;
  section?: string;
  /** Default: isian terisi (array: minimal satu). */
  done?: (s: unknown) => boolean;
  /** Hanya wajib bila kondisi ini terpenuhi. */
  when?: (s: unknown) => boolean;
}

const field = (key: string, label: string, section?: string): CheckDef => ({ key, label, section });
const photos = (key: string, label: string, section?: string): CheckDef => ({
  key,
  label,
  section,
  done: (s) => nonEmptyList(get(s, key)),
});

const NODE_CHECKS: CheckDef[] = [
  field("installLocation", "Titik lokasi terpasang"),
  field("cableType", "Tipe kabel"),
  field("cableLengthM", "Panjang kabel (m)"),
  photos("photoInsideIds", "Foto tampak dalam"),
  photos("photoFarIds", "Foto tampak jauh"),
  field("inputPowerDbm", "Redaman input (dBm)"),
  {
    key: "outputPowerDbm",
    label: `Redaman output port 1–${RK_PORT_COUNT}`,
    done: (s) => {
      const v = get(s, "outputPowerDbm");
      return Array.isArray(v) && v.length === RK_PORT_COUNT && v.every(filled);
    },
  },
  field("personInChargeStaffId", "Penanggung jawab"),
];

const S1 = "Tahap 1 · Registrasi ONT";
const S2 = "Tahap 2 · Redaman ONU";
const SF = "Final · Instalasi";

const INSTALL_CHECKS: CheckDef[] = [
  field("stage1.oltPonCode", "Kode PON OLT", S1),
  field("stage1.ontSn", "SN ONT", S1),
  field("stage1.ontModelId", "Model ONT", S1),
  field("stage1.onuIndex", "Nomor ONU", S1),
  field("stage2.onuTxDbm", "Redaman TX ONU (dBm)", S2),
  field("stage2.onuRxDbm", "Redaman RX ONU (dBm)", S2),
  photos("final.photoHouseIds", "Foto rumah", SF),
  photos("final.photoModemIds", "Foto modem / ONT", SF),
  photos("final.photoSpeedtestIds", "Foto speedtest", SF),
  field("final.odpPortPowerDbm", "Redaman port ODP (dBm)", SF),
  field("final.dropCableLengthM", "Panjang kabel drop (m)", SF),
];

const paidAmount = (s: unknown) => {
  const amount = get(s, "final.firstPayment.amount");
  return typeof amount === "number" && amount > 0;
};

const CHECKS: Record<WoType, CheckDef[]> = {
  open_area: [field("summary", "Ringkasan survei")],
  build_rk: NODE_CHECKS,
  build_odp: NODE_CHECKS,
  psb: [
    ...INSTALL_CHECKS,
    field("final.firstPayment.amount", "Nominal pembayaran pertama", SF),
    { key: "final.firstPayment.method", label: "Metode pembayaran", section: SF, when: paidAmount },
    { key: "final.firstPayment.cashAccountId", label: "Akun kas penerima", section: SF, when: paidAmount },
  ],
  gangguan: [
    field("causeCategory", "Penyebab gangguan"),
    field("actionTaken", "Tindakan perbaikan"),
    photos("photoIds", "Foto perbaikan"),
    field("powerAfterDbm", "Redaman setelah perbaikan (dBm)"),
  ],
  dismantle: [
    { key: "ontReturned", label: "ONT dikembalikan / tidak", done: (s) => typeof get(s, "ontReturned") === "boolean" },
    { key: "ontSn", label: "SN ONT yang dikembalikan", when: (s) => get(s, "ontReturned") === true },
    photos("photoIds", "Foto pencabutan"),
  ],
  relocate: INSTALL_CHECKS,
  device_swap: [
    field("newOntSn", "SN ONT baru"),
    field("oldDeviceCondition", "Kondisi perangkat lama"),
    field("onuRxDbm", "Redaman RX ONU (dBm)"),
  ],
};

/** Checklist lengkap (yang wajib saja). Isian kondisional hanya muncul bila syaratnya terpenuhi. */
export function woChecklist(type: WoType, submission: unknown): WoChecklistItem[] {
  return CHECKS[type]
    .filter((c) => !c.when || c.when(submission))
    .map((c) => ({
      key: c.key,
      label: c.label,
      section: c.section ?? null,
      done: c.done ? c.done(submission) : filled(get(submission, c.key)),
    }));
}

/** Label isian wajib yang belum diisi. */
export function woMissingFields(type: WoType, submission: unknown): string[] {
  return woChecklist(type, submission)
    .filter((c) => !c.done)
    .map((c) => c.label);
}

export function isWoSubmissionComplete(type: WoType, submission: unknown): boolean {
  return woChecklist(type, submission).every((c) => c.done);
}

/** Skema submission final: nilai valid (skema per jenis) DAN semua isian checklist terisi. */
export function woFinalSubmissionSchema(type: WoType) {
  return WO_SUBMISSION_SCHEMAS[type].superRefine((value, ctx) => {
    for (const item of woChecklist(type, value)) {
      if (!item.done) ctx.addIssue({ code: "custom", path: item.key.split("."), message: `${item.label} wajib diisi` });
    }
  });
}
