/**
 * Sistem status semantik (2.3). Setiap tampilan status = glyph + label teks + warna; warna tidak pernah
 * berdiri sendiri (pasangan hijau/merah lemah bagi penglihatan protan). Biru dan ungu bukan status.
 * Modul murni tanpa @omvi/core supaya halaman publik yang kecil juga bisa memakainya.
 */

export type StatusFamily = "success" | "warning" | "danger" | "neutral" | "info";

/** Bentuk glyph SVG (digambar oleh StatusGlyph, aria-hidden). Lingkaran, segitiga, persegi, cincin; plus gembok dan jam. */
export type StatusGlyph = "dot" | "triangle" | "square" | "ring" | "lock" | "clock" | "info";

export interface StatusMeta {
  label: string;
  family: StatusFamily;
  /** Bawaan: glyph keluarga (FAMILY_GLYPH). */
  glyph?: StatusGlyph;
}

export const FAMILY_GLYPH: Record<StatusFamily, StatusGlyph> = {
  success: "dot",
  warning: "triangle",
  danger: "square",
  neutral: "ring",
  info: "info",
};

/**
 * Kelas token per keluarga. tag = teks gelap di atas tint (StatusTag), text = teks status di atas putih,
 * mark = warna glyph/titik, solid = isian padat (hanya pita "Normal" NOC, LIVE, penghitung peringatan, dan tag tingkat Kritis).
 */
export const FAMILY_CLASSES: Record<StatusFamily, { tag: string; text: string; mark: string; solid: string }> = {
  success: { tag: "bg-success-tint text-success", text: "text-success", mark: "text-success", solid: "bg-success-fill text-ink" },
  warning: { tag: "bg-warning-tint text-warning-strong", text: "text-warning-ink", mark: "text-warning", solid: "bg-warning text-ink" },
  danger: { tag: "bg-danger-tint text-danger-strong", text: "text-danger", mark: "text-danger", solid: "bg-danger-strong text-on-primary" },
  neutral: { tag: "bg-surface-sunken text-ink", text: "text-ink-soft", mark: "text-ink-muted", solid: "bg-mark-neutral text-on-primary" },
  info: { tag: "bg-primary-subtle text-primary-ink", text: "text-primary-ink", mark: "text-primary-ink", solid: "bg-primary-subtle text-primary-ink" },
};

export function glyphOf(meta: Pick<StatusMeta, "family" | "glyph">): StatusGlyph {
  return meta.glyph ?? FAMILY_GLYPH[meta.family];
}

/** Status yang tidak dikenal tetap tampil jujur: label mentahnya dengan keluarga netral. */
export function resolveStatus(map: Readonly<Record<string, StatusMeta>>, key: string | null | undefined): StatusMeta {
  if (key && Object.hasOwn(map, key)) return map[key]!;
  return { label: key && key.trim() ? key : "Tidak diketahui", family: "neutral" };
}

// ---------------------------------------------------------------------------
// Pemetaan domain (tabel "Concept mapping" di rencana 2.3)
// ---------------------------------------------------------------------------

/** Layanan pelanggan. Isolir = abu tua bergembok (bukan merah: bukan gangguan jaringan). */
export const SERVICE_STATUS: Record<string, StatusMeta> = {
  active: { label: "Aktif", family: "success" },
  pending_install: { label: "Menunggu pasang", family: "warning" },
  isolated: { label: "Isolir", family: "neutral", glyph: "lock" },
  suspended: { label: "Ditangguhkan", family: "neutral" },
  terminated: { label: "Berhenti", family: "neutral" },
  none: { label: "Tanpa layanan", family: "neutral" },
};

/** Label tambahan di samping status layanan fasum (Q2): tag netral "Fasum". */
export const FASUM_TAG: StatusMeta = { label: "Fasum", family: "neutral" };

/** Fase ONU dari poller. */
export const ONU_PHASE: Record<string, StatusMeta> = {
  working: { label: "Normal", family: "success" },
  dying_gasp: { label: "Dying gasp", family: "warning" },
  los: { label: "LOS", family: "danger" },
  auth_failed: { label: "Gagal autentikasi", family: "danger" },
  offline: { label: "Offline", family: "neutral" },
  unknown: { label: "Tidak diketahui", family: "neutral" },
  not_polled: { label: "Belum di-poll", family: "neutral" },
  sync_mib: { label: "Sinkron MIB", family: "neutral", glyph: "clock" },
  logging: { label: "Mendaftar", family: "neutral", glyph: "clock" },
};

