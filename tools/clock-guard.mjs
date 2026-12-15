/**
 * Pengaman jam untuk tes terintegrasi. Banyak berkas tes menghitung "hari ini" (todayLocal, zona WIB) sekali di awal
 * berkas lalu membandingkannya dengan hasil server beberapa menit kemudian; bila jalannya tes melewati tengah malam
 * WIB, tanggal acuan dan tanggal server berbeda dan tes gagal acak. Fungsi ini dipanggil di global setup: bila
 * sekarang kurang dari `windowMinutes` menit sebelum pergantian hari WIB, ia menunggu sampai lewat tengah malam
 * (maksimal windowMinutes menit, sekali, dengan pesan di log). Matikan dengan OMVI_TEST_CLOCK_GUARD=off.
 */
const WIB_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** Milidetik sampai tengah malam WIB berikutnya. */
export function msUntilWibMidnight(now = Date.now()) {
  const sinceMidnight = (((now + WIB_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
  return DAY_MS - sinceMidnight;
}

/**
 * @param {{ windowMinutes?: number, now?: () => number, sleep?: (ms: number) => Promise<void>, log?: (msg: string) => void }} [opts]
 * @returns {Promise<number>} lama menunggu (ms)
 */
export async function waitOutWibMidnight(opts = {}) {
  if (process.env.OMVI_TEST_CLOCK_GUARD === "off") return 0;
  const windowMs = (opts.windowMinutes ?? 10) * 60_000;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? ((msg) => console.warn(msg));
  const remaining = msUntilWibMidnight(now());
  if (remaining > windowMs) return 0;
  const wait = remaining + 2_000;
  log(`[tes] Pergantian hari WIB kurang dari ${Math.ceil(remaining / 60_000)} menit lagi; menunggu ${Math.ceil(wait / 1000)} detik supaya tes tidak melintasi tengah malam (matikan: OMVI_TEST_CLOCK_GUARD=off).`);
  await sleep(wait);
  return wait;
}
