/**
 * Klasifikasi redaman optik ONU (murni, tanpa I/O): ambang peringatan/kritis/terlalu kuat dan
 * penurunan dari baseline instalasi. Dipakai tabel "ONU bermasalah" dan pita ambang di grafik NOC.
 */

/** Pengaturan "optical_thresholds". */
export interface OpticalThresholds {
  /** RX ONU di bawah ini = peringatan (dBm). */
  rxWarnDbm: number;
  /** RX ONU di bawah ini = kritis (dBm). */
  rxCritDbm: number;
  /** RX ONU di atas ini = terlalu kuat / overload (dBm). */
  rxHighDbm: number;
  /** Penurunan dari baseline instalasi yang dianggap bermasalah bila LEBIH dari nilai ini (dB). */
  baselineDropDb: number;
}

export const DEFAULT_OPTICAL_THRESHOLDS: Readonly<OpticalThresholds> = {
  rxWarnDbm: -25,
  rxCritDbm: -27,
  rxHighDbm: -8,
  baselineDropDb: 2,
};

export type OpticalLevel = "ok" | "warning" | "critical" | "high";
export type OpticalReason = "rx_critical" | "rx_warning" | "rx_high" | "baseline_drop";

export const OPTICAL_REASON_LABELS: Record<OpticalReason, string> = {
  rx_critical: "Redaman kritis",
  rx_warning: "Redaman melewati batas peringatan",
  rx_high: "Daya terima terlalu kuat",
  baseline_drop: "Turun dari baseline instalasi",
};

/** Urutan tingkat keparahan (besar = lebih parah) untuk pengurutan tabel. */
export const OPTICAL_LEVEL_RANK: Record<OpticalLevel, number> = { ok: 0, warning: 1, high: 2, critical: 3 };

/** Tingkat RX ONU terhadap ambang mutlak. Nilai di batas ambang masih dianggap wajar. */
export function classifyRx(rxDbm: number, t: OpticalThresholds): OpticalLevel {
  if (!Number.isFinite(rxDbm)) return "ok";
  if (rxDbm < t.rxCritDbm) return "critical";
  if (rxDbm < t.rxWarnDbm) return "warning";
  if (rxDbm > t.rxHighDbm) return "high";
  return "ok";
}

export interface OnuOpticalAssessment {
  level: OpticalLevel;
  reasons: OpticalReason[];
  /** baseline - rx (dB, positif = melemah); null bila tidak ada baseline. */
  dropDb: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Nilai ONU bermasalah bila RX terakhir di luar ambang mutlak ATAU turun LEBIH dari baselineDropDb
 * dari baseline instalasi. Penurunan di bawah/sama dengan batas bukan masalah (toleransi pengukuran);
 * turun saja (tanpa melewati ambang mutlak) berstatus "warning".
 */
export function assessOnuOptical(rxDbm: number | null, baselineDbm: number | null, t: OpticalThresholds): OnuOpticalAssessment {
  if (rxDbm === null || !Number.isFinite(rxDbm)) return { level: "ok", reasons: [], dropDb: null };
  const reasons: OpticalReason[] = [];
  let level = classifyRx(rxDbm, t);
  if (level === "critical") reasons.push("rx_critical");
  else if (level === "warning") reasons.push("rx_warning");
  else if (level === "high") reasons.push("rx_high");

  let dropDb: number | null = null;
  if (baselineDbm !== null && Number.isFinite(baselineDbm)) {
    dropDb = round2(baselineDbm - rxDbm);
    if (dropDb > t.baselineDropDb) {
      reasons.push("baseline_drop");
      if (level === "ok") level = "warning";
    }
  }
  return { level, reasons, dropDb };
}