/** Level redaman optik (hasil resolusi ambang di @omvi/core/noc). */
export const OPTICAL_LEVEL: Record<string, StatusMeta> = {
  normal: { label: "Normal", family: "success" },
  warning: { label: "Peringatan", family: "warning" },
  too_strong: { label: "Terlalu kuat", family: "warning" },
  critical: { label: "Kritis", family: "danger" },
  no_data: { label: "Tidak ada data", family: "neutral" },
};

/** Keparahan alarm. Kritis tampil sebagai tag padat (StatusTag solid), mayor sebagai tint. */
export const ALARM_SEVERITY: Record<string, StatusMeta> = {
  info: { label: "Info", family: "warning" },
  minor: { label: "Minor", family: "warning" },
  major: { label: "Mayor", family: "danger" },
  critical: { label: "Kritis", family: "danger" },
};

export const ALARM_STATE: Record<string, StatusMeta> = {
  active: { label: "Aktif", family: "danger" },
  acked: { label: "Sudah di-ack", family: "neutral" },
  cleared: { label: "Pulih", family: "success" },
};

/** Kapasitas ODP dari jumlah port kosong. */
export function odpCapacityStatus(free: number | null | undefined): StatusMeta {
  if (free === null || free === undefined) return { label: "Tidak ada data", family: "neutral" };
  if (free <= 0) return { label: "Penuh", family: "danger" };
  if (free <= 2) return { label: `${free} port kosong`, family: "warning" };
  return { label: `${free} port kosong`, family: "success" };
}

export const WO_STATUS: Record<string, StatusMeta> = {
  draft: { label: "Draf", family: "neutral" },
  assigned: { label: "Ditugaskan", family: "neutral" },
  in_progress: { label: "Dikerjakan", family: "warning" },
  submitted: { label: "Diserahkan", family: "warning" },
  rejected: { label: "Ditolak", family: "danger" },
  validated: { label: "Tervalidasi", family: "success" },
  closed: { label: "Selesai", family: "success" },
  cancelled: { label: "Dibatalkan", family: "neutral" },
};

export const TICKET_STATUS: Record<string, StatusMeta> = {
  open: { label: "Baru", family: "neutral" },
  in_progress: { label: "Dikerjakan", family: "warning" },
  waiting_customer: { label: "Menunggu pelanggan", family: "warning" },
  resolved: { label: "Selesai", family: "success" },
  closed: { label: "Ditutup", family: "neutral" },
  cancelled: { label: "Dibatalkan", family: "neutral" },
  sla_warning: { label: "SLA hampir habis", family: "warning" },
  sla_breached: { label: "Terlambat SLA", family: "danger" },
};

export const LEAD_STATUS: Record<string, StatusMeta> = {
  new: { label: "Baru", family: "neutral" },
  scheduled: { label: "Dijadwalkan", family: "warning" },
  converted: { label: "Terkonversi", family: "success" },
  rejected: { label: "Ditolak", family: "danger" },
  cancelled: { label: "Batal", family: "neutral" },
};

/** Tagihan dan pembayaran (termasuk tagihan payment gateway). */
export const PAYMENT_STATUS: Record<string, StatusMeta> = {
  paid: { label: "Lunas", family: "success" },
  pending: { label: "Menunggu", family: "warning" },
  review: { label: "Perlu dicek", family: "warning" },
  due_soon: { label: "Jatuh tempo", family: "warning" },
  overdue: { label: "Lewat jatuh tempo", family: "danger" },
  failed: { label: "Gagal", family: "danger" },
  void: { label: "Dibatalkan", family: "danger" },
  expired: { label: "Kedaluwarsa", family: "neutral" },
};

export const OUTBOX_STATUS: Record<string, StatusMeta> = {
  queued: { label: "Antre", family: "neutral", glyph: "clock" },
  sending: { label: "Mengirim", family: "neutral", glyph: "clock" },
  held: { label: "Ditahan", family: "warning" },
  manual_pending: { label: "Menunggu kirim manual", family: "warning" },
  sent: { label: "Terkirim", family: "success" },
  manual_done: { label: "Terkirim manual", family: "success" },
  failed: { label: "Gagal", family: "danger" },
  cancelled: { label: "Dibatalkan", family: "neutral" },
};

