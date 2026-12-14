/** Bantu GPS teknisi (murni): label akurasi & pemilihan pembacaan terbaik. */

export interface GpsReading {
  lat: number;
  lng: number;
  /** Radius akurasi (meter). */
  accuracy: number;
}

export type AccuracyLevel = "good" | "fair" | "poor";

export const GPS_GOOD_M = 15;
export const GPS_FAIR_M = 50;

export function accuracyLevel(accuracyM: number): AccuracyLevel {
  if (accuracyM <= GPS_GOOD_M) return "good";
  if (accuracyM <= GPS_FAIR_M) return "fair";
  return "poor";
}

export const ACCURACY_LABELS: Record<AccuracyLevel, string> = { good: "Akurat", fair: "Cukup", poor: "Kurang akurat" };

export function accuracyText(accuracyM: number): string {
  return `±${Math.round(accuracyM)} m · ${ACCURACY_LABELS[accuracyLevel(accuracyM)]}`;
}

/** Pembacaan terbaik (akurasi terkecil) dari beberapa pembacaan. */
export function bestReading(readings: readonly GpsReading[]): GpsReading | null {
  let best: GpsReading | null = null;
  for (const r of readings) if (!best || r.accuracy < best.accuracy) best = r;
  return best;
}

/** Cukup akurat untuk berhenti menunggu pembacaan berikutnya. */
export const isGoodEnough = (r: GpsReading) => r.accuracy <= GPS_GOOD_M;
