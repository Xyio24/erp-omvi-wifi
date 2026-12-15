/**
 * GenieACS (TR-069 ACS) untuk ONT: aturan murni tanpa I/O.
 *
 * Prinsip sama dengan antrean aksi OLT/MikroTik: API hanya mencatat satu baris `acs_action_runs` lalu
 * memasukkan job {runId} ke antrean "acs-actions"; apps/worker yang berbicara dengan NBI GenieACS.
 * Integrasi bawaan MATI. Setelah dinyalakan ia hanya MEMBACA; tugas tulis (reboot, ganti WiFi) hanya
 * benar-benar dikirim bila pemilik menyalakan `liveWrites`, selain itu dicatat sebagai dry-run.
 */
import { z } from "zod";
import { normalizeGponSn, parseGponSn } from "./assets";

/** Nama antrean BullMQ (prefix kunci = WORKER_QUEUE_PREFIX). */
export const ACS_ACTIONS_QUEUE = "acs-actions";

/** Kunci pengaturan rahasia/internal (tidak ada di SETTING_SCHEMAS dan tidak dikirim lewat GET /settings). */
export const ACS_CREDENTIALS_KEY = "genieacs_credentials";
/** Status sinkron terakhir yang ditulis worker. */
export const ACS_SYNC_STATE_KEY = "genieacs_sync_state";
export const ACS_HIDDEN_SETTING_KEYS: readonly string[] = [ACS_CREDENTIALS_KEY, ACS_SYNC_STATE_KEY];

export const ACS_ACTIONS = ["test_connection", "sync", "refresh", "reboot", "wifi"] as const;
export type AcsAction = (typeof ACS_ACTIONS)[number];

export const ACS_ACTION_LABELS: Record<AcsAction, string> = {
  test_connection: "Tes koneksi GenieACS",
  sync: "Sinkron semua perangkat ACS",
  refresh: "Segarkan perangkat ACS",
  reboot: "Reboot ONT (ACS)",
  wifi: "Ganti WiFi ONT (ACS)",
};

/** Aksi tulis: hanya dikirim ke perangkat bila liveWrites menyala. */
export const ACS_WRITE_ACTIONS: readonly AcsAction[] = ["reboot", "wifi"];

/**
 * Aksi tulis yang menunggu/berjalan lebih lama dari ini dianggap macet: API tidak lagi menghalangi aksi baru, dan
 * worker menolak menjalankan run tulis yang sudah selebar ini (supaya tidak menimpa permintaan yang lebih baru).
 */
export const ACS_WRITE_STALE_MS = 30 * 60_000;

export function isAcsWriteAction(action: AcsAction): boolean {
  return ACS_WRITE_ACTIONS.includes(action);
}

export const ACS_RUN_STATUSES = ["queued", "running", "ok", "failed", "dry_run"] as const;
export type AcsRunStatus = (typeof ACS_RUN_STATUSES)[number];

export const ACS_RUN_STATUS_LABELS: Record<AcsRunStatus, string> = {
  queued: "Menunggu",
  running: "Berjalan",
  ok: "Berhasil",
  failed: "Gagal",
  dry_run: "Dry-run (tidak dikirim)",
};

export function isFinalAcsRunStatus(status: AcsRunStatus): boolean {
  return status === "ok" || status === "failed" || status === "dry_run";
}

export type AcsMode = "dry_run" | "live";

/** Isi job di antrean: aksi dari API ({runId}) atau denyut penjadwal sinkron berkala ({tick}). */
export type AcsJobData = { runId: string } | { tick: true };

/** Sekali coba untuk semua aksi: tugas tulis tidak boleh diulang otomatis, pembacaan diulang oleh jadwal berikutnya. */
export const ACS_JOB_ATTEMPTS = 1;

// ---------------------------------------------------------------------------
// Pengaturan "genieacs"
// ---------------------------------------------------------------------------

export const ACS_WIFI_CHANGE_VIA = ["olt", "acs"] as const;
export type AcsWifiChangeVia = (typeof ACS_WIFI_CHANGE_VIA)[number];

export const ACS_SETTING_LIMITS = {
  refreshMinutes: [5, 1440],
  staleInformHours: [1, 720],
} as const;

function ipv4Octets(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

function privateIpv4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number, number];
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 192 && b === 0 && c === 2) // contoh dokumentasi (dipakai tes)
  );
}

