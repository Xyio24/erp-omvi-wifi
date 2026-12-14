/**
 * Workbook sintetis untuk migrasi pelanggan: struktur kolom sama dengan export asli,
 * topologi memakai fixtures.ts (area TSTM, RK TSTM 1.2.3.1, ODP .1 s/d .3).
 * SEMUA isinya fiktif: "Pelanggan Contoh", nomor 0812-0000-xxxx, koordinat sekitar Monas.
 */
import { colIndex, workbookFrom, type Cell, type Row, type Workbook } from "../src/workbook";
import { row, sheetTime, syntheticWorkbooks } from "./fixtures";

/** Tanggal acuan status di semua tes pelanggan. */
export const TODAY = "2026-06-15";

const ACTIVE_HEADER = row({
  A: "No",
  B: "Nama Pelanggan",
  C: "Alamat",
  D: "Titik Koordinat",
  E: "No Telp",
  F: "paket Layanan",
  G: "ID Pelanggan",
  H: "Nama RK",
  I: "ODP",
  J: "Nomor Port ODP",
  K: "Versi Modem",
  L: "Input SN Detect",
  M: "No onu",
  N: "REDAMAN TX",
  O: "REDAMAN RX",
  P: "Foto Rumah",
  Q: "Foto Jalur",
  R: "Foto Modem Instalasi",
  S: "Screenshot SpeedTest",
  T: "Foto Redaman di ODP",
  U: "Kabel Real Terpakai",
  V: "Tanggal PSB",
  W: "Teknisi",
  X: "Closing By",
  Z: "Metod Pembayaran",
  AB: "Harga",
  AC: "Pembayaran Diterima",
  AD: "Expired",
  AE: "Status Customer",
  AI: "Catatan",
});

const WO_HEADER = row({
  B: "Closing By",
  C: "Req Pemasangan",
  D: "Nama Pelanggan",
  E: "Alamat",
  F: "No Telp",
  G: "Titik Koordinat",
  H: "Foto Rumah",
  I: "Foto Jalur",
  J: "ID Pelanggan",
  K: "paket Layanan",
  L: "Tanggal PSB",
  M: "Nama RK",
  N: "ODP",
  O: "Nomor Port ODP",
  P: "Teknisi",
  Q: "Input SN Detect",
  R: "Versi Modem",
  S: "No onu",
  T: "REDAMAN TX",
  U: "REDAMAN RX",
  V: "Foto Modem Instalasi",
  W: "Screenshot SpeedTest",
  X: "Foto Redaman di ODP",
  Y: "Kabel Real Terpakai",
});

const photos = (code: number, cols: [string, string, string, string, string]) =>
  Object.fromEntries(cols.map((col, i) => [col, `https://drive.example/${code}-${["rumah", "jalur", "modem", "speedtest", "redaman"][i]}`]));

/** Baris "DB Pelanggan Active" lengkap; `cells` menimpa nilai bawaan. */
export function activeRow(code: number, odp: string, port: number, n: number, cells: Record<string, Cell> = {}): Row {
  return row({
    A: n,
    B: `Pelanggan Contoh ${n}`,
    C: `Jl. Contoh No. ${n}, Desa Uji`,
    D: `-6.17${50 + n}00,106.82${70 + n}00`,
    E: 81200000000 + n,
    F: "15 Mbps",
    G: code,
    H: odp.split(".").slice(0, 4).join("."),
    I: odp,
    J: port,
    K: "ZTE F670L - 5G",
    L: `ZTEG0000000${n}`,
    M: n,
    N: 2.1,
    O: -19.5,
    ...photos(code, ["P", "Q", "R", "S", "T"]),
    U: 80,
    V: sheetTime("2026-01-15T00:00:00"),
    W: "Teknisi Uji",
    X: "Sales",
    Z: "Transfer",
    AB: 120000,
    AC: sheetTime("2026-06-10T00:00:00"),
    AD: sheetTime("2026-07-10T00:00:00"),
    AE: "AKTIF BERLANGGANAN",
    ...cells,
  });
}

/** Baris "WO.Pasng Baru"; `cells` menimpa nilai bawaan. */
export function woRow(code: number | null, odp: string, port: number, n: number, cells: Record<string, Cell> = {}): Row {
  return row({
    B: "Admin",
    C: sheetTime("2026-06-12T00:00:00"),
    D: `Pelanggan Contoh ${n}`,
    E: `Jl. Contoh No. ${n}, Desa Uji`,
    F: 81200000000 + n,
    G: `-6.17${50 + n}00,106.82${70 + n}00`,
    ...(code ? photos(code, ["H", "I", "V", "W", "X"]) : {}),
    J: code,
    K: "7 Mbps",
    L: sheetTime("2026-06-20T00:00:00"),
    M: odp.split(".").slice(0, 4).join("."),
    N: odp,
    O: port,
    P: "Teknisi Dua",
    ...cells,
  });
}

