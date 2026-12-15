import { z } from "zod";

/**
 * Voucher hotspot MikroTik (aturan murni, tanpa I/O): kode voucher, status, aturan penjualan,
 * evaluasi pemakaian dari router, dan format cetak/CSV.
 *
 * Prinsip yang sama dengan antrean aksi jaringan: API hanya membuat data + baris
 * hotspot_action_runs lalu memasukkan job {runId} ke antrean "hotspot-actions"; apps/worker yang
 * menulis ke router (dry-run sampai pemilik mematikannya; live butuh pengaturan global
 * mikrotik.dryRun mati DAN router itu diaktifkan live). Hanya user hotspot bertanda komentar
 * "omvi-v:<kode batch>" yang pernah disentuh ERP.
 */

/** Nama antrean BullMQ (prefix kunci = WORKER_QUEUE_PREFIX). */
export const HOTSPOT_ACTIONS_QUEUE = "hotspot-actions";

/** Awalan komentar user hotspot milik ERP: `omvi-v:<kode batch>`. */
export const VOUCHER_COMMENT_PREFIX = "omvi-v:";

/** Komentar penanda untuk satu batch. */
export function voucherComment(batchCode: string): string {
  return `${VOUCHER_COMMENT_PREFIX}${batchCode}`;
}

/** true bila komentar user hotspot menandai voucher milik ERP. */
export function isVoucherComment(comment: string | null | undefined): boolean {
  return typeof comment === "string" && comment.startsWith(VOUCHER_COMMENT_PREFIX) && comment.length > VOUCHER_COMMENT_PREFIX.length;
}

// ---------------------------------------------------------------------------
// Kode voucher
// ---------------------------------------------------------------------------

/**
 * Karakter kode voucher: huruf besar + angka TANPA karakter yang mudah tertukar saat dicetak/diketik
 * (0/O, 1/I/L). 31 karakter.
 */
export const VOUCHER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const VOUCHER_CODE_LENGTH_RANGE = [4, 12] as const;
export const VOUCHER_PREFIX_MAX = 6;
export const MAX_VOUCHERS_PER_BATCH = 500;
export const DEFAULT_VOUCHER_CODE_LENGTH = 8;

export const VOUCHER_PREFIX_RE = /^[A-Z0-9]{0,6}$/;

/** Normalisasi kode yang diketik/dipindai kasir: spasi/strip dibuang, huruf besar. */
export function normalizeVoucherCode(input: string): string {
  return input.replace(/[\s-]+/g, "").toUpperCase();
}

export interface GenerateCodesInput {
  count: number;
  /** Panjang bagian acak (di luar prefix). */
  length: number;
  prefix?: string;
  /** Bilangan bulat acak 0..max-1 yang AMAN SECARA KRIPTOGRAFI (mis. crypto.randomInt). */
  randomInt: (max: number) => number;
  /** Kode yang tidak boleh dipakai (sudah ada). */
  taken?: ReadonlySet<string>;
}

/** Jumlah kombinasi bagian acak. */
export function voucherCodeSpace(length: number): number {
  return VOUCHER_CODE_ALPHABET.length ** length;
}

/**
 * Buat `count` kode unik (di antara dirinya dan `taken`). Melempar error bila ruang kode terlalu sempit
 * (lebih dari separuhnya akan terpakai) supaya tidak berputar tanpa akhir.
 */
export function generateVoucherCodes(input: GenerateCodesInput): string[] {
  const { count, length, randomInt } = input;
  const prefix = input.prefix ?? "";
  if (!Number.isInteger(count) || count < 1) throw new RangeError("Jumlah voucher harus bilangan bulat >= 1");
  if (!Number.isInteger(length) || length < VOUCHER_CODE_LENGTH_RANGE[0] || length > VOUCHER_CODE_LENGTH_RANGE[1]) {
    throw new RangeError(`Panjang kode harus ${VOUCHER_CODE_LENGTH_RANGE[0]}–${VOUCHER_CODE_LENGTH_RANGE[1]} karakter`);
  }
  if (!VOUCHER_PREFIX_RE.test(prefix)) throw new RangeError("Awalan kode hanya huruf besar/angka, maksimal 6 karakter");
  if (count > voucherCodeSpace(length) / 2) throw new RangeError("Panjang kode terlalu pendek untuk jumlah voucher sebanyak itu");

  const taken = input.taken;
  const out = new Set<string>();
  let guard = count * 50 + 1000;
  while (out.size < count) {
    if (--guard < 0) throw new RangeError("Gagal membuat kode unik; perpanjang kode voucher");
    let body = "";
    for (let i = 0; i < length; i++) body += VOUCHER_CODE_ALPHABET[randomInt(VOUCHER_CODE_ALPHABET.length)];
    const code = prefix + body;
    if (out.has(code) || taken?.has(code)) continue;
    out.add(code);
  }
  return [...out];
}