/**
 * Alamat NBI hanya boleh jaringan lokal: NBI GenieACS tidak punya otentikasi kuat dan TIDAK PERNAH boleh
 * publik; ini juga menutup SSRF ke alamat internet. Mengembalikan pesan masalah, atau null bila sah.
 * Boleh: IP privat/loopback, "localhost", nama tanpa titik (nama service Docker, mis. http://genieacs:7557),
 * dan nama berakhiran .local / .lan / .internal / .home.arpa.
 */
export function acsNbiUrlIssue(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Alamat NBI tidak valid (contoh: http://127.0.0.1:7557)";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Alamat NBI harus diawali http:// atau https://";
  if (url.username || url.password) return "Jangan taruh username/password di alamat NBI; isi di kolom kredensial";
  if (url.search || url.hash) return "Alamat NBI tidak boleh memuat query atau fragment";
  if (url.pathname !== "/" && url.pathname !== "") return "Alamat NBI tidak boleh memuat path (hanya alamat dan port)";
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.includes(":")) {
    // IPv6: hanya loopback & unique-local (fc00::/7)
    return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) ? null : "Alamat NBI harus di jaringan lokal (bukan IP publik)";
  }
  const octets = ipv4Octets(host);
  if (octets) return privateIpv4(octets) ? null : "Alamat NBI harus di jaringan lokal (bukan IP publik)";
  if (host === "localhost" || !host.includes(".") || /\.(local|lan|internal)$/.test(host) || host.endsWith(".home.arpa")) return null;
  return "Alamat NBI harus di jaringan lokal (IP privat atau nama internal), bukan domain publik";
}

const nbiUrl = z
  .string()
  .trim()
  .max(200)
  .default("")
  .transform((s) => s.replace(/\/+$/, ""))
  .superRefine((s, ctx) => {
    if (s === "") return;
    const issue = acsNbiUrlIssue(s);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });

const limitInt = (key: keyof typeof ACS_SETTING_LIMITS) => z.number().int().min(ACS_SETTING_LIMITS[key][0]).max(ACS_SETTING_LIMITS[key][1]);

/**
 * Pengaturan "genieacs". Bawaan: nonaktif, hanya-baca (liveWrites mati), WiFi lewat OLT. Kredensial NBI TIDAK
 * ada di sini (disimpan terenkripsi di baris pengaturan terpisah yang tidak dikirim ke browser).
 */
export const genieacsSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    nbiUrl,
    /** Sinkron berkala perangkat dari NBI ke tabel acs_devices. */
    refreshMinutes: limitInt("refreshMinutes").default(15),
    /** Inform terakhir lebih lama dari ini dianggap basi di halaman NOC. */
    staleInformHours: limitInt("staleInformHours").default(24),
    /** Tugas tulis (reboot, ganti WiFi) benar-benar dikirim ke ONT. Mati = dry-run. */
    liveWrites: z.boolean().default(false),
    /** Jalur ganti WiFi pelanggan: lewat OLT (bawaan) atau lewat tugas ACS. */
    wifiChangeVia: z.enum(ACS_WIFI_CHANGE_VIA).default("olt"),
  })
  .refine((s) => !s.enabled || s.nbiUrl !== "", { message: "Isi alamat NBI sebelum mengaktifkan GenieACS", path: ["nbiUrl"] });

export type GenieacsSettings = z.infer<typeof genieacsSettingsSchema>;

export const DEFAULT_GENIEACS_SETTINGS: GenieacsSettings = {
  enabled: false,
  nbiUrl: "",
  refreshMinutes: 15,
  staleInformHours: 24,
  liveWrites: false,
  wifiChangeVia: "olt",
};

/** Baca nilai pengaturan mentah dengan aman (rusak/kosong = bawaan). */
export function parseGenieacsSettings(raw: unknown): GenieacsSettings {
  const parsed = genieacsSettingsSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_GENIEACS_SETTINGS;
}

export type AcsModeDecision =
  | { allowed: false; mode: null; reason: string }
  | { allowed: true; mode: AcsMode; reason: string | null };

/**
 * Mode efektif sebuah aksi. Integrasi mati = tidak ada yang boleh dijalankan. Aksi baca selalu "live" (hanya
 * GET/pembacaan parameter). Aksi tulis live hanya bila liveWrites menyala; selain itu dry-run.
 */
