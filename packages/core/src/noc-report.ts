/**
 * Laporan harian kestabilan koneksi untuk grup WhatsApp NOC. Modul murni: worker mengumpulkan angka dari
 * database (apps/worker/src/noc-report.ts) lalu fungsi di sini menyusun variabel template LAPORAN_HARIAN_NOC.
 *
 * Periode laporan = 24 jam sebelum laporan dibuat (terjadwal pukul 16.00 WIB, jadi 16.00 kemarin sampai 16.00
 * hari ini). Hanya layanan berstatus aktif yang dihitung: layanan terisolir sengaja diputus dan akan merusak
 * angka kestabilan. Pesan masuk ke grup, jadi pelanggan hanya disebut lewat ID, tidak dengan nama atau nomor.
 */
import { formatDuration } from "./tickets";

export const NOC_REPORT_QUEUE = "noc-report";
export const NOC_REPORT_TEMPLATE_KEY = "LAPORAN_HARIAN_NOC";
/** Cron harian (zona Asia/Jakarta): pukul 16.00. */
export const NOC_REPORT_CRON = "0 16 * * *";
export const NOC_REPORT_PERIOD_HOURS = 24;

export const NOC_REPORT_LIMITS = {
  /** Pergantian status online/offline dalam periode yang dianggap tidak stabil (6 = sekitar 3 kali putus). */
  flapTransitions: 6,
  /** Porsi sampel offline dalam periode yang dianggap offline hampir sepanjang periode. */
  longOfflineShare: 0.5,
  topCustomers: 5,
  topAlarms: 3,
  /** Data poller terakhir lebih tua dari ini = angka laporan diberi catatan. */
  staleDataMinutes: 15,
} as const;

export interface NocReportSettings {
  /** Kirim otomatis tiap hari pukul 16.00 WIB. Tombol "Kirim sekarang" tidak terpengaruh. */
  enabled: boolean;
}
export const DEFAULT_NOC_REPORT_SETTINGS: NocReportSettings = { enabled: true };

export interface NocReportJobData {
  trigger: "schedule" | "manual";
  requestedBy?: string | null;
  requestedAt?: string;
}

export type NocReportSeverity = "critical" | "major" | "minor" | "info";

export interface NocReportFacts {
  periodEnd: Date;
  /** Layanan aktif dengan data di periode ini. */
  monitored: number;
  /** Persentase sampel online periode ini (0 sampai 100); null bila tidak ada sampel. */
  uptimePct: number | null;
  /** Hal yang sama untuk 24 jam sebelumnya; null bila tidak ada. */
  prevUptimePct: number | null;
  /** Keadaan terakhir (sampel dalam 30 menit terakhir). */
  now: { online: number; offline: number; noData: number };
  unstable: { count: number; top: { code: string; transitions: number }[] };
  longOffline: { count: number; top: { code: string; offlineHours: number }[] };
  alarms: {
    opened: Record<NocReportSeverity, number>;
    cleared: number;
    openNow: number;
    top: { title: string; affected: number; durationMs: number; open: boolean }[];
  };
  optical: { measured: number; warn: number; crit: number };
  tickets: { opened: number; stillOpen: number };
  data: { lastSampleAt: Date | null; unreachableAlarms: number };
}

