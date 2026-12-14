/**
 * Workbook sintetis untuk migrasi pembayaran, buku kas & stok: struktur kolom sama dengan export asli,
 * pelanggan memakai customer-fixtures.ts (123111, 123112, 123121, 123131). SEMUA isinya fiktif.
 *
 * Hari ini = TODAY (2026-06-15).
 */
import type { Cell, Row, Workbook } from "../src/workbook";
import { workbookFrom } from "../src/workbook";
import { row, sheetTime } from "./fixtures";

export const FINANCE_TODAY = "2026-06-15";

export const PAYMENT_HEADER = row({
  B: "ID Pelanggan",
  C: "Payment Date",
  D: "Payment Before",
  E: "Konfirmasi Pembayaran Pertama",
  F: "PIC",
  G: "Tgl Bukti Transfer",
  H: "Nominal",
  I: "Type Customer",
  J: "Status",
});

export interface PaymentFixtureOptions {
  /** Baris tambahan setelah baris bawaan. */
  extra?: Row[];
  /** Ganti seluruh baris data. */
  rows?: Row[];
}

/** Baris LOG Payment; `cells` menimpa nilai bawaan. */
export function paymentRow(code: number | string | null, paidAt: string, amount: Cell, cells: Record<string, Cell> = {}): Row {
  return row({
    B: code,
    C: sheetTime(paidAt),
    E: "Tunai",
    F: "Kasir Contoh",
    H: amount,
    I: "kasir Pembayaran",
    ...cells,
  });
}

/**
 * LOG Payment bawaan:
 *   9  123111 tunai 2026-06-10 150000 (periode dari Payment Before 2026-06-10)
 *  10  123112 BRI 2026-05-15 250000, bukti transfer 2026-05-15
 *  11  123131 tunai 2026-06-01 120000, PSB (tanpa Payment Before)
 *  12  999991 tidak ada di database
 *  13  baris ganda dari baris 9
 *  14  nominal tidak valid
 *  15  ID bukan angka
 */
export function paymentWorkbook(opts: PaymentFixtureOptions = {}): Workbook {
  const data = opts.rows ?? [
    paymentRow(123111, "2026-06-10T09:00:00", 150000, { D: sheetTime("2026-06-10T00:00:00") }),
    paymentRow(123112, "2026-05-15T10:30:00", 250000, { D: sheetTime("2026-05-15T00:00:00"), E: "Rekening BRI", G: sheetTime("2026-05-15T00:00:00") }),
    paymentRow(123131, "2026-06-01T08:00:00", "Rp120.000", { I: "WO PSB" }),
    paymentRow(999991, "2026-03-01T09:00:00", 120000),
    paymentRow(123111, "2026-06-10T09:00:00", 150000, { D: sheetTime("2026-06-10T00:00:00") }),
    paymentRow(123112, "2026-04-15T09:00:00", "abc"),
    paymentRow("bukan-angka", "2026-04-15T09:00:00", 100000),
  ];
  return workbookFrom("database-uji.xlsx", {
    "LOG Payment": [[], [], [], [], [], [], PAYMENT_HEADER, row({ B: "###", C: "###", H: "###" }), ...data, ...(opts.extra ?? [])],
  });
}

// ---------------------------------------------------------------------------
// Buku kas

type CashSide = [amount: Cell, date: Cell, description: string | null];
type TransferIn = [amount: Cell, date: Cell, description: string | null, sender: string | null, account: string | null];
type TransferOut = [amount: Cell, date: Cell, description: string | null, account: string | null, receiver: string | null];

export interface CashFixtureOptions {
  cashIn?: CashSide[];
  cashOut?: CashSide[];
  transferIn?: TransferIn[];
  transferOut?: TransferOut[];
  /** Timpa sel total (kunci: "CASH" | "TRANSFER" | "A" | "C" | "E" di TOTAL UANG). */
  totals?: Partial<Record<"CASH" | "TRANSFER" | "GRAND_NET" | "GRAND_IN" | "GRAND_OUT", Cell>>;
}