export function resolveAcsMode(settings: Pick<GenieacsSettings, "enabled" | "nbiUrl" | "liveWrites">, action: AcsAction): AcsModeDecision {
  if (!settings.enabled) return { allowed: false, mode: null, reason: "GenieACS belum diaktifkan di Pengaturan" };
  if (!settings.nbiUrl) return { allowed: false, mode: null, reason: "Alamat NBI GenieACS belum diisi" };
  if (!isAcsWriteAction(action)) return { allowed: true, mode: "live", reason: null };
  if (!settings.liveWrites) return { allowed: true, mode: "dry_run", reason: "tugas tulis ACS masih dry-run (liveWrites mati)" };
  return { allowed: true, mode: "live", reason: null };
}

// ---------------------------------------------------------------------------
// Snapshot perangkat (hasil ringkasan; tidak pernah memuat password WiFi/PPPoE)
// ---------------------------------------------------------------------------

export type AcsDataModel = "tr098" | "tr181" | "unknown";
export type AcsBand = "2.4" | "5" | "unknown";

export interface AcsWifiEntry {
  /** Nomor entri pada perangkat (WLANConfiguration.{n} atau Device.WiFi.SSID.{n}). */
  index: number;
  band: AcsBand;
  ssid: string | null;
  enabled: boolean | null;
  channel: number | null;
  standard: string | null;
  clientCount: number | null;
}

export interface AcsWanEntry {
  name: string | null;
  kind: "pppoe" | "ip";
  /** Status mentah dari perangkat (Connected, Connecting, Disconnected, Up, Down, ...). */
  status: string | null;
  connected: boolean;
  username: string | null;
  externalIp: string | null;
  uptimeSec: number | null;
  lastError: string | null;
}

export interface AcsHost {
  mac: string | null;
  ip: string | null;
  name: string | null;
  medium: "wifi" | "ethernet" | "other";
  active: boolean | null;
}

export interface AcsOptical {
  rxDbm: number | null;
  txDbm: number | null;
  temperatureC: number | null;
}

export interface AcsSnapshot {
  dataModel: AcsDataModel;
  manufacturer: string | null;
  oui: string | null;
  productClass: string | null;
  serialNumber: string | null;
  softwareVersion: string | null;
  hardwareVersion: string | null;
  uptimeSec: number | null;
  wifi: AcsWifiEntry[];
  wan: AcsWanEntry[];
  /** Maksimal ACS_MAX_HOSTS entri; hostCount = jumlah sebenarnya di perangkat. */
  hosts: AcsHost[];
  hostCount: number;
  optical: AcsOptical | null;
}

export const ACS_MAX_HOSTS = 64;

/** Band SSID yang dilaporkan ONT (tanpa duplikat, urut 2.4 lalu 5). */
export function acsWifiBands(wifi: readonly Pick<AcsWifiEntry, "band">[]): ("2.4" | "5")[] {
  return (["2.4", "5"] as const).filter((b) => wifi.some((w) => w.band === b));
}

/** Klien WiFi yang sedang aktif (untuk ringkasan). */
export function activeWifiClients(snapshot: Pick<AcsSnapshot, "hosts">): number {
  return snapshot.hosts.filter((h) => h.medium === "wifi" && h.active !== false).length;
}

// ---------------------------------------------------------------------------
// Penautan perangkat ACS -> layanan
// ---------------------------------------------------------------------------

export type AcsLinkSource = "auto_serial" | "auto_pppoe" | "manual";

export const ACS_LINK_SOURCE_LABELS: Record<AcsLinkSource, string> = {
  auto_serial: "Otomatis (SN ONT)",
  auto_pppoe: "Otomatis (username PPPoE)",
  manual: "Manual",
};

/**
 * SN ONT dari ACS dapat berbentuk "ZTEGC0E7D839", heksadesimal 16 digit ("5A544547C0E7D839"), atau diberi
 * awalan/padding. Mengembalikan semua kandidat SN baku (4 huruf + 8 heksadesimal) yang mungkin.
 */
export function acsSerialCandidates(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const clean = normalizeGponSn(raw).replace(/[^A-Z0-9]/g, "");
  if (!clean) return [];
  const out = new Set<string>();
  const add = (s: string) => {
    const sn = parseGponSn(s);
    if (sn) out.add(sn);
  };
  add(clean);
  if (clean.length > 12) add(clean.slice(-12));
  if (clean.length > 16) add(clean.slice(-16));
  return [...out];
}