export const POLLER_STATUS: Record<string, StatusMeta> = {
  ok: { label: "Normal", family: "success" },
  unconfigured: { label: "Belum dikonfigurasi", family: "warning" },
  failed: { label: "Gagal", family: "danger" },
  never: { label: "Belum pernah di-poll", family: "neutral" },
};

/** Tulis ke router (batas laju gelombang 6) dan aksi perangkat yang diantrekan. */
export const DEVICE_RUN_STATUS: Record<string, StatusMeta> = {
  queued: { label: "Diantrekan", family: "neutral", glyph: "clock" },
  running: { label: "Berjalan", family: "neutral", glyph: "clock" },
  deferred: { label: "Ditunda", family: "neutral", glyph: "clock" },
  ok: { label: "Berhasil", family: "success" },
  partial: { label: "Sebagian", family: "warning" },
  skipped: { label: "Dilewati", family: "neutral" },
  failed: { label: "Gagal", family: "danger" },
  dry_run: { label: "Simulasi", family: "neutral" },
};

export function stockStatus(qty: number, minimum: number | null | undefined): StatusMeta {
  if (qty <= 0) return { label: "Habis", family: "danger" };
  if (minimum !== null && minimum !== undefined && qty <= minimum) return { label: "Menipis", family: "warning" };
  return { label: "Aman", family: "success" };
}

// ---------------------------------------------------------------------------
// Bahasa mode perangkat (terpisah dari status kesehatan)
// ---------------------------------------------------------------------------

export type DeviceMode = "live" | "dry_run" | "unknown";

export interface ModeMeta {
  label: string;
  /** Kalimat penjelas untuk strip mode dan dialog konfirmasi. */
  sentence: (device?: string) => string;
}

export const DEVICE_MODE: Record<DeviceMode, ModeMeta> = {
  dry_run: { label: "Simulasi", sentence: () => "Simulasi: perintah dicatat, perangkat tidak diubah" },
  live: { label: "LIVE", sentence: (device) => (device ? `LIVE: ${device} diubah sungguhan` : "LIVE: perangkat diubah sungguhan") },
  unknown: { label: "Mode tidak diketahui", sentence: () => "Mode tidak diketahui" },
};

// ---------------------------------------------------------------------------
// Hasil aksi router (riwayat isolir dan audit network.*). Ditambahkan w7b-customers (dipindah dari profil pelanggan).
// ---------------------------------------------------------------------------

/**
 * Hasil isolir / buka isolir di router. Simulasi netral (bukan kuning: tidak ada yang salah), "Router tidak diubah"
 * netral, gagal bahaya.
 */
export const ISOLATION_RESULT: Record<string, StatusMeta> = {
  ok: { label: "Berhasil", family: "success" },
  failed: { label: "Gagal", family: "danger" },
  skipped: { label: "Router tidak diubah", family: "neutral" },
  dry_run: { label: "Simulasi", family: "neutral" },
};

/** Hasil aksi jaringan lain di audit (putus sesi, sinkron, nonaktifkan, adopsi secret): bahasa yang sama dengan isolir. */
export const NETWORK_RESULT: Record<string, StatusMeta> = ISOLATION_RESULT;

// ---------------------------------------------------------------------------
// Prioritas WO/tiket dan tanda Buku Kas (dipindah dari components/board/priority-tag.tsx dan
// routes/finance/model.ts saat integrasi 7b-1). Label prioritas tetap dari @omvi/core di pemanggil.
// ---------------------------------------------------------------------------

export type Priority = "low" | "normal" | "high" | "urgent";

/** Prioritas adalah urgensi nyata: mendesak = bahaya, tinggi = peringatan, rendah/normal = netral. */
export const PRIORITY_FAMILY: Record<Priority, StatusFamily> = {
  low: "neutral",
  normal: "neutral",
  high: "warning",
  urgent: "danger",
};

/** Tanda baris Buku Kas. "Perlu dicek" peringatan; koreksi adalah label netral, bukan gangguan. */
export const LEDGER_FLAG = {
  review: { label: "Perlu dicek", family: "warning" },
  correction: { label: "Koreksi", family: "neutral" },
  corrected: { label: "Sudah dikoreksi", family: "neutral" },
  inactive: { label: "Nonaktif", family: "neutral" },
} as const satisfies Record<string, StatusMeta>;
