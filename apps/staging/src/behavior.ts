/**
 * Perilaku pelanggan sintetis di staging QA: dari username PPPoE (atau SN ONU) dan waktu, tentukan apakah ONU
 * menyala, apakah sesi PPPoE tersambung, berapa redamannya, dan berapa traffic-nya. Murni dan deterministik:
 * simulator router, simulator OLT, dan agen SNMP memakai fungsi yang sama sehingga ketiganya selalu sepakat.
 *
 * Sebaran (dari hash kunci, 0..99):
 *   0-79   stabil: selalu online, redaman baik (-19 s.d. -23 dBm)
 *   80-86  redaman lemah (di antara ambang peringatan dan kritis, bawaan -25 / -28 dBm), tetap online
 *   87-89  redaman kritis (di bawah -28 dBm), online
 *   90-94  putus-sambung: bergantian online/offline tiap 12 menit
 *   95-97  modem mati 6 jam sehari (jam mulai berbeda per pelanggan)
 *   98-99  LOS: kabel putus, selalu offline
 * Plus satu "ODP gangguan": semua ONU di ODP dengan kode yang berakhiran OUTAGE_ODP_SUFFIX padam 15 menit
 * pertama setiap 3 jam (00.00, 03.00, ... WIB), supaya korelasi alarm per ODP bisa diuji.
 */

export type OnuPhase = "working" | "los" | "dying_gasp" | "offline";

export interface SubscriberState {
  kind: BehaviorKind;
  phase: OnuPhase;
  /** Sesi PPPoE tersambung (hanya bila ONU working). */
  pppoeOnline: boolean;
  /** Rx ONU (dBm); null bila ONU tidak working. */
  onuRxDbm: number | null;
  onuTxDbm: number | null;
  oltRxDbm: number | null;
  /** Traffic sesi (bit/detik); 0 bila offline. */
  rxBps: number;
  txBps: number;
}

export type BehaviorKind = "stable" | "weak" | "critical" | "flapping" | "daily_off" | "los";

/** Akhiran kode ODP yang mengalami gangguan terjadwal. */
export const OUTAGE_ODP_SUFFIX = ".8";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** WIB = UTC+7: jadwal gangguan ODP dan modem mati mengikuti jam lokal. */
const WIB_OFFSET = 7 * HOUR;

/** FNV-1a 32-bit: hash stabil antar proses (tanpa dependensi). */
export function hashKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function behaviorKind(key: string): BehaviorKind {
  const b = hashKey(key) % 100;
  if (b < 80) return "stable";
  if (b < 87) return "weak";
  if (b < 90) return "critical";
  if (b < 95) return "flapping";
  if (b < 98) return "daily_off";
  return "los";
}

/** Angka 0..1 kedua dari hash (untuk variasi nilai tanpa mengubah jenis perilaku). */
function fraction(key: string, salt: string): number {
  return (hashKey(`${salt}:${key}`) % 10_000) / 10_000;
}

export function odpOutageActive(odpCode: string | null | undefined, now: Date): boolean {
  if (!odpCode || !odpCode.endsWith(OUTAGE_ODP_SUFFIX)) return false;
  const local = now.getTime() + WIB_OFFSET;
  const inCycle = local % (3 * HOUR);
  return inCycle < 15 * MINUTE;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Keadaan satu pelanggan pada waktu `now`. `odpCode` dipakai untuk gangguan ODP terjadwal; `adminDisabled`
 * = secret PPPoE dinonaktifkan (ONU tetap menyala, sesi tidak tersambung).
 */
export function subscriberState(key: string, now: Date, opts: { odpCode?: string | null; adminDisabled?: boolean } = {}): SubscriberState {
  const kind = behaviorKind(key);
  const f = fraction(key, "rx");
  let rx: number;
  switch (kind) {
    case "weak":
      rx = -25.5 - f * 2; // -25.5 .. -27.5
      break;
    case "critical":
      rx = -28.5 - f * 2; // -28.5 .. -30.5
      break;
    default:
      rx = -19 - f * 4; // -19 .. -23
  }

  let phase: OnuPhase = "working";
  const t = now.getTime();
  if (kind === "los") phase = "los";
  else if (kind === "flapping") {
    const slot = Math.floor(t / (12 * MINUTE) + (hashKey(key) % 7));
    if (slot % 2 === 1) phase = "offline";
  } else if (kind === "daily_off") {
    const localHour = Math.floor(((t + WIB_OFFSET) % (24 * HOUR)) / HOUR);
    const start = hashKey(`off:${key}`) % 24;
    const into = (localHour - start + 24) % 24;
    if (into < 6) phase = "dying_gasp";
  }
  if (odpOutageActive(opts.odpCode, now)) phase = "los";

  const working = phase === "working";
  const pppoeOnline = working && !opts.adminDisabled;
  // Pola harian: ramai malam (sekitar 20.00 WIB), sepi dini hari
  const localHours = ((t + WIB_OFFSET) % (24 * HOUR)) / HOUR;
  const daily = 0.55 + 0.45 * Math.cos(((localHours - 20) / 24) * 2 * Math.PI);
  const base = 2_000_000 + fraction(key, "bw") * 18_000_000;
  const jitter = 0.85 + fraction(`${key}:${Math.floor(t / (5 * MINUTE))}`, "jt") * 0.3;
  const rxBps = pppoeOnline ? Math.round(base * daily * jitter) : 0;
  const txBps = pppoeOnline ? Math.round(rxBps * (0.08 + fraction(key, "up") * 0.12)) : 0;

  return {
    kind,
    phase,
    pppoeOnline,
    onuRxDbm: working ? round1(rx) : null,
    onuTxDbm: working ? round1(2 + fraction(key, "tx")) : null,
    oltRxDbm: working ? round1(rx - 1.5) : null,
    rxBps,
    txBps,
  };
}

/** Phase untuk CLI ZTE ("show gpon onu state"). */
export function cliPhase(phase: OnuPhase): string {
  switch (phase) {
    case "working":
      return "working";
    case "los":
      return "LOS";
    case "dying_gasp":
      return "DyingGasp";
    default:
      return "OffLine";
  }
}

/** Nilai mentah SNMP phase state profil ZTE (4 working, 2 los, 5 dying_gasp, 7 offline). */
export function snmpPhase(phase: OnuPhase): number {
  return { working: 4, los: 2, dying_gasp: 5, offline: 7 }[phase];
}

/** dBm -> mentah SNMP dengan rumus profil (mentah = (dBm - offset) / scale). null -> nilai tidak valid profil. */
export function toRaw(dbm: number | null, scale: number, offset: number, invalid: number): number {
  if (dbm === null) return invalid;
  return Math.round((dbm - offset) / scale);
}