export const ODP1 = "TSTM 1.2.3.1.1";
export const ODP2 = "TSTM 1.2.3.1.2";
export const ODP3 = "TSTM 1.2.3.1.3";

export interface CustomerFixtureOptions {
  /** Ganti sel baris pelanggan aktif bawaan (kunci = ID pelanggan). */
  active?: Record<string, Record<string, Cell>>;
  extraActive?: Row[];
  /** Ganti sel WO bawaan (kunci = ID pelanggan WO). */
  wo?: Record<string, Record<string, Cell>>;
  extraWo?: Row[];
  /** Ganti isi baris DB ODP (kunci = kode ODP). */
  odpOverrides?: Record<string, Record<string, Cell>>;
  /** Tanpa export STOCK BARANG. */
  withoutStock?: boolean;
  /** Sisipkan kolom di tab pelanggan aktif (struktur berubah). */
  brokenActiveHeader?: boolean;
  extraPayments?: Row[];
}

export interface CustomerFixture {
  das: Workbook;
  dbAll: Workbook;
  stock: Workbook | null;
}

/**
 * Isi bawaan (hari ini = 2026-06-15):
 *   123111  ODP1 port 1  aktif, Expired 2026-07-10, ONU di MASTER (kode aset F670L-001)
 *   123112  ODP1 port 2  isolir (Expired = hari ini), SN tidak ada di stok -> kode sementara
 *   123121  ODP2 port 1  FASUM (Expired "-"), model hanya dari INPUT DATA ONT
 *   123131  ODP3 port 1  Expired kosong -> FASUM + peringatan, tanpa SN, lintang tanpa minus, tidak tercatat di DB ODP
 *   WO 123132  ODP3 port 2  menunggu pemasangan, model modem tidak dikenal
 *   WO 123111  sudah ada di DB Pelanggan Active -> dilewati
 *   WO tanpa ID -> dilewati
 */
