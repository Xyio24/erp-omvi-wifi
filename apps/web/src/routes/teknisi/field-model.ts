/** Logika murni isian form teknisi (diuji): status pita foto, pesan kamera, dan alasan tombol kirim nonaktif. */

export type UploadKind = "pending" | "failed" | "missing" | "sent";

/**
 * Status pita sebuah foto. Foto dari server (bukan lokal) tidak berpita: sudah terunggah sebelumnya.
 * Foto lokal: masih di antrean (menunggu atau bermasalah), sudah terkirim, atau berkasnya hilang dari HP.
 */
export function photoUploadKind(input: { local: boolean; queued: { status: string } | undefined; hasPreview: boolean }): UploadKind | null {
  if (!input.local) return null;
  if (input.queued) return input.queued.status === "pending" ? "pending" : "failed";
  return input.hasPreview ? "sent" : "missing";
}

/** Galat pemindai yang pesannya sudah berbahasa Indonesia untuk pengguna. */
export class ScannerError extends Error {}

/** Pesan kamera dalam bahasa Indonesia; nama galat DOMException dari getUserMedia berbahasa Inggris. */
export function cameraErrorText(e: unknown): string {
  if (e instanceof ScannerError) return e.message;
  const name = e instanceof Error || (typeof DOMException !== "undefined" && e instanceof DOMException) ? (e as Error).name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Izin kamera ditolak";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Kamera tidak ditemukan";
  if (name === "NotReadableError" || name === "AbortError") return "Kamera sedang dipakai aplikasi lain";
  if (name === "NotSupportedError") return "Kamera tidak didukung di perangkat ini";
  return "Kamera tidak bisa dibuka";
}

/** Alasan tombol "Kirim hasil kerja" nonaktif, urut dari yang harus dibereskan dulu; null bila boleh kirim. */
export function sendBlockReason(input: { blocked: boolean; needsStart: boolean; issueCount: number; missingCount: number }): string | null {
  if (input.blocked) return "Work order ini tidak bisa dikirim saat ini.";
  if (input.needsStart) return "Mulai kerjakan dulu.";
  if (input.issueCount > 0) return "Perbaiki isian yang salah.";
  if (input.missingCount > 0) return `${input.missingCount} isian wajib belum terisi.`;
  return null;
}
