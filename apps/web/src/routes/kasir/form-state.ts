/** Keadaan isian pembayaran kasir: alasan tombol Proses nonaktif, ditulis sekali dan dipakai tampilan serta uji. */
export interface PaymentFormState {
  payable: boolean;
  /** Pratinjau sudah ada. */
  hasPreview: boolean;
  /** Pratinjau yang tampil masih milik jumlah periode sebelumnya (keepPreviousData) dan yang baru belum tiba. */
  previewStale: boolean;
  accountId: string;
  method: "cash" | "transfer";
  proofDate: string;
  today: string;
  override: boolean;
  manualAmount: number | null;
  amountReason: string;
}

/** Alasan pertama yang menahan tombol Proses, atau null bila siap diproses. */
export function paymentBlockedReason(s: PaymentFormState): string | null {
  if (!s.payable) return null;
  if (!s.hasPreview) return "Menunggu perhitungan total.";
  if (s.previewStale) return "Total sedang dihitung ulang untuk jumlah periode ini.";
  if (!s.accountId) return s.method === "cash" ? "Pilih akun di Masuk ke kas." : "Pilih akun di Rekening tujuan.";
  if (s.method === "transfer") {
    if (!s.proofDate) return "Isi tanggal bukti transfer.";
    if (s.proofDate > s.today) return "Tanggal bukti transfer tidak boleh setelah hari ini.";
  }
  if (s.override) {
    if (!s.manualAmount) return "Isi nominal manual.";
    if (s.amountReason.trim().length === 0) return "Isi alasan nominal manual.";
  }
  return null;
}
