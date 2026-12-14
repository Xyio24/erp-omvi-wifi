import { MAX_ONU_INDEX } from "./pon";

/**
 * Nomor ONU kosong terkecil di satu port PON (1..max), atau null bila penuh.
 * `used` biasanya dari usedOnuIndexes(parseOltRunningConfig(...)). Nilai di luar rentang diabaikan.
 */
export function nextFreeOnuIndex(used: Iterable<number>, max: number = MAX_ONU_INDEX): number | null {
  const taken = new Set<number>();
  for (const n of used) if (Number.isInteger(n)) taken.add(n);
  for (let i = 1; i <= max; i++) if (!taken.has(i)) return i;
  return null;
}
