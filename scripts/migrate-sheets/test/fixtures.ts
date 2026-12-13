/**
 * Workbook sintetis dengan struktur kolom yang sama seperti export spreadsheet asli.
 * SEMUA isinya fiktif: area "Desa Uji" (TSTM), koordinat di sekitar Monas, Jakarta.
 */
import { colIndex, workbookFrom, type Cell, type Row, type Workbook } from "../src/workbook";

/** Baris dari peta kolom: row({ A: "x", AD: 1 }). */
export function row(cells: Record<string, Cell>): Row {
  const out: Row = [];
  for (const [col, value] of Object.entries(cells)) out[colIndex(col)] = value;
  return Array.from(out, (v) => v ?? null);
}

/** Tanggal seperti hasil read-excel-file: jam dinding sheet di komponen UTC. */
export const sheetTime = (iso: string) => new Date(`${iso}Z`);

const ODP_HEADER = row({
  B: "Tanggal Pembuatan ODP",
  C: "Area",
  D: "Kode RK",
  E: "Port RK",
  F: "Kode ODP",
  G: "Kordinat",
  H: "Jarak",
  I: "Penempatan",
  J: "Link Foto",
  K: "Tipe Kabel",
  L: "PJ Teknisi",
  M: "Catatan ( Opsional )",
  N: "Kode ODP",
  O: "Kordinat",
  P: "Foto ODP Tampak Dalam",
  Q: "Foto ODP Tampak Jauh",
  R: "Redaman Input",
  S: "Redaman Output Port-1",
  T: "Redaman Output Port-2",
  U: "Redaman Output Port-3",
  V: "Redaman Output Port-4",
  W: "Redaman Output Port-5",
  X: "Redaman Output Port-6",
  Y: "Redaman Output Port-7",
  Z: "Redaman Output Port-8",
  AA: "Kabel Terpakai",
  AB: "ODP Terusan/Hasil Dari Terusan",
  AC: "Kode ODP Induk / Deskripsi ODP Terusan",
  AD: "Customer ID",
  AL: "Port Terpakai",
});

const FORM_ODP_HEADER = row({
  A: "Timestamp",
  B: "Kode ODP",
  C: "Kordinat",
  D: "Foto ODP Tampak Dalam",
  E: "Foto ODP Tampak Jauh",
  F: "Redaman Input",
  G: "Redaman Output Port-1",
  N: "Redaman Output Port-8",
  O: "Kabel Terpakai",
  P: "ODP Terusan/Hasil Dari Terusan",
  Q: "Kode ODP Induk / Deskripsi ODP Terusan",
});

const ports = (base: number) => ({ S: base, T: base, U: base, V: base, W: base, X: base, Y: base, Z: base });

export interface FixtureOptions {
  /** Ganti isi baris DB ODP tertentu (kunci = kode ODP). */
  odpOverrides?: Record<string, Record<string, Cell>>;
  /** Geser header DB RK untuk mensimulasikan kolom yang disisipi. */
  brokenRkHeader?: boolean;
  extraFormOdpRows?: Row[];
}

