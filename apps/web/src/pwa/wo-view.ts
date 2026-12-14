/** Penjelasan status WO untuk teknisi (murni). */

export interface EventLike {
  fromStatus: string | null;
  toStatus: string;
  note: string | null;
}

const REVISION_PREFIX = "Dikembalikan untuk revisi:";

/** Catatan revisi dari admin bila WO sedang dikembalikan (kejadian terakhir = submitted -> in_progress). */
export function revisionNote(status: string, events: readonly EventLike[]): string | null {
  if (status !== "in_progress") return null;
  const last = events.at(-1);
  if (!last || last.fromStatus !== "submitted" || last.toStatus !== "in_progress" || !last.note) return null;
  return last.note.startsWith(REVISION_PREFIX) ? last.note.slice(REVISION_PREFIX.length).trim() : last.note;
}

/**
 * Penjelasan bila status di server tidak lagi memungkinkan teknisi mengirim/mengisi (WO dibatalkan, sudah dikirim, ...).
 * null = WO masih bisa dikerjakan.
 */
export function workBlockedReason(status: string): string | null {
  switch (status) {
    case "cancelled":
      return "Work order ini dibatalkan. Draf Anda tetap tersimpan di perangkat ini, tetapi tidak bisa dikirim.";
    case "submitted":
      return "Hasil sudah dikirim dan menunggu validasi admin. Bila perlu revisi, admin akan mengembalikannya.";
    case "validated":
    case "closed":
      return "Work order ini sudah divalidasi dan ditutup.";
    case "draft":
      return "Work order ini belum ditugaskan.";
    default:
      return null;
  }
}

const EXPLAIN: Record<string, string> = {
  start: "Mulai kerja belum diterima server",
  upload: "Foto belum terunggah",
  save: "Hasil sementara belum tersimpan di server",
  submit: "Hasil kerja belum terkirim",
};

/** Kalimat penjelasan untuk item antrean yang bentrok/ditolak. */
export function conflictExplanation(opType: string, status: "failed" | "conflict", error: string | null): string {
  const head = EXPLAIN[opType] ?? "Pengiriman tertunda";
  if (status === "conflict") {
    return `${head}: work order berubah di server (dibatalkan, dikembalikan, atau dialihkan). Draf tetap aman di perangkat ini.${error ? ` Pesan server: ${error}` : ""}`;
  }
  return `${head}: ditolak server.${error ? ` ${error}` : ""} Perbaiki isian lalu kirim ulang.`;
}

export interface SummaryRow {
  label: string;
  value: string;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

const PAYLOAD_ROWS: Record<string, [key: string, label: string][]> = {
  open_area: [
    ["proposedName", "Calon area"],
    ["description", "Keterangan"],
  ],
  build_rk: [
    ["rkNo", "Nomor RK"],
    ["placement", "Penempatan"],
    ["cableType", "Tipe kabel"],
    ["distanceM", "Jarak rencana (m)"],
  ],
  build_odp: [
    ["rkPort", "Port RK"],
    ["placement", "Penempatan"],
    ["cableType", "Tipe kabel"],
    ["distanceM", "Jarak rencana (m)"],
  ],
  psb: [["requestedDate", "Tanggal permintaan"]],
  gangguan: [
    ["complaint", "Keluhan"],
    ["sourceRef", "No. tiket / alarm"],
  ],
  dismantle: [["reason", "Alasan"]],
  relocate: [["newAddress", "Alamat baru"]],
  device_swap: [
    ["oldOnuSn", "SN ONT lama"],
    ["reason", "Alasan"],
  ],
};

/** Ringkasan data awal WO (dari admin) untuk ditampilkan ke teknisi; isian kosong dilewati. */
export function payloadSummary(type: string, payload: Record<string, unknown>): SummaryRow[] {
  return (PAYLOAD_ROWS[type] ?? []).flatMap(([key, label]) => {
    const value = text(payload[key]);
    return value ? [{ label, value }] : [];
  });
}
