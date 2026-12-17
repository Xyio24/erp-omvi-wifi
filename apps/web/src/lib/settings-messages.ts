/** Pesan toast setelah menyimpan satu kartu pengaturan. */
export function saveMessage(title: string, result: unknown): string {
  // Kartu WhatsApp melaporkan pesan "Ditahan" basi yang dibatalkan saat kirim otomatis dinyalakan
  const cancelled = (result as { staleCancelled?: unknown } | null)?.staleCancelled;
  if (typeof cancelled !== "number") return `${title} disimpan`;
  return cancelled > 0
    ? `${title} disimpan. ${cancelled} pesan Ditahan yang sudah basi dibatalkan, tidak dikirim.`
    : `${title} disimpan. Tidak ada pesan Ditahan yang basi.`;
}
