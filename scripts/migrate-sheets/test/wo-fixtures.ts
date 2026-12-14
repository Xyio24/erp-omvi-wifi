/**
 * Workbook sintetis "Shet Wo RK" / "Shet Wo ODP" (DAS INPUT PELANGGAN). Topologi pembanding memakai fixtures.ts:
 * area TSTM (PON 1.2.3), RK "TSTM 1.2.3.1" dengan ODP .1 s/d .3. Semua isinya fiktif.
 */
import { workbookFrom, type Row, type Workbook } from "../src/workbook";
import { row, sheetTime } from "./fixtures";

const RK_HEADER = row({
  A: "Tanggal input Wo",
  B: "Area",
  C: "Port Area",
  D: "Kode Area",
  E: "RK",
  F: "Kode Port",
  G: "Kode RK",
  H: "Kordinat",
  I: "Jarak",
  J: "Penempatan",
  K: "Foto Lokasi",
  L: "Tipe Kabel",
  M: "PJ Teknisi",
  N: "Catatan ( Opsional )",
  P: "#VALUE!",
  AE: "Kolom Bantu",
});

const ODP_HEADER = row({
  B: "Tanggal Input WO",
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
  O: "#VALUE!",
});

/** Baris placeholder rumus seperti di export asli. */
const placeholderRk = row({ A: "##", B: "##", C: "##", D: "##", E: "##", F: "##", G: "##", H: "##", I: "##", J: "##", K: "##", L: "##", M: "##", N: "##", AE: 1, AF: "##" });

export interface WoFixtureOptions {
  rk?: Row[];
  odp?: Row[];
}

/**
 * Isi bawaan:
 *  RK : baris 4 placeholder; baris 5 TSTM 1.2.3.2 (RK baru, teknisi dikenal); baris 6 TSTM 1.2.3.1 (sudah dibangun);
 *       baris 7 sama dengan baris 5 tetapi lewat Kode Port + nomor RK (ganda); baris 8 kode tidak terbaca
 *  ODP: baris 8 TSTM 1.2.3.1.4 (port RK 4 kosong; teknisi dikenal + tidak dikenal); baris 9 TSTM 1.2.3.1.1 (sudah dibangun);
 *       baris 10 TSTM 1.2.3.2.1 (RK 2 belum dibangun); baris 11 lewat Kode RK + port 5, teknisi tidak dikenal; baris 12 kode bentrok
 */
export function woWorkbook(opts: WoFixtureOptions = {}): Workbook {
  const rk: Row[] = opts.rk ?? [
    placeholderRk,
    row({
      A: sheetTime("2026-06-01T08:00:00"),
      B: "Desa Uji",
      D: "TSTM",
      E: 2,
      F: "TSTM 1.2.3",
      G: "TSTM 1.2.3.2",
      H: "-6.175900,106.827500",
      I: 55,
      J: "Tiang Listrik",
      K: "https://drive.example/wo-rk-2",
      L: "2 Core",
      M: "Teknisi Uji",
      N: "RK kedua area uji",
    }),
    row({ A: sheetTime("2026-06-02T08:00:00"), B: "Desa Uji", D: "TSTM", E: 1, F: "TSTM 1.2.3", G: "TSTM 1.2.3.1", H: "-6.175400,106.827100", M: "Teknisi Uji" }),
    row({ A: sheetTime("2026-06-03T08:00:00"), B: "Desa Uji", D: "TSTM", E: 2, F: "TSTM 1.2.3", M: "Teknisi Dua" }),
    row({ A: sheetTime("2026-06-04T08:00:00"), B: "Desa Uji", D: "TSTM", G: "bukan kode" }),
  ];
  const odp: Row[] = opts.odp ?? [
    row({
      B: sheetTime("2026-06-05T08:00:00"),
      C: "Desa Uji",
      D: "TSTM 1.2.3.1",
      E: 4,
      F: "TSTM 1.2.3.1.4",
      G: "-6.176000,106.827800",
      H: "pakai kabel sisa",
      I: "Tiang Sendiri",
      J: "https://drive.example/wo-odp-4, https://drive.example/wo-odp-4b",
      K: "Dropcore",
      L: "Teknisi Uji, Teknisi Tidak Dikenal",
      M: "ODP keempat",
    }),
    row({ B: sheetTime("2026-06-05T09:00:00"), C: "Desa Uji", D: "TSTM 1.2.3.1", E: 1, F: "TSTM 1.2.3.1.1", L: "Teknisi Uji" }),
    row({ B: sheetTime("2026-06-05T10:00:00"), C: "Desa Uji", D: "TSTM 1.2.3.2", E: 1, F: "TSTM 1.2.3.2.1", L: "Teknisi Uji" }),
    row({ B: sheetTime("2026-06-05T11:00:00"), C: "Desa Uji", D: "TSTM 1.2.3.1", E: 5, L: "Orang Asing" }),
    row({ B: sheetTime("2026-06-05T12:00:00"), C: "Desa Uji", D: "TSTM 1.2.3.1", E: 6, F: "TSTM 1.2.3.1.7" }),
  ];
  return workbookFrom("das-wo-uji.xlsx", {
    "Shet Wo RK": [row({ A: "OMVI NET" }), row({ A: "Work Order RK" }), [...RK_HEADER], ...rk],
    "Shet Wo ODP": [[], row({ B: "OMVI NET" }), [], row({ B: "Work Order ODP" }), [], [], [...ODP_HEADER], ...odp],
  });
}
