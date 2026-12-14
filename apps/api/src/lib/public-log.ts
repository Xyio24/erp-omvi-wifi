/**
 * Catatan kegagalan endpoint publik. SENGAJA tanpa data pribadi: tidak ada IP, ID pelanggan, nomor HP,
 * maupun isi permintaan; hanya jenis kejadian dan alasan (untuk melihat pola serangan di log container).
 */
export type PublicFailureReason = "tidak_cocok" | "dibatasi_per_id";

export function logPublicFailure(event: "cek_tagihan", reason: PublicFailureReason): void {
  console.warn(JSON.stringify({ evt: `public.${event}.gagal`, reason, at: new Date().toISOString() }));
}
