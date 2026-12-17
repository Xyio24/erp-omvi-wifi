/**
 * Kesiapan Go-Live: satu kalimat putusan di atas halaman dan peta status pemeriksaan (StatusTag). Murni, diuji.
 */
import { READINESS_STATUS_LABELS, type ReadinessCheck, type ReadinessStatus } from "@omvi/core";
import type { StatusMeta } from "../lib/status";

export const READINESS_STATUS: Record<ReadinessStatus, StatusMeta> = {
  ok: { label: READINESS_STATUS_LABELS.ok, family: "success" },
  warning: { label: READINESS_STATUS_LABELS.warning, family: "warning" },
  pending: { label: READINESS_STATUS_LABELS.pending, family: "neutral" },
};

export const GO_LIVE_VERDICT_LABEL = {
  ready: "Siap go-live",
  readyWithNotes: "Siap dengan catatan",
  notReady: "Belum siap go-live",
} as const;

export interface GoLiveVerdict {
  meta: StatusMeta;
  sentence: string;
}

interface Summary {
  required: number;
  warning: number;
  blockers: number;
  ready: boolean;
}

export function goLiveVerdict(summary: Summary, checks: readonly Pick<ReadinessCheck, "label" | "status" | "required">[]): GoLiveVerdict {
  const required = checks.filter((c) => c.required);
  if (!summary.ready) {
    const first = required.find((c) => c.status === "pending");
    const next = first ? ` Mulai dari "${first.label}".` : "";
    return {
      meta: { label: GO_LIVE_VERDICT_LABEL.notReady, family: "warning" },
      sentence: `${summary.blockers} dari ${summary.required} pemeriksaan wajib belum siap.${next}`,
    };
  }
  if (summary.warning > 0) {
    const first = required.find((c) => c.status === "warning");
    const next = first ? ` Baca dulu "${first.label}".` : "";
    return {
      meta: { label: GO_LIVE_VERDICT_LABEL.readyWithNotes, family: "warning" },
      sentence: `Semua pemeriksaan wajib lolos, tetapi ${summary.warning} masih berupa peringatan.${next}`,
    };
  }
  return {
    meta: { label: GO_LIVE_VERDICT_LABEL.ready, family: "success" },
    sentence: `Semua ${summary.required} pemeriksaan wajib siap. Lanjutkan dengan checklist hari cutover.`,
  };
}