export interface AcsLinkCandidate {
  subscriptionId: string;
  /** SN ONU terpasang (onu_devices.gpon_sn), bila ada. */
  gponSn: string | null;
  pppoeUsername: string;
}

export interface AcsDeviceIdentity {
  serialNumber: string | null;
  /** Username PPPoE yang terbaca di WAN ONT. */
  pppoeUsernames: string[];
}

export type AcsLinkMatch =
  | { kind: "linked"; subscriptionId: string; by: "serial" | "pppoe" }
  | { kind: "none" }
  | { kind: "conflict"; reason: string };

/** Catatan pada perangkat yang tautannya dilepas manual: sinkron berikutnya tidak menautkannya ulang otomatis. */
export const ACS_MANUAL_UNLINK_NOTE = "Tautan dilepas manual; tautkan lagi secara manual bila perlu";

const normUser = (u: string) => u.trim().toLowerCase();

/**
 * Cocokkan perangkat ACS ke layanan: SN ONT dulu, lalu username PPPoE. Bila keduanya menunjuk layanan
 * berbeda, atau satu kunci cocok ke banyak layanan, TIDAK ditautkan otomatis (konflik, tautkan manual).
 */
export function matchAcsDevice(device: AcsDeviceIdentity, candidates: readonly AcsLinkCandidate[]): AcsLinkMatch {
  const serials = new Set(acsSerialCandidates(device.serialNumber));
  const users = new Set(device.pppoeUsernames.map(normUser).filter(Boolean));
  const bySerial = new Set<string>();
  const byUser = new Set<string>();
  for (const c of candidates) {
    if (c.gponSn && serials.size > 0) {
      const sn = parseGponSn(c.gponSn) ?? normalizeGponSn(c.gponSn);
      if (serials.has(sn)) bySerial.add(c.subscriptionId);
    }
    if (users.size > 0 && users.has(normUser(c.pppoeUsername))) byUser.add(c.subscriptionId);
  }
  if (bySerial.size > 1) return { kind: "conflict", reason: "SN ONT cocok dengan lebih dari satu layanan" };
  if (byUser.size > 1) return { kind: "conflict", reason: "Username PPPoE cocok dengan lebih dari satu layanan" };
  const [serialHit] = bySerial;
  const [userHit] = byUser;
  if (serialHit && userHit && serialHit !== userHit) {
    return { kind: "conflict", reason: "SN ONT dan username PPPoE menunjuk layanan yang berbeda" };
  }
  if (serialHit) return { kind: "linked", subscriptionId: serialHit, by: "serial" };
  if (userHit) return { kind: "linked", subscriptionId: userHit, by: "pppoe" };
  return { kind: "none" };
}

/** Inform terakhir terlalu lama (atau tidak pernah). */
export function isStaleInform(lastInformAt: Date | string | null | undefined, now: Date, staleHours: number): boolean {
  if (!lastInformAt) return true;
  const t = new Date(lastInformAt).getTime();
  if (Number.isNaN(t)) return true;
  return now.getTime() - t > staleHours * 3_600_000;
}

// ---------------------------------------------------------------------------
// Ganti WiFi lewat ACS
// ---------------------------------------------------------------------------

export const ACS_WIFI_BANDS = ["all", "2.4", "5"] as const;
export type AcsWifiBandChoice = (typeof ACS_WIFI_BANDS)[number];

/** ASCII tercetak tanpa karakter kontrol. */
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

export const acsWifiInputSchema = z
  .object({
    ssid: z
      .string()
      .trim()
      .min(1, "SSID tidak boleh kosong")
      .max(32, "SSID maksimal 32 karakter")
      .regex(PRINTABLE_ASCII, "SSID hanya boleh karakter ASCII yang tercetak")
      .nullish(),
    password: z
      .string()
      .min(8, "Password WiFi minimal 8 karakter")
      .max(63, "Password WiFi maksimal 63 karakter")
      .regex(PRINTABLE_ASCII, "Password WiFi hanya boleh karakter ASCII yang tercetak")
      .nullish(),
    band: z.enum(ACS_WIFI_BANDS).default("all"),
  })
  .refine((b) => Boolean(b.ssid) || Boolean(b.password), "Isi SSID atau password WiFi yang baru");

export type AcsWifiInput = z.infer<typeof acsWifiInputSchema>;
