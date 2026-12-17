/** Peta status halaman Penagihan (modul murni, diuji). Keluarga mengikuti lib/status: biru dan ungu bukan status. */
import { BILLING_JOB_STATUS_LABELS } from "@omvi/core";
import type { StatusMeta } from "../../lib/status";
import type { BillingJobRun } from "../../lib/types";

/** Status job harian. Berjalan = netral + jam. */
export const JOB_RUN_STATUS: Record<BillingJobRun["status"], StatusMeta> = {
  running: { label: BILLING_JOB_STATUS_LABELS.running, family: "neutral", glyph: "clock" },
  success: { label: BILLING_JOB_STATUS_LABELS.success, family: "success" },
  failed: { label: BILLING_JOB_STATUS_LABELS.failed, family: "danger" },
};

export const NO_PHONE: StatusMeta = { label: "Tanpa nomor WA", family: "danger" };
export const NOT_CREATED: StatusMeta = { label: "Belum dibuat", family: "neutral" };

/** Lewat jatuh tempo: seminggu atau lebih = bahaya, di bawahnya peringatan. */
export const overdueMeta = (days: number): StatusMeta => ({ label: `${days} hari`, family: days >= 7 ? "danger" : "warning" });
/** Lama isolir: 6 bulan atau lebih = bahaya. */
export const isolatedMeta = (months: number): StatusMeta => ({ label: `${months} bulan`, family: months >= 6 ? "danger" : "warning" });