const wib = (d: Date, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", ...opts }).format(d);
const pct = (n: number) => `${n.toFixed(1).replace(".", ",")}%`;
const plural = (n: number, unit: string) => `${n} ${unit}`;

/** Perbandingan skor dengan kemarin, mis. "naik 0,3 poin dari kemarin". */
export function compareUptime(now: number | null, prev: number | null): string {
  if (now === null || prev === null) return "belum ada pembanding";
  const diff = Math.round((now - prev) * 10) / 10;
  if (diff === 0) return "sama dengan kemarin";
  return `${diff > 0 ? "naik" : "turun"} ${pct(Math.abs(diff)).replace("%", "")} poin dari kemarin`;
}

function alarmSummary(a: NocReportFacts["alarms"]): string {
  const sev: [NocReportSeverity, string][] = [
    ["critical", "kritis"],
    ["major", "mayor"],
    ["minor", "minor"],
    ["info", "info"],
  ];
  const opened = sev.filter(([k]) => a.opened[k] > 0).map(([k, label]) => `${a.opened[k]} ${label}`);
  const lines = [opened.length ? `Alarm baru: ${opened.join(", ")}` : "Tidak ada alarm baru", `Sudah pulih: ${a.cleared} | Masih terbuka: ${a.openNow}`];
  for (const t of a.top) lines.push(`• ${t.title}: ${plural(t.affected, "pelanggan")}, ${formatDuration(t.durationMs)}${t.open ? ", masih terbuka" : ""}`);
  return lines.join("\n");
}

function unstableSummary(f: NocReportFacts): string {
  const { unstable, longOffline } = f;
  if (unstable.count === 0 && longOffline.count === 0) return "Tidak ada.";
  const lines: string[] = [];
  if (unstable.count > 0) {
    lines.push(`Sering putus-nyambung: ${plural(unstable.count, "pelanggan")}`);
    if (unstable.top.length) lines.push(`ID: ${unstable.top.map((t) => `${t.code} (${t.transitions}x)`).join(", ")}`);
  }
  if (longOffline.count > 0) {
    lines.push(`Offline hampir sepanjang hari: ${plural(longOffline.count, "pelanggan")}`);
    if (longOffline.top.length) lines.push(`ID: ${longOffline.top.map((t) => `${t.code} (${Math.round(t.offlineHours)} j)`).join(", ")}`);
  }
  return lines.join("\n");
}

function opticalSummary(o: NocReportFacts["optical"]): string {
  if (o.measured === 0) return "belum ada data redaman";
  if (o.warn === 0 && o.crit === 0) return `semua ${o.measured} ONU terukur normal`;
  return `${o.crit} kritis, ${o.warn} peringatan dari ${o.measured} ONU terukur`;
}

/** Catatan keandalan angka; kosong bila data segar dan tidak ada alarm perangkat. */
export function dataNotes(f: NocReportFacts): string {
  const notes: string[] = [];
  const last = f.data.lastSampleAt;
  if (!last) notes.push("Belum ada data dari poller, angka di atas kosong.");
  else {
    const ageMin = Math.floor((f.periodEnd.getTime() - last.getTime()) / 60_000);
    if (ageMin >= NOC_REPORT_LIMITS.staleDataMinutes) notes.push(`Data poller terakhir masuk pukul ${wib(last, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} WIB (${formatDuration(ageMin * 60_000)} lalu), angka bisa kurang akurat.`);
  }
  if (f.data.unreachableAlarms > 0) notes.push(`${f.data.unreachableAlarms} alarm perangkat tidak terjangkau atau data basi terjadi di periode ini.`);
  return notes.length ? `⚠️ ${notes.join(" ")}` : "";
}

/** Variabel template LAPORAN_HARIAN_NOC. Semua nilai berupa teks siap tampil (tanpa kunci yang hilang). */
export function buildNocReportVariables(f: NocReportFacts): Record<string, string> {
  // renderTemplate menganggap teks kosong sebagai variabel hilang dan pesan dilewati: setiap nilai harus terisi
  return {
    lap_tanggal: wib(f.periodEnd, { day: "numeric", month: "short", year: "numeric" }),
    lap_jam: wib(f.periodEnd, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    lap_skor: f.uptimePct === null ? "belum ada data" : pct(f.uptimePct),
    lap_banding: compareUptime(f.uptimePct, f.prevUptimePct),
    lap_terpantau: String(f.monitored),
    lap_online: String(f.now.online),
    lap_offline: String(f.now.offline),
    lap_tanpa_data: String(f.now.noData),
    lap_gangguan: alarmSummary(f.alarms),
    lap_tidak_stabil: unstableSummary(f),
    lap_redaman: opticalSummary(f.optical),
    lap_tiket: `${f.tickets.opened} dibuka, ${f.tickets.stillOpen} masih terbuka`,
    lap_catatan: dataNotes(f) || "Data poller segar.",
  };
}

/** Kunci idempoten pesan: satu laporan terjadwal per tanggal bisnis; tiap tekan "Kirim sekarang" membuat pesan sendiri. */
export function nocReportDedupeKey(trigger: NocReportJobData["trigger"], businessDate: string, requestedAt?: string): string {
  return trigger === "schedule" ? `noc-report:${businessDate}` : `noc-report-manual:${requestedAt ?? businessDate}`;
}
