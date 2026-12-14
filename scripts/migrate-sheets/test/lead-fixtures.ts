/**
 * Workbook sintetis untuk migrasi lead & work order terbuka: struktur kolom sama dengan export asli
 * (DAS INPUT PELANGGAN: "F. Pem Baru", "Shet Wo RK", "Shet Wo ODP"). SEMUA isinya fiktif.
 */
import { workbookFrom, type Cell, type Row, type Workbook } from "../src/workbook";
import { row, sheetTime } from "./fixtures";

/** Tanggal acuan semua tes lead. */
export const LEAD_TODAY = "2026-06-15";

export const LEAD_HEADER = row({
  A: "Timestamp",
  B: "Closing BY",
  C: "Nama Pelanggan",
  D: "ALAMAT DETIL PEMASANGAN\n\nTulis Alamat Lengkap",
  E: "Nomer Whatsapp Yang terdaftar\nTolong di awali dengan 62 ya!!",
  F: "Titik Kordinat Rumah Terpasang\n(Contoh ! : -6.17, 106.82",
  G: "Foto Depan Rumah",
  H: "Foto KTP Customer\nAmbil gambar Miring",
  I: "MINAT PILIHAN PAKET LAYANAN",
  J: "Request Tanggal Pemasangan",
  K: "APAKAH CUSTOMER IKUT PROGRAM CASHBACK\n\nJika Chasback maka isikan ID",
});

/** Isi `cells` menimpa nilai bawaan baris lead valid. */
export function leadRow(n: number, cells: Record<string, Cell> = {}): Row {
  return row({
    A: sheetTime(`2026-06-${String(10 + (n % 5)).padStart(2, "0")}T09:${String(n).padStart(2, "0")}:00`),
    B: "Sales",
    C: `Calon Contoh ${n}`,
    D: `Jl. Contoh No. ${n}`,
    E: `0812-0000-02${String(n).padStart(2, "0")}`,
    F: "-6.175400, 106.827100",
    G: `https://drive.example/rumah-${n}`,
    H: `https://drive.example/ktp-${n}`,
    I: "30 Mbps",
    J: sheetTime("2026-06-08T00:00:00"),
    K: "-",
    ...cells,
  });
}

/**
 * Isi bawaan (hari ini 2026-06-15):
 *   baris 2  contoh isian ("Jangan di hapus")  -> dilewati (tanpa Timestamp)
 *   baris 4  Budi Contoh Satu, nomor sama dengan pelanggan di database -> converted (telepon)
 *   baris 5  Calon Baru Satu, request 2026-06-20, 2 foto rumah + 2 foto KTP dalam satu sel -> scheduled
 *   baris 6  Orang Lain Sama, nomor sama dengan pelanggan database tetapi nama berbeda -> tidak ditautkan
 *   baris 7  Dewi Contoh Dua, nama persis sama dengan pelanggan database -> converted (nama)
 *   baris 8  Rani (satu kata), koordinat kosong -> tidak ditautkan
 *   baris 9  tanpa nama -> dilewati
 *   baris 10 nomor/koordinat/tanggal/foto tidak valid -> tetap diimpor dengan peringatan
 *   baris 11 sama persis dengan baris 5 -> dilewati
 *   baris 12 request pemasangan tahun 2030 -> tanggal dikosongkan
 */
export function leadWorkbook(extra: Row[] = [], withoutRows = false): Workbook {
  const rows: Row[] = [
    [...LEAD_HEADER],
    row({ A: "Jangan di hapus", B: "Jangan di hapus", C: "Jangan di hapus", E: "Jangan di hapus", H: "Jangan di hapus" }),
    [],
  ];
  if (!withoutRows) {
    rows.push(
      leadRow(1, { C: "Budi Contoh Satu", E: "0812-0000-0001" }),
      leadRow(2, {
        C: "Calon Baru Satu",
        E: "0812-0000-0101",
        J: sheetTime("2026-06-20T00:00:00"),
        G: "https://drive.example/rumah-a, https://drive.example/rumah-b",
        H: "https://drive.example/ktp-a\nhttps://drive.example/ktp-b",
      }),
      leadRow(3, { C: "Orang Lain Sama", E: "0812-0000-0001", J: null, K: "Cashback 3 bulan" }),
      leadRow(4, { C: "Dewi Contoh Dua", E: "0812-0000-0102" }),
      leadRow(5, { C: "Rani", E: "0812-0000-0103", F: null }),
      leadRow(6, { C: null }),
      leadRow(7, { C: "Calon Rusak", E: "abc", F: "bukan koordinat", G: "foto menyusul", J: "besok" }),
      leadRow(2, {
        C: "Calon Baru Satu",
        E: "0812-0000-0101",
        J: sheetTime("2026-06-20T00:00:00"),
      }),
      leadRow(8, { C: "Calon Jauh", E: "0812-0000-0104", J: sheetTime("2030-01-01T00:00:00") }),
      ...extra,
    );
  }
  return workbookFrom("das-lead-uji.xlsx", { "F. Pem Baru": rows });
}
