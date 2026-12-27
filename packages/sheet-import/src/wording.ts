/**
 * Teks yang berbeda antara CLI dan menu Impor Data di web. Logika impor sama; hanya kalimat yang menyebut
 * cara menjalankan (flag, variabel lingkungan, folder data/) yang diganti dengan kontrol di halaman.
 *
 * CLI_WORDING mengembalikan teks lama persis (dikunci tes golden CLI). WEB_WORDING tidak boleh memuat
 * petunjuk CLI (tes wording-web memeriksa semua langkah).
 */
import type { Severity } from "./issues";

/** Keadaan sandi PPPoE saat mengekstrak pelanggan. */
export type PppoePasswordState = "provided" | "empty-shared" | "unique";

export interface Wording {
  /** Tanda untuk logika yang berbeda perilaku: "cli" melempar galat OLT ganda, "web" menjadikannya isu error. */
  kind: "cli" | "web";
  /** Kalimat penutup catatan penyimpanan laporan ("> Laporan ini berisi ... {storageAdvice}"). */
  storageAdvice: string;
  /** Sumber titik referensi Plus Code bila berasal dari pengaturan peta. */
  referenceSource: string;
  /** Baris "Password PPPoE lama" di laporan pelanggan. */
  pppoeReportLine(provided: boolean): string;
  /** Isu informasi/peringatan tentang sandi PPPoE di langkah pelanggan; null bila tidak perlu. */
  pppoeIssue(state: PppoePasswordState): { severity: Severity; message: string } | null;
  /** Keterangan di laporan stok saat kunci enkripsi tidak ada (di dalam kurung). */
  encryptionMissing: string;
  /** Baris kredensial superadmin ONT di laporan stok. */
  stockCredentialLine(stored: boolean): string;
  /** Isu peringatan stok saat kredensial tidak bisa disimpan; null bila kunci ada. */
  stockKeyIssue: string;
  /** Saran di pesan model ONT yang tidak dikenali (langkah pelanggan). */
  missingModelAdvice: string;
  /** Saran di pesan pembayaran yang kodenya sudah ada tetapi isinya beda. */
  paymentDiffAdvice: string;
  /** Keterangan di isu status ONT yang tidak diubah (langkah stok). */
  stockStatusAdvice: string;
  /** Pesan bila ada lebih dari satu OLT dan tujuan belum dipilih. */
  oltChoice: string;
  /** Kalimat gagal. */
  failures: {
    sourceErrors: string;
    sourceErrorsCash: string;
    blocked: Record<"topology" | "customers" | "leads" | "work-orders" | "payments" | "cash" | "stock", string>;
    write(message: string): string;
  };
}

const SOURCE_ERRORS = "Ada error di data sumber. Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";
const SOURCE_ERRORS_CASH = "Ada error di data sumber (mis. total sheet tidak cocok). Perbaiki di spreadsheet (atau laporkan), lalu jalankan ulang. Tidak ada yang disimpan.";

const BLOCKED: Wording["failures"]["blocked"] = {
  topology: "Ada error terhadap isi database. Lihat laporan. Tidak ada yang disimpan.",
  customers: "Ada error terhadap isi database (mis. ODP belum dimigrasi atau port sudah dipakai). Lihat laporan. Tidak ada yang disimpan.",
  leads: "Ada error terhadap isi database. Lihat laporan. Tidak ada yang disimpan.",
  "work-orders": "Ada error terhadap isi database (mis. area belum dimigrasi). Lihat laporan. Tidak ada yang disimpan.",
  payments: "Ada error terhadap isi database (mis. pelanggan belum dimigrasi). Lihat laporan. Tidak ada yang disimpan.",
  cash: "Ada error terhadap isi database (mis. total impor tidak sama dengan total sheet). Lihat laporan. Tidak ada yang disimpan.",
  stock: "Ada error terhadap isi database. Lihat laporan. Tidak ada yang disimpan.",
};

const FAILURES: Wording["failures"] = {
  sourceErrors: SOURCE_ERRORS,
  sourceErrorsCash: SOURCE_ERRORS_CASH,
  blocked: BLOCKED,
  write: (message) => `Gagal menulis ke database: ${message}. Tidak ada yang disimpan.`,
};

export const CLI_WORDING: Wording = {
  kind: "cli",
  storageAdvice: "Simpan di folder `data/` saja, jangan di-commit.",
  referenceSource: "VITE_MAP_CENTER",
  pppoeReportLine: (provided) => (provided ? "diisi dari LEGACY_PPPOE_PASSWORD (disimpan terenkripsi)" : "tidak diisi (LEGACY_PPPOE_PASSWORD kosong)"),
  pppoeIssue: (state) =>
    state === "provided"
      ? null
      : { severity: "info", message: "LEGACY_PPPOE_PASSWORD kosong: password PPPoE layanan baru dikosongkan (bisa diisi nanti, atau jalankan ulang dengan --update)" },
  encryptionMissing: "OMVI_ENCRYPTION_KEY kosong",
  stockCredentialLine: (stored) => (stored ? "disimpan terenkripsi (OMVI_ENCRYPTION_KEY)" : "TIDAK disimpan (OMVI_ENCRYPTION_KEY kosong)"),
  stockKeyIssue: "OMVI_ENCRYPTION_KEY kosong: kredensial superadmin ONT tidak disimpan (bisa diisi nanti dengan --update)",
  missingModelAdvice: "tambahkan modelnya, lalu jalankan ulang dengan --update",
  paymentDiffAdvice: "Periksa barisnya, lalu jalankan ulang dengan --update bila sheet yang benar",
  stockStatusAdvice: "pakai --update",
  oltChoice: 'Ada lebih dari satu OLT di database. Pilih tujuan dengan --olt "Nama OLT".',
  failures: FAILURES,
};

export const WEB_WORDING: Wording = {
  kind: "web",
  storageAdvice: "Laporan ini hanya ada di sesi impor. Unduh dan simpan di tempat yang aman.",
  referenceSource: "titik pusat peta (pengaturan server)",
  pppoeReportLine: (provided) =>
    provided ? "memakai Password PPPoE bersama dari Pengaturan (disimpan terenkripsi)" : "tidak diisi (Password PPPoE bersama belum diisi di Pengaturan)",
  pppoeIssue: (state) => {
    if (state === "provided") return null;
    if (state === "unique") return { severity: "info", message: "Mode password PPPoE unik: layanan baru dibuat tanpa password dan diisi per layanan." };
    return {
      severity: "warning",
      message: "Password PPPoE bersama belum diisi di Pengaturan > Password PPPoE. Isi dulu sebelum menyimpan pelanggan.",
    };
  },
  encryptionMissing: "kunci enkripsi server tidak tersedia",
  stockCredentialLine: (stored) => (stored ? "disimpan terenkripsi (kunci enkripsi server)" : "TIDAK disimpan (kunci enkripsi server tidak tersedia)"),
  stockKeyIssue: "Kunci enkripsi server tidak tersedia: kredensial superadmin ONT tidak disimpan.",
  missingModelAdvice: "tambahkan modelnya di menu Inventaris, tab Model ONT, lalu simulasikan lagi sebelum menyimpan pelanggan",
  paymentDiffAdvice: "Periksa barisnya, perbaiki di spreadsheet, lalu simulasikan lagi. Mode timpa tidak tersedia untuk langkah ini lewat web",
  stockStatusAdvice: "mode timpa tidak tersedia untuk langkah ini lewat web",
  oltChoice: "Ada lebih dari satu OLT di database. Isi kolom Nama OLT pada langkah Topologi.",
  failures: FAILURES,
};