/**
 * Buku kas bawaan (hari ini 2026-06-15), nama pelanggan memakai nama dari opsi `names` di test:
 *   CASH masuk : 150000 10/Juni/2026 "Payment 123111"          -> tertaut ke pembayaran baris 9
 *                120000 3 Jun 26 "1st payment Ibu Dewi Lestari" -> nama lemah, dipastikan pembayaran baris 11 (selisih 2 hari)
 *                100000 5 Jun 2026 "Payment tanpa nama jelas"   -> perlu ditinjau
 *                50000  28/Agustus/2028 "Payment 123112"        -> tanggal masa depan, perlu ditinjau
 *                "Rp75.000" 8/Juni/2026 "Payment 123121"        -> nominal teks, tidak ikut dijumlah sheet
 *   CASH keluar: 30000 11/Juni/2026 "Fee PSB Teknisi Contoh", 20000 12/Juni/2026 "Beli kabel dropcore",
 *                100000 12/Juni/2026 "Setor ke rekening BRI"
 *   TRANSFER masuk : 250000 15/Mei/2026 "Payment 123112" dari "Pelanggan" ke BRI -> tertaut ke pembayaran baris 10
 *                    100000 12/Juni/2026 "Setoran dari kas" ke BRI -> pasangan transfer
 *   TRANSFER keluar: 25000 10/Juni/2026 "Fee AE Sales Contoh" dari BRI
 */
export function cashWorkbook(opts: CashFixtureOptions = {}): Workbook {
  const cashIn: CashSide[] = opts.cashIn ?? [
    [150000, "10/Juni/2026", "Payment 123111"],
    [120000, "3 Jun 26", "1st payment Ibu Dewi Lestari"],
    [100000, "5 Jun 2026", "Payment tanpa nama jelas"],
    [50000, "28/Agustus/2028", "Payment 123112"],
    ["Rp75.000", "8/Juni/2026", "Payment 123121"],
  ];
  const cashOut: CashSide[] = opts.cashOut ?? [
    [30000, "11/Juni/2026", "Fee PSB Teknisi Contoh"],
    [20000, "12/Juni/2026", "Beli kabel dropcore"],
    [100000, "12/Juni/2026", "Setor ke rekening BRI"],
  ];
  const transferIn: TransferIn[] = opts.transferIn ?? [
    [250000, "15/Mei/2026", "Payment 123112", "Pelanggan", "BRI"],
    [100000, "12/Juni/2026", "Setoran dari kas", "Kas", "BRI"],
  ];
  const transferOut: TransferOut[] = opts.transferOut ?? [[25000, "10/Juni/2026", "Fee AE Sales Contoh", "BRI", "Sales Contoh"]];

  const numeric = (v: Cell) => (typeof v === "number" ? v : 0);
  const sum = (list: { 0: Cell }[]) => list.reduce((s, x) => s + numeric(x[0]), 0);
  const cashTotal = sum(cashIn) - sum(cashOut);
  const transferTotal = sum(transferIn) - sum(transferOut);

  const cashRows: Row[] = [];
  const n = Math.max(cashIn.length, cashOut.length);
  for (let i = 0; i < n; i++) {
    const a = cashIn[i];
    const b = cashOut[i];
    cashRows.push(row({ ...(a ? { B: a[0], C: a[1], D: a[2] } : {}), ...(b ? { G: b[0], H: b[1], I: b[2] } : {}) }));
  }
  const transferRows: Row[] = [];
  const m = Math.max(transferIn.length, transferOut.length);
  for (let i = 0; i < m; i++) {
    const a = transferIn[i];
    const b = transferOut[i];
    transferRows.push(row({ ...(a ? { B: a[0], C: a[1], D: a[2], E: a[3], F: a[4] } : {}), ...(b ? { I: b[0], J: b[1], K: b[2], L: b[3], M: b[4] } : {}) }));
  }
  const dated = (rows: Row[]) =>
    // Tanggal teks diubah ke sel teks apa adanya; tidak ada yang perlu dikonversi
    rows;
  const t = opts.totals ?? {};
  return workbookFrom("log-uang-uji.xlsx", {
    "TOTAL UANG": [
      [],
      row({ A: t.GRAND_NET ?? cashTotal + transferTotal, B: "TOTAL MASUK", C: t.GRAND_IN ?? sum(cashIn) + sum(transferIn), D: "TOTAL KELUAR", E: t.GRAND_OUT ?? sum(cashOut) + sum(transferOut) }),
    ],
    CASH: [
      [],
      row({ B: "TOTAL UANG =", C: t.CASH ?? cashTotal }),
      [],
      [],
      row({ B: "Nominal", C: "Tanggal", D: "Keterangan", G: "Nominal", H: "Tanggal", I: "Keperluan" }),
      ...dated(cashRows),
    ],
    TRANSFER: [
      [],
      row({ B: "TOTAL UANG =", C: t.TRANSFER ?? transferTotal }),
      [],
      [],
      row({ B: "Nominal", C: "Tanggal", D: "Keterangan", E: "Asal", F: "Tujuan", I: "Nominal", J: "Tanggal", K: "Keperluan", L: "Asal", M: "Tujuan" }),
      ...dated(transferRows),
    ],
    Sheet4: [],
  });
}

