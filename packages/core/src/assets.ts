/**
 * Kode aset ONT gaya sheet STOCK BARANG: PREFIX-NNN (F609V3-008, HGV5-001).
 * Counter "Last Number" per model disimpan di tabel ont_models dan dinaikkan secara transaksional.
 */
export function formatAssetCode(prefix: string, sequence: number, pad = 3): string {
  if (!/^[A-Z0-9]+$/i.test(prefix)) throw new Error(`Prefix aset tidak valid: ${prefix}`);
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error(`Nomor urut aset tidak valid: ${sequence}`);
  return `${prefix.toUpperCase()}-${String(sequence).padStart(pad, "0")}`;
}

export function parseAssetCode(code: string): { prefix: string; sequence: number } | null {
  const m = /^([A-Z0-9]+)-(\d+)$/i.exec(code.trim());
  if (!m) return null;
  return { prefix: m[1]!.toUpperCase(), sequence: Number(m[2]) };
}

/** Prefix kode aset model ONT: huruf/angka saja, huruf besar, maks. 16 karakter ("f609 v3" -> "F609V3"). */
export function normalizeAssetPrefix(input: string): string {
  const prefix = input.trim().replace(/[\s-]+/g, "").toUpperCase();
  if (!prefix) throw new Error("Prefix kode aset wajib diisi");
  if (!/^[A-Z0-9]+$/.test(prefix)) throw new Error("Prefix kode aset hanya huruf dan angka (contoh: F609V3)");
  if (prefix.length > 16) throw new Error("Prefix kode aset maksimal 16 karakter");
  return prefix;
}

/** Bersihkan GPON SN dari input manual ("SN:ZTEGC0E7D839" -> "ZTEGC0E7D839"). */
export function normalizeGponSn(input: string): string {
  return input
    .trim()
    .replace(/^SN\s*[:=]\s*/i, "")
    .replace(/\s+/g, "")
    .toUpperCase();
}

/** GPON SN baku: 4 huruf vendor + 8 digit heksadesimal (ZTEGC0E7D839, HWTC1A2B3C4D). */
const GPON_SN = /^[A-Z]{4}[0-9A-F]{8}$/;

export function isValidGponSn(sn: string): boolean {
  return GPON_SN.test(sn);
}

/**
 * Normalisasi + validasi GPON SN. Menerima juga bentuk heksadesimal 16 digit yang tampil di
 * beberapa OLT/ONT ("5A544547C0E7D839" -> "ZTEGC0E7D839"). SN tidak sah -> null.
 */
export function parseGponSn(input: string): string | null {
  const sn = normalizeGponSn(input).replace(/[-:]/g, "");
  if (isValidGponSn(sn)) return sn;
  if (/^[0-9A-F]{16}$/.test(sn)) {
    const vendor = sn
      .slice(0, 8)
      .match(/../g)!
      .map((h) => String.fromCharCode(parseInt(h, 16)))
      .join("");
    const converted = `${vendor}${sn.slice(8)}`;
    if (isValidGponSn(converted)) return converted;
  }
  return null;
}

export const GPON_SN_HINT = "SN ONT harus 4 huruf + 8 heksadesimal (contoh: ZTEG00000001)";

// ---------------------------------------------------------------------------
// Status aset ONT
// ---------------------------------------------------------------------------

export const ONU_STATUSES = ["stock", "installed", "returned", "faulty", "lost"] as const;
export type OnuStatus = (typeof ONU_STATUSES)[number];

export const ONU_STATUS_LABELS: Record<OnuStatus, string> = {
  stock: "Stok",
  installed: "Terpasang",
  returned: "Ditarik",
  faulty: "Rusak",
  lost: "Hilang",
};

/**
 *   stock ──► installed ──► returned ──► stock (setelah QC)
 *     │          │             │
 *     ▼          ▼             ▼
 *   faulty ◄─────┴─────────────┘     faulty ──► stock (sudah diperbaiki) | lost
 *   lost (final)
 */