/** Tampilan kode tersamar untuk daftar: "AB••••••". */
export function maskVoucherCode(code: string, visible = 2): string {
  if (code.length <= visible) return "•".repeat(code.length);
  return code.slice(0, visible) + "•".repeat(code.length - visible);
}

/**
 * Samarkan nama user hotspot (= kode voucher) pada perintah yang dicatat di riwayat:
 * "/ip/hotspot/user/add =name=AB12CD34 ..." -> "=name=AB******". Password sudah disamarkan driver.
 */
export function maskVoucherCommand(text: string): string {
  return text.replace(/(=name=)(\S+)/g, (_m, key: string, name: string) => `${key}${name.slice(0, 2)}${"*".repeat(Math.max(0, name.length - 2))}`);
}

/** Kode batch: "HV-2612-001" (yymm + urutan dalam bulan). */
export function voucherBatchCode(yymm: string, seq: number): string {
  return `HV-${yymm}-${String(seq).padStart(3, "0")}`;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export const VOUCHER_STATUSES = ["generated", "synced", "sold", "active", "used", "expired", "disabled"] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

export const VOUCHER_STATUS_LABELS: Record<VoucherStatus, string> = {
  generated: "Dibuat (belum di router)",
  synced: "Siap jual (ada di router)",
  sold: "Terjual",
  active: "Sedang dipakai",
  used: "Habis dipakai",
  expired: "Kedaluwarsa",
  disabled: "Dinonaktifkan",
};

/** Status yang masih bisa dinonaktifkan/ditarik. */
export const VOUCHER_LIVE_STATUSES: readonly VoucherStatus[] = ["generated", "synced", "sold", "active"];
/** Status yang dibaca pemakaiannya dari router. */
export const VOUCHER_USAGE_STATUSES: readonly VoucherStatus[] = ["synced", "sold", "active"];

export const BATCH_STATUSES = ["active", "cancelled"] as const;
export type BatchStatus = (typeof BATCH_STATUSES)[number];
export const BATCH_STATUS_LABELS: Record<BatchStatus, string> = { active: "Aktif", cancelled: "Dibatalkan" };

export const HOTSPOT_ACTIONS = ["sync", "retire", "usage"] as const;
export type HotspotAction = (typeof HOTSPOT_ACTIONS)[number];
export const HOTSPOT_ACTION_LABELS: Record<HotspotAction, string> = {
  sync: "Kirim voucher ke router",
  retire: "Tarik voucher dari router",
  usage: "Baca pemakaian dari router",
};

export const HOTSPOT_RUN_STATUSES = ["queued", "running", "ok", "partial", "failed", "skipped", "dry_run"] as const;
export type HotspotRunStatus = (typeof HOTSPOT_RUN_STATUSES)[number];
export const HOTSPOT_RUN_STATUS_LABELS: Record<HotspotRunStatus, string> = {
  queued: "Menunggu",
  running: "Berjalan",
  ok: "Berhasil",
  partial: "Sebagian berhasil",
  failed: "Gagal",
  skipped: "Dilewati",
  dry_run: "Simulasi (dry-run)",
};

/** Job di antrean (JSON). */
export interface HotspotJobData {
  runId: string;
}

export const HOTSPOT_JOB_ATTEMPTS = 3;

/** Job berkala di antrean yang sama: pemicu pembacaan pemakaian semua router (tanpa runId). */
export const HOTSPOT_USAGE_TICK_JOB = "usage-tick";
/** Voucher yang dikirim ke router per satu putaran tulis (satu koneksi, banyak perintah). */
export const HOTSPOT_SYNC_CHUNK = 50;

// ---------------------------------------------------------------------------
// Penjualan
// ---------------------------------------------------------------------------

export const MAX_VOUCHERS_PER_SALE = 200;
export const MAX_COMMISSION_PERCENT = 50;

export interface SaleCandidate {
  id: string;
  status: VoucherStatus;
  price: number;
  syncedAt: Date | string | null;
}

export interface SalePlan {
  ok: boolean;
  total: number;
  /** Alasan voucher yang tidak bisa dijual, per ID. */
  rejected: { id: string; reason: string }[];
}

/**
 * Voucher boleh dijual bila siap jual (sudah ada di router). Voucher yang baru "dibuat" (router masih
 * dry-run / belum tersinkron) hanya boleh dijual bila pengaturan hotspot.allowSaleUnsynced menyala.
 */
export function planVoucherSale(candidates: readonly SaleCandidate[], allowUnsynced: boolean): SalePlan {
  const rejected: SalePlan["rejected"] = [];
  let total = 0;
  for (const v of candidates) {
    if (v.status === "synced" || (v.status === "generated" && allowUnsynced)) {
      total += v.price;
      continue;
    }
    const reason =
      v.status === "generated"
        ? "belum ada di router (sinkronisasi belum selesai)"
        : v.status === "sold"
          ? "sudah terjual"
          : `tidak bisa dijual (${VOUCHER_STATUS_LABELS[v.status].toLowerCase()})`;
    rejected.push({ id: v.id, reason });
  }
  return { ok: rejected.length === 0 && candidates.length > 0, total, rejected };
}

/** Komisi reseller (pembulatan ke bawah). */
export function resellerCommission(total: number, percent: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(percent) || total <= 0 || percent <= 0) return 0;
  return Math.floor((total * Math.min(percent, MAX_COMMISSION_PERCENT)) / 100);
}