// ---------------------------------------------------------------------------
// Stok

export interface StockFixtureOptions {
  /** Baris tambahan MASTER DB ONT (setelah dua baris judul). */
  extraMaster?: Row[];
  extraInput?: Row[];
  /** Isi form barang keluar. */
  issue?: { date?: Cell; technician?: string; customer?: string; code?: Cell; lines?: [label: string, name: string, qty: Cell][] } | null;
  extraRab?: Row[];
}

const MASTER_HEADER = row({ A: "No.", B: "ID", C: "Model", D: "Kategori", E: "GPON SN", F: "Superadmin", H: "Status", I: "Tanggal Masuk", J: "Tanggal Keluar", K: "Teknisi", L: "Catatan" });
const INPUT_HEADER = row({ A: "Timestamp", B: "Model ONT", C: "Kategori", D: "GPON SN", E: "User Superadmin", F: "Pass Superadmin", G: "Status", H: "Tanggal Masuk", I: "QC", J: "Catatan" });

/** Kredensial uji fiktif (dipakai juga untuk memastikan tidak bocor ke audit log). */
export const ONT_USER = "admin-uji";
export const ONT_PASS = "rahasia-uji-fiktif";

/**
 * STOCK BARANG bawaan:
 *   Bank: ZTE F670L - 5G / F670L / 2 (counter di sheet tertinggal dari kode aset F670L-003), ZTE F609 - V3 / F609V3 / 0
 *   MASTER: F670L-001 ZTEG00000001 Keluar (terpasang di pelanggan 123111 pada migrasi pelanggan),
 *           F670L-002 ZTEG00000009 Stock, F670L-003 ZTEG00000010 Stock,
 *           SN ganda di MASTER, SN tidak berbentuk GPON SN, kode aset ganda
 *   INPUT: ZTEG00000003 (belum di MASTER, F609 V3 Keluar), ZTEG00000009 ganda (jawaban terbaru dipakai),
 *          ZTEG00000011 (belum di MASTER, F609 V3 Stock)
 *   Stock Barang: Kabel Dropcore 100, Splitter 1:8 (5), Konektor (kosong), baris ganda, jumlah negatif
 *   Log Barang Keluar: Kabel Dropcore 20, barang tidak dikenal
 *   RAB: dua baris + total
 */