const ONU_TRANSITIONS: Record<OnuStatus, readonly OnuStatus[]> = {
  stock: ["installed", "faulty", "lost"],
  installed: ["returned", "faulty", "lost"],
  returned: ["stock", "faulty"],
  faulty: ["stock", "lost"],
  lost: [],
};

export function allowedOnuTransitions(from: OnuStatus): OnuStatus[] {
  return [...ONU_TRANSITIONS[from]];
}

export function canTransitionOnu(from: OnuStatus, to: OnuStatus): boolean {
  return ONU_TRANSITIONS[from].includes(to);
}

export interface OnuTransitionInput {
  from: OnuStatus;
  to: OnuStatus;
  /** Pegawai yang melakukan QC (wajib saat ONT tarikan kembali ke stok). */
  qcStaffId?: string | null;
  /** Layanan tujuan (wajib saat dipasang). */
  subscriptionId?: string | null;
}

/**
 * Validasi perubahan status aset ONT. Lempar Error berbahasa Indonesia bila tidak sah.
 * - Pasang hanya dari stok dan wajib menyebut layanan pelanggan.
 * - ONT tarikan baru boleh kembali ke stok setelah QC (pegawai QC wajib diisi).
 */
export function assertOnuTransition(input: OnuTransitionInput): void {
  const { from, to } = input;
  if (from === to) throw new Error(`ONT sudah berstatus ${ONU_STATUS_LABELS[to]}`);
  if (!canTransitionOnu(from, to)) {
    throw new Error(`Status ONT tidak bisa diubah dari ${ONU_STATUS_LABELS[from]} ke ${ONU_STATUS_LABELS[to]}`);
  }
  if (to === "installed" && !input.subscriptionId) throw new Error("Pilih layanan pelanggan tempat ONT dipasang");
  if (from === "returned" && to === "stock" && !input.qcStaffId) {
    throw new Error("ONT tarikan harus di-QC dulu sebelum kembali ke stok (isi pegawai QC)");
  }
}

// ---------------------------------------------------------------------------
// Registrasi massal (tempel daftar SN)
// ---------------------------------------------------------------------------

export const MAX_BULK_ONU = 200;

export interface BulkOnuRow {
  /** Nomor baris di teks yang ditempel (mulai 1). */
  line: number;
  gponSn: string;
  superadminUser: string | null;
  superadminPassword: string | null;
}

export interface BulkOnuParseResult {
  rows: BulkOnuRow[];
  errors: { line: number; message: string }[];
}

/**
 * Parse daftar SN yang ditempel (satu ONT per baris). Kolom opsional: username & password
 * superadmin, dipisah tab (salin dari spreadsheet), titik koma, garis tegak, atau koma
 * (pemisah pertama yang ditemukan menurut urutan itu yang dipakai; tanpa pemisah = spasi).
 * Baris kosong & baris judul ("SN", "Serial Number") dilewati; SN ganda di daftar ditolak.
 */
export function parseBulkOnuInput(text: string): BulkOnuParseResult {
  const rows: BulkOnuRow[] = [];
  const errors: BulkOnuParseResult["errors"] = [];
  const seen = new Map<string, number>();
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = i + 1;
    if (!raw.trim()) return;
    const sep = ["\t", ";", "|", ","].find((s) => raw.includes(s));
    const cols = (sep ? raw.split(sep) : raw.trim().split(/\s+/)).map((c) => c.trim());
    const first = cols[0] ?? "";
    if (/^(gpon\s*)?(sn|serial(\s*number)?)$/i.test(first)) return;
    const sn = parseGponSn(first);
    if (!sn) {
      errors.push({ line, message: `${GPON_SN_HINT}: "${first.slice(0, 32)}"` });
      return;
    }
    const dup = seen.get(sn);
    if (dup !== undefined) {
      errors.push({ line, message: `SN ${sn} ganda (sudah ada di baris ${dup})` });
      return;
    }
    seen.set(sn, line);
    rows.push({ line, gponSn: sn, superadminUser: cols[1] || null, superadminPassword: cols[2] || null });
  });
  if (rows.length > MAX_BULK_ONU) errors.push({ line: 0, message: `Maksimal ${MAX_BULK_ONU} ONT sekali daftar` });
  return { rows, errors };
}