export function syntheticWorkbooks(opts: FixtureOptions = {}): { das: Workbook; dbAll: Workbook } {
  const das = workbookFrom("das-uji.xlsx", {
    "DAS AREA": [
      [],
      [],
      row({ A: "Nama area", B: "singkatan Area", C: "Kode Area", D: "Tgl input area", E: "RK yang sudah dibangun dibangun" }),
      [],
      row({ A: "Desa Uji", B: "tstm", C: "1.2.3", D: sheetTime("2026-01-05T08:00:00"), E: 1 }),
    ],
  });

  const rkHeader7 = row({ B: "Tanggal pembuatan RK", C: "Area", H: "Kode RK", I: "Kordinat", L: "Foto Lokasi", Q: "kordinat" });
  const rkHeader8 = row({
    D: "Port Area",
    E: "Kode Area",
    F: "RK",
    G: "Kode Port",
    J: "Jarak",
    K: "Penempatan",
    M: opts.brokenRkHeader ? "Kolom Baru" : "Tipe Kabel",
    N: "PJ Teknisi",
    O: "Catatan ( Opsional )",
    P: "Kode RK",
    R: "kabel terpakai",
    S: "Foto dalam RK",
    T: "Foto RK jarak jauh",
    U: "Redaman Input",
    V: "Redaman Port 1",
    AC: "Redaman Port 8",
  });

  const odp = (code: string, cells: Record<string, Cell>) => row({ ...cells, ...(opts.odpOverrides?.[code] ?? {}) });

  const dbAll = workbookFrom("database-uji.xlsx", {
    "DB RK": [
      [],
      row({ B: "DATA RK" }),
      [],
      [],
      [],
      [],
      rkHeader7,
      rkHeader8,
      row({
        B: sheetTime("2026-01-06T09:00:00"),
        C: "Desa Uji",
        D: "1.2.3",
        E: "TSTM",
        F: 1,
        G: "TSTM 1.2.3",
        H: "TSTM 1.2.3.1",
        I: "-6.175400,106.827100",
        J: 40,
        K: "Tiang Listrik",
        L: "https://drive.example/rk-wo",
        M: "2 Core",
        N: "Teknisi Uji",
        O: "RK uji",
        P: "TSTM 1.2.3.1",
        Q: "-6.175410,106.827120",
        R: 45,
        S: "https://drive.example/rk-dalam",
        T: "https://drive.example/rk-jauh",
        U: 1.5,
        V: -9.1,
        W: -9.2,
        X: -9.3,
        Y: -9.4,
        Z: -9.5,
        AA: -9.6,
        AB: -9.7,
        AC: -9.8,
        AD: 3,
      }),
    ],
    "Form Instalasi RK": [
      row({ A: "Timestamp", B: "Kode RK", C: "Kordinat", D: "Kabel Terpakai", G: "Redaman Input", H: "Output Port 1", O: "Output Port 8" }),
      row({ A: sheetTime("2026-01-07T10:30:00"), B: "TSTM 1.2.3.1", C: "-6.175410,106.827120", D: 45, G: 1.5 }),
    ],
    "DB ODP": [
      [],
      row({ B: "DATA ODP" }),
      [],
      [],
      [],
      [],
      ODP_HEADER,
      row({ AD: 1, AE: 2, AF: 3, AG: 4, AH: 5, AI: 6, AJ: 7, AK: 8 }),
      odp("TSTM 1.2.3.1.1", {
        B: sheetTime("2026-01-08T09:00:00"),
        C: "Desa Uji",
        D: "TSTM 1.2.3.1",
        E: 1,
        F: "TSTM 1.2.3.1.1",
        G: "-6.175500,106.827300",
        H: 120,
        I: "Tiang Listrik",
        J: "https://drive.example/odp1-wo",
        K: "Dropcore",
        L: "Teknisi Uji",
        M: "ODP induk uji",
        N: "TSTM 1.2.3.1.1",
        O: "-6.175510,106.827310",
        P: "https://drive.example/odp1-dalam",
        Q: "https://drive.example/odp1-jauh",
        R: -9.4,
        ...ports(-20),
        AA: 130,
        AB: "Tidak",
        AC: "induk",
        AD: 123111,
        AE: 123112,
        AL: 2,
      }),
      odp("TSTM 1.2.3.1.2", {
        B: sheetTime("2026-01-09T09:00:00"),
        C: "Desa Uji",
        D: "TSTM 1.2.3.1",
        E: 2,
        F: "TSTM 1.2.3.1.2",
        G: "-6.176512,106.828734",
        I: "Tiang Sendiri",
        L: "Teknisi Dua",
        N: "TSTM 1.2.3.1.2",
        O: "RRFH+9F Gambir, Jakarta",
        R: -10,
        ...ports(-21),
        S: "-21..5",
        AA: "pakai kabel patchcore",
        AB: "YA",
        AC: "TSTM 1.2.3.1.1",
        AD: 123121,
        AL: 1,
      }),
      odp("TSTM 1.2.3.1.3", {
        B: sheetTime("2026-01-10T09:00:00"),
        C: "Desa Uji",
        D: "TSTM 1.2.3.1",
        E: 3,
        F: "TSTM 1.2.3.1.3",
        G: "-6.177000,106.829000",
        L: "Teknisi Uji",
        N: "TSTM 1.2.3.1.3",
        R: -9.9,
        ...ports(-20.5),
        AA: -20.5,
        AB: "Tidak",
        AC: "Ambil dari RK",
        AL: 0,
      }),
    ],
    "Form Instalasi ODP": [
      FORM_ODP_HEADER,
      row({ A: sheetTime("2026-01-08T10:00:00"), B: "TSTM 1.2.3.1.1", C: "-6.175510,106.827310", F: -9.4, O: 130, P: "Tidak", Q: "induk" }),
      row({ A: sheetTime("2026-01-10T10:00:00"), B: "TSTM 1.2.3.1.3", C: "-6.177000,106.829000", F: -9.9, O: 75, P: "Tidak" }),
      row({ A: sheetTime("2026-01-10T11:00:00"), B: "TSTM 1.2.3.1.3", C: "-6.177000,106.829000", F: -9.8, O: 80, P: "Tidak" }),
      ...(opts.extraFormOdpRows ?? []),
    ],
  });

  return { das, dbAll };
}

export const TEST_REFERENCE = { lat: -6.18, lng: 106.83 };