export function customerWorkbooks(opts: CustomerFixtureOptions = {}): CustomerFixture {
  const { das, dbAll } = syntheticWorkbooks({
    odpOverrides: { [ODP3]: { AF: 123133 }, ...(opts.odpOverrides ?? {}) },
  });
  const a = (code: number, odp: string, port: number, n: number, cells: Record<string, Cell>) =>
    activeRow(code, odp, port, n, { ...cells, ...(opts.active?.[String(code)] ?? {}) });
  const w = (code: number, odp: string, port: number, n: number, cells: Record<string, Cell>) =>
    woRow(code, odp, port, n, { ...cells, ...(opts.wo?.[String(code)] ?? {}) });

  const header = [...ACTIVE_HEADER];
  if (opts.brokenActiveHeader) header[colIndex("F")] = "Kolom Baru";
  dbAll.sheets.set("DB Pelanggan Active", [
    [],
    row({ B: "DATA PELANGGAN AKTIF" }),
    [],
    [],
    [],
    row({ B: 1, C: 2, D: 3 }),
    header,
    a(123111, ODP1, 1, 1, { F: "30 Mbps", AB: 150000 }),
    a(123112, ODP1, 2, 2, {
      F: "100 Mbps",
      K: "ZTE F609 - V3",
      AB: "Rp250.000",
      AC: sheetTime("2026-05-15T00:00:00"),
      AD: sheetTime("2026-06-15T00:00:00"),
      AI: "Pelanggan uji isolir",
    }),
    a(123121, ODP2, 1, 3, { F: "7 Mbps", K: null, AB: "-", AC: "-", AD: "-", AE: "FASUM", X: "Admin" }),
    a(123131, ODP3, 1, 4, { D: "6.177100,106.829100", E: 81200000001, L: null, AB: "-", AC: null, AD: null, AE: "ISOLIR" }),
    [],
    ...(opts.extraActive ?? []),
  ]);
  dbAll.sheets.set("LOG Payment", [
    [],
    [],
    [],
    [],
    [],
    [],
    row({ B: "ID Pelanggan", C: "Payment Date", D: "Payment Before", H: "Nominal", I: "Type Customer", J: "Status" }),
    row({ B: "-", C: "-", H: "-" }),
    row({ B: 123111, C: sheetTime("2026-06-10T09:00:00"), H: 150000, I: "Lama" }),
    row({ B: 123112, C: sheetTime("2026-05-15T09:00:00"), H: 250000, I: "Lama" }),
    row({ B: 999991, C: sheetTime("2026-03-01T09:00:00"), H: 120000, I: "Lama" }),
    ...(opts.extraPayments ?? []),
  ]);
  dbAll.sheets.set("Daftar paket", [
    [],
    [],
    [],
    row({ B: "Paket", C: "Harga" }),
    row({ B: "7 Mbps", C: 100000 }),
    row({ B: "15 Mbps", C: 120000 }),
    row({ B: "30 Mbps", C: 150000 }),
    row({ B: "50 Mbps", C: 175000 }),
    row({ B: "100 Mbps", C: 250000 }),
  ]);
  dbAll.sheets.set("Form Instalasi Pelanggan", [row({ A: "Timestamp", B: "Untitled Question" })]);

  das.sheets.set("WO.Pasng Baru", [
    [],
    [],
    [],
    [],
    row({ B: "Data dari Super admin", Q: "Data dari registrasi", V: "Data dari Teknisi" }),
    WO_HEADER,
    row({ B: "xxx", D: "xxx", J: "xxx", N: "xxx" }),
    w(123132, ODP3, 2, 5, { Q: "ZTEG00000005", R: "Fiberhome HG6145F", S: 5, T: "2.05", U: "-18.40", Y: 60 }),
    w(123111, ODP1, 1, 1, {}),
    woRow(null, ODP3, 4, 6),
    ...(opts.extraWo ?? []),
  ]);
  das.sheets.set("Registrasi Customer PSB", [
    [],
    row({ B: "REGISTRASI" }),
    [],
    [],
    [],
    [],
    [],
    row({ N: "Subscribe Plan", O: "Customer ID", P: "No Port OLT" }),
    row({ N: "30 Mbps", O: 123111, P: "1/2/3" }),
    row({ N: "100 Mbps", O: 123112, P: "1/2/4" }),
    row({ N: "15 Mbps", O: 777771, P: "1/2/3" }),
  ]);
  das.sheets.set("Bank Name", [
    [],
    [],
    row({ B: "Nama Teknisi", C: "Versi Modem" }),
    row({ B: "Teknisi Uji", C: "ZTE F670L - 5G" }),
    row({ B: "Teknisi Dua", C: "ZTE F609 - V3" }),
    row({ C: "Fiberhome HG6145F" }),
  ]);
  das.sheets.set("F. Pem Baru", [
    row({
      A: "Timestamp",
      B: "Closing BY",
      C: "Nama Pelanggan",
      E: "Nomer Whatsapp Yang terdaftar",
      H: "Foto KTP Customer\nAmbil gambar Miring",
      I: "MINAT PILIHAN PAKET LAYANAN",
      K: "APAKAH CUSTOMER IKUT PROGRAM CASHBACK",
    }),
    row({ A: "contoh isian", C: "contoh isian", E: "contoh isian", H: "contoh isian", K: "contoh isian" }),
    [],
    row({ A: sheetTime("2026-01-10T10:00:00"), C: "Pelanggan Contoh 2", E: "0812-0000-0002", H: "https://drive.google.com/open?id=ktp-contoh-2", K: "Cashback 3 bulan" }),
    row({ A: sheetTime("2026-01-11T10:00:00"), C: "Pelanggan Contoh 9", E: "0812-0000-0099", H: "https://drive.google.com/open?id=ktp-contoh-9", K: "Ya" }),
    row({ A: sheetTime("2026-01-12T10:00:00"), C: "Pelanggan Contoh 3", E: "0812-0000-0003", H: "https://drive.google.com/open?id=ktp-contoh-3", K: "Tidak" }),
    row({ A: sheetTime("2026-01-13T10:00:00"), C: "Pelanggan Contoh 1", E: "0812-0000-0001", H: "foto menyusul", K: "Tidak" }),
  ]);

  const stock = opts.withoutStock
    ? null
    : workbookFrom("stok-uji.xlsx", {
        "MASTER DB ONT": [
          row({ A: "No.", B: "ID", C: "Model", D: "Kategori", E: "GPON SN", F: "Superadmin", H: "Status", I: "Tanggal Masuk", J: "Tanggal Keluar" }),
          row({ F: "Username", G: "Password" }),
          row({ A: 1, B: "F670L-001", C: "ZTE F670L - 5G", D: "ZTE Dual-Band", E: "ZTEG00000001", H: "Keluar", I: sheetTime("2026-01-02T00:00:00"), J: sheetTime("2026-01-15T00:00:00") }),
          row({ A: 2, B: "F670L-002", C: "ZTE F670L - 5G", D: "ZTE Dual-Band", E: "ZTEG00000009", H: "Stock", I: sheetTime("2026-01-02T00:00:00") }),
        ],
        "INPUT DATA ONT": [
          row({ A: "Timestamp", B: "Model ONT", C: "Kategori", D: "GPON SN", G: "Status", H: "Tanggal Masuk" }),
          row({ A: sheetTime("2026-01-03T10:00:00"), B: "ZTE F609 - V3", C: "ZTE Single-Band", D: "ZTEG00000003", G: "Keluar", H: sheetTime("2026-01-03T00:00:00") }),
        ],
      });
  return { das, dbAll, stock };
}
