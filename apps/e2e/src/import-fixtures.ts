/**
 * Berkas .xlsx sintetis untuk spec menu Impor Data. SEMUA isinya fiktif (fixture @omvi/sheet-import/testing: area "Desa Uji",
 * koordinat sekitar Monas, nama "Teknisi Uji"); tidak ada data spreadsheet asli di repo ini.
 *
 * Database E2E sudah punya area "TSTM" (fixture lain) yang terhubung ke PON lain, dan spec ini menyimpan area baru ke
 * database yang sama setiap dijalankan. Maka tiap pemanggilan `newImportTag()` membuat singkatan area, nama area dan kode
 * PON yang baru (acak), supaya spec bisa diulang tanpa mereset database.
 */
import { randomInt } from "node:crypto";
import { customerWorkbooks, sheetsToXlsx, workbookToXlsx } from "../../../packages/sheet-import/src/testing";
import type { Cell, Workbook } from "../../../packages/sheet-import/src/workbook";

/** Identitas unik satu putaran spec: ditulis ke fixture dan dipakai spec untuk memeriksa database. */
export interface ImportTag {
  /** Singkatan area (huruf besar), mis. "XQRD". */
  short: string;
  /** Kode PON "a.b.c". */
  pon: string;
  /** Nama area (unik di database). */
  areaName: string;
}

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

export function newImportTag(): ImportTag {
  const short = "X" + Array.from({ length: 3 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  return { short, pon: `7.${randomInt(10, 90)}.${randomInt(10, 90)}`, areaName: `Desa Uji ${short}` };
}

const TSTM = /tstm/gi;
const FIXTURE_PON = /1\.2\.3/g;

function retagCell(c: Cell, tag: ImportTag): Cell {
  if (typeof c !== "string") return c;
  if (c === "Desa Uji") return tag.areaName;
  return c.replace(TSTM, (m) => (m === m.toLowerCase() ? tag.short.toLowerCase() : tag.short)).replace(FIXTURE_PON, tag.pon);
}

/** Salinan workbook dengan singkatan area, nama area dan kode PON yang tidak bentrok dengan fixture E2E. */
export function retag(book: Workbook, tag: ImportTag): Workbook {
  return { file: book.file, sheets: new Map([...book.sheets].map(([name, rows]) => [name, rows.map((r) => r.map((c) => retagCell(c, tag)))])) };
}

export interface FixtureXlsx {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const file = (name: string, bytes: Uint8Array): FixtureXlsx => ({ name, mimeType: XLSX, buffer: Buffer.from(bytes) });

/** Tanggal acuan fixture (hari ini menurut fixture; dipakai sebagai "Tanggal acuan" saat membandingkan). */
export const IMPORT_FIXTURE_TODAY = "2026-06-15";

/** Dua berkas yang dibutuhkan langkah Topologi: DAS INPUT PELANGGAN (DAS AREA) dan DATABASE ALL (DB RK, DB ODP). */
export function topologyFiles(tag: ImportTag): [FixtureXlsx, FixtureXlsx] {
  const { das, dbAll } = customerWorkbooks();
  return [file("contoh-das.xlsx", workbookToXlsx(retag(das, tag))), file("contoh-database-all.xlsx", workbookToXlsx(retag(dbAll, tag)))];
}

/** Berkas .xlsx yang sah tetapi tanpa satu pun tab yang dipakai impor. */
export function unrecognizedFile(): FixtureXlsx {
  return file("catatan-bebas.xlsx", sheetsToXlsx([{ name: "Sheet1", rows: [["Judul", "Nilai"], ["a", 1]] }]));
}

/** Berkas yang bukan .xlsx. */
export function notSpreadsheet(): FixtureXlsx {
  return { name: "catatan.txt", mimeType: "text/plain", buffer: Buffer.from("ini bukan spreadsheet") };
}

/** Berkas berekstensi .xlsx tetapi isinya bukan zip (ditolak server, bukan di sisi klien). */
export function fakeXlsx(): FixtureXlsx {
  return { name: "rusak.xlsx", mimeType: XLSX, buffer: Buffer.from("PK bukan zip yang utuh") };
}