export function stockWorkbook(opts: StockFixtureOptions = {}): Workbook {
  const issue = opts.issue === undefined ? { date: sheetTime("2026-06-12T00:00:00"), technician: "Teknisi Contoh", customer: "Pelanggan Contoh 1", code: 123111, lines: [["Barang 1", "Kabel Dropcore", 20], ["Barang 2", "Barang Tidak Dikenal", 1]] as [string, string, Cell][] } : opts.issue;
  const formRows: Row[] = issue
    ? [
        row({ B: "FORM PENGELUARAN BARANG" }),
        [],
        row({ B: "Tanggal", D: issue.date ?? null }),
        row({ B: "Teknisi", D: issue.technician ?? null }),
        row({ B: "Nama Pelanggan", D: issue.customer ?? null }),
        row({ B: "ID Pelanggan", D: issue.code ?? null }),
        row({ B: "LIST BARANG KELUAR" }),
        ...(issue.lines ?? []).map(([label, name, qty]) => row({ B: label, D: name, E: qty })),
        row({ B: "Klik submit untuk menyimpan" }),
      ]
    : [];
  return workbookFrom("stok-uji.xlsx", {
    Bank: [
      row({ A: "No", B: "Model", C: "Prefix", D: "Last Number" }),
      row({ A: 1, B: "ZTE F670L - 5G", C: "F670L", D: 2 }),
      row({ A: 2, B: "ZTE F609 - V3", C: "F609V3", D: 0 }),
      row({ A: 3, B: "ZTE F672Y", C: "F672Y", D: "x" }),
      row({ A: 4, B: "ZTE F670L - 5G", C: "F670LX", D: 1 }),
    ],
    "Stock Barang": [
      row({ B: "Nama Barang", C: "Kode Barang", D: "Kategori", E: "Merk", F: "Jumlah", G: "Satuan", H: "Keterangan", I: "Status" }),
      row({ B: "Kabel Dropcore", C: "KBL-001", D: "Kabel", E: "Contoh", F: 100, G: "Meter", H: "Gudang utama", I: "Tersedia" }),
      row({ B: "Splitter 1:8", C: "SPL-008", D: "Pasif", E: "Contoh", F: 5, G: "Pcs", I: "Terpakai sebagian" }),
      row({ B: "Konektor", D: "Pasif", G: "Pcs" }),
      row({ B: "Kabel Dropcore", E: "Contoh", F: 10 }),
      row({ B: "Patchcord", F: -3 }),
      row({ B: "Pigtail", F: "banyak" }),
    ],
    "MASTER DB ONT": [
      MASTER_HEADER,
      row({ F: "Username", G: "Password" }),
      row({ A: 1, B: "F670L-001", C: "ZTE F670L - 5G", D: "ZTE Dual-Band", E: "ZTEG00000001", F: ONT_USER, G: ONT_PASS, H: "Keluar", I: sheetTime("2026-01-02T00:00:00"), J: sheetTime("2026-01-15T00:00:00") }),
      row({ A: 2, B: "F670L-002", C: "ZTE F670L - 5G", D: "ZTE Dual-Band", E: "ZTEG00000009", H: "Stock", I: sheetTime("2026-01-02T00:00:00") }),
      row({ A: 3, B: "F670L-003", C: "ZTE F670L - 5G", D: "ZTE Dual-Band", E: "SN: ztegd1da11a0 ", F: ONT_USER, G: ONT_PASS, H: "Stock", I: "5 Jan 2026", L: "Catatan uji" }),
      row({ A: 4, B: "F670L-004", C: "ZTE F670L - 5G", E: "ZTEG00000001", H: "Stock" }),
      row({ A: 5, B: "F670L-002", C: "ZTE F670L - 5G", E: "ZTEG00000012", H: "Stock" }),
      row({ A: 6, B: "F609V3-001", C: "ZTE F609 - V3", E: "SN-CAMPURAN", H: "Rusak" }),
      ...(opts.extraMaster ?? []),
    ],
    "INPUT DATA ONT": [
      INPUT_HEADER,
      row({ A: sheetTime("2026-01-03T10:00:00"), B: "ZTE F609 - V3", C: "ZTE Single-Band", D: "ZTEG00000003", E: ONT_USER, F: ONT_PASS, G: "Keluar", H: sheetTime("2026-01-03T00:00:00") }),
      row({ A: sheetTime("2026-01-04T10:00:00"), B: "ZTE F670L - 5G", D: "ZTEG00000009", G: "Stock", H: sheetTime("2026-01-02T00:00:00"), I: "QC Contoh" }),
      row({ A: sheetTime("2026-02-04T10:00:00"), B: "ZTE F670L - 5G", D: "ZTEG00000009", E: ONT_USER, F: ONT_PASS, G: "Stock", H: sheetTime("2026-01-02T00:00:00"), I: "QC Baru" }),
      row({ A: sheetTime("2026-02-05T10:00:00"), B: "ZTE F609 - V3", D: "ZTEG00000011", G: "Stock", H: sheetTime("2026-02-05T00:00:00") }),
      ...(opts.extraInput ?? []),
    ],
    "Log Barang Keluar": formRows,
    "RAB Pengadaan": [
      row({ B: "Nama Barang", C: "Kategori", D: "Merk", E: "Jumlah", F: "Satuan", G: "Harga Satuan", H: "Harga Total", I: "Link Pembelian", J: "Keterangan" }),
      row({ B: "Kabel Dropcore", C: "Kabel", D: "Contoh", E: 2, F: "Roll", G: 500000, H: 1000000, I: "https://toko.example/kabel", J: "Prioritas" }),
      row({ B: "Splitter 1:8", C: "Pasif", E: 10, F: "Pcs", G: 25000, H: 250000, I: "Splitter contoh" }),
      ...(opts.extraRab ?? []),
      row({ H: 1250000 }),
    ],
    View: [],
  });
}