// ---------------------------------------------------------------------------
// Durasi & kuota
// ---------------------------------------------------------------------------

/** Format durasi RouterOS yang diterima untuk limit-uptime: "30m", "3h", "1d", "1w2d". */
export const ROUTEROS_DURATION_RE = /^(\d{1,5}[wdhms])+$/;

const UNIT_SECONDS: Record<string, number> = { w: 604_800, d: 86_400, h: 3_600, m: 60, s: 1 };

/** Durasi RouterOS ("1d2h30m") -> detik; null bila bukan format yang dikenal. */
export function routerDurationSeconds(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !ROUTEROS_DURATION_RE.test(value)) return null;
  let total = 0;
  for (const m of value.matchAll(/(\d+)([wdhms])/g)) total += Number(m[1]) * UNIT_SECONDS[m[2]!]!;
  return total;
}

/** "3h" -> "3 jam", "1d2h" -> "1 hari 2 jam"; null -> "Tanpa batas". */
export function formatUptimeLimit(value: string | null | undefined): string {
  if (!value) return "Tanpa batas";
  const names: Record<string, string> = { w: "minggu", d: "hari", h: "jam", m: "menit", s: "detik" };
  const parts = [...value.matchAll(/(\d+)([wdhms])/g)].map((m) => `${Number(m[1])} ${names[m[2]!]}`);
  return parts.length ? parts.join(" ") : value;
}

/** Kuota byte -> "500 MB" / "1,5 GB"; null/0 -> "Tanpa batas". */
export function formatQuota(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "Tanpa batas";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${Number(gb.toFixed(2)).toLocaleString("id-ID")} GB`;
  const mb = bytes / 1024 ** 2;
  return `${Number(mb.toFixed(1)).toLocaleString("id-ID")} MB`;
}

/** "7 hari" / "Tanpa batas" untuk masa berlaku sejak pertama dipakai. */
export function formatValidity(days: number | null | undefined): string {
  return days ? `${days} hari sejak pertama dipakai` : "Tanpa batas waktu";
}

// ---------------------------------------------------------------------------
// Evaluasi pemakaian (dibaca dari router)
// ---------------------------------------------------------------------------

export interface VoucherUsageState {
  status: VoucherStatus;
  usedUptimeSec: number;
  usedBytes: number;
  firstUsedAt: Date | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

export interface VoucherUsageLimits {
  limitUptimeSec: number | null;
  limitBytes: number | null;
  validityDays: number | null;
}

export interface RouterUserUsage {
  uptimeSec: number | null;
  bytes: number | null;
  disabled: boolean;
}

export interface VoucherUsageResult extends VoucherUsageState {
  changed: boolean;
  /** Voucher kedaluwarsa tetapi user di router masih aktif: harus dinonaktifkan. */
  disableOnRouter: boolean;
}

/**
 * Status voucher dari pemakaian di router:
 *  - belum pernah dipakai (uptime & byte 0)  -> status tetap;
 *  - sudah dipakai, batas waktu/kuota tercapai -> "used";
 *  - sudah dipakai, masa berlaku (sejak pertama dipakai) lewat -> "expired" (user dinonaktifkan di router);
 *  - sudah dipakai, masih ada sisa -> "active".
 * Hanya status synced/sold/active yang dievaluasi; status lain dikembalikan apa adanya.
 */
export function evaluateVoucherUsage(
  state: VoucherUsageState,
  limits: VoucherUsageLimits,
  router: RouterUserUsage,
  now: Date,
): VoucherUsageResult {
  if (!VOUCHER_USAGE_STATUSES.includes(state.status)) return { ...state, changed: false, disableOnRouter: false };

  const uptime = Math.max(0, Math.floor(router.uptimeSec ?? 0));
  const bytes = Math.max(0, Math.floor(router.bytes ?? 0));
  const usedAny = uptime > 0 || bytes > 0;
  const grew = uptime > state.usedUptimeSec || bytes > state.usedBytes;

  const next: VoucherUsageState = {
    status: state.status,
    // Penghitung router bisa direset admin; simpan nilai tertinggi yang pernah terlihat
    usedUptimeSec: Math.max(state.usedUptimeSec, uptime),
    usedBytes: Math.max(state.usedBytes, bytes),
    firstUsedAt: state.firstUsedAt,
    expiresAt: state.expiresAt,
    lastUsedAt: grew ? now : state.lastUsedAt,
  };

  if (usedAny && !next.firstUsedAt) {
    next.firstUsedAt = now;
    next.expiresAt = limits.validityDays ? new Date(now.getTime() + limits.validityDays * 86_400_000) : null;
  }

  if (usedAny) {
    const uptimeReached = limits.limitUptimeSec !== null && limits.limitUptimeSec > 0 && next.usedUptimeSec >= limits.limitUptimeSec;
    const bytesReached = limits.limitBytes !== null && limits.limitBytes > 0 && next.usedBytes >= limits.limitBytes;
    if (uptimeReached || bytesReached) next.status = "used";
    else if (next.expiresAt && now.getTime() >= next.expiresAt.getTime()) next.status = "expired";
    else next.status = "active";
  }

  const changed =
    next.status !== state.status ||
    next.usedUptimeSec !== state.usedUptimeSec ||
    next.usedBytes !== state.usedBytes ||
    next.firstUsedAt?.getTime() !== state.firstUsedAt?.getTime() ||
    next.lastUsedAt?.getTime() !== state.lastUsedAt?.getTime();
  return { ...next, changed, disableOnRouter: next.status === "expired" && !router.disabled };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** Sel CSV aman: kutip bila perlu, dan netralkan awalan rumus spreadsheet (= + - @). */
export function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function voucherCsv(header: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------------------
// URL login hotspot (untuk QR)
// ---------------------------------------------------------------------------

/**
 * Tautan login otomatis di kartu: <loginUrl>?username=<kode>&password=<kode>. Kosong bila URL login
 * belum diisi atau bukan http(s). Server tidak pernah mengakses URL ini (hanya dicetak sebagai QR).
 */
export function voucherLoginUrl(loginUrl: string | null | undefined, code: string): string | null {
  if (!loginUrl) return null;
  try {
    const u = new URL(loginUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.searchParams.set("username", code);
    u.searchParams.set("password", code);
    return u.toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Hak akses
// ---------------------------------------------------------------------------

export interface HotspotPermissions {
  /** Melihat daftar voucher (kode tersamar), batch, dan laporan penjualan. */
  view: boolean;
  /** Profil, membuat batch, kirim/tarik voucher router, batalkan batch. */
  manage: boolean;
  /** Menjual voucher. */
  sell: boolean;
  /** Mencetak kartu & ekspor CSV (membuka kode voucher). */
  print: boolean;
}

/** admin/NOC mengelola; kasir menjual & mencetak; owner/super_admin selalu penuh. */
export function hotspotPermissions(roles: readonly string[]): HotspotPermissions {
  const super_ = roles.some((r) => r === "owner" || r === "super_admin");
  const manage = super_ || roles.some((r) => r === "admin" || r === "noc");
  const cashier = roles.includes("kasir");
  return { view: manage || cashier, manage, sell: manage || cashier, print: manage || cashier };
}

// ---------------------------------------------------------------------------
// Pengaturan "hotspot"
// ---------------------------------------------------------------------------

export const HOTSPOT_USAGE_INTERVAL_RANGE = [0, 1440] as const;

export const hotspotSettingsSchema = z.object({
  /** Router bawaan untuk profil baru (network_devices.id); null = pilih manual. */
  routerId: z.uuid("Router tidak valid").nullable().default(null),
  /** Nama server hotspot di router (kosong = "all"). */
  server: z
    .string()
    .trim()
    .max(60)
    .regex(/^[A-Za-z0-9 _.\-]*$/, "Nama server hotspot hanya huruf, angka, spasi, _ . -")
    .default(""),
  /** Alamat halaman login hotspot untuk QR di kartu, mis. http://hotspot.contoh.test/login (kosong = tanpa QR). */
  loginUrl: z
    .string()
    .trim()
    .max(200)
    .refine((u) => u === "" || /^https?:\/\/[^\s]+$/i.test(u), "URL harus diawali http:// atau https://")
    .default(""),
  /** Nama DNS hotspot yang dicetak di kartu, mis. wifi.contoh.test (kosong = tidak dicetak). */
  dnsName: z
    .string()
    .trim()
    .max(120)
    .regex(/^[A-Za-z0-9.\-]*$/, "Nama DNS hanya huruf, angka, titik, strip")
    .default(""),
  /** Teks tambahan di kartu (maks. 120 karakter). */
  cardNote: z.string().trim().max(120).default(""),
  /** Voucher yang belum terbukti ada di router boleh dijual (mis. saat dry-run). Bawaan mati. */
  allowSaleUnsynced: z.boolean().default(false),
  /** Komisi reseller (% dari penjualan) bila penjualan menyebut reseller. Bawaan 0. */
  resellerCommissionPercent: z.number().int().min(0).max(MAX_COMMISSION_PERCENT).default(0),
  /** Jarak pembacaan pemakaian dari router (menit); 0 = mati. */
  usageIntervalMinutes: z.number().int().min(HOTSPOT_USAGE_INTERVAL_RANGE[0]).max(HOTSPOT_USAGE_INTERVAL_RANGE[1]).default(10),
});
export type HotspotSettings = z.infer<typeof hotspotSettingsSchema>;

export const DEFAULT_HOTSPOT_SETTINGS: HotspotSettings = {
  routerId: null,
  server: "",
  loginUrl: "",
  dnsName: "",
  cardNote: "",
  allowSaleUnsynced: false,
  resellerCommissionPercent: 0,
  usageIntervalMinutes: 10,
};

// ---------------------------------------------------------------------------
// Tampilan kartu
// ---------------------------------------------------------------------------

/** "ABCD2345" -> "ABCD-2345" (kelompok 4 karakter) supaya mudah dibaca & diketik. */
export function groupVoucherCode(code: string, size = 4): string {
  const out: string[] = [];
  for (let i = 0; i < code.length; i += size) out.push(code.slice(i, i + size));
  return out.join("-");
}

/** Rupiah untuk kartu: 5000 -> "Rp 5.000". */
export function formatRupiahCard(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString("id-ID")}`;
}

/** Jumlah kartu per halaman A4 (kolom x baris). */
export const VOUCHER_CARD_GRID = { columns: 3, rows: 8 } as const;
