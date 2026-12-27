/**
 * Generator berkas .xlsx "jahat" untuk menguji penolakan di parseWorkbookBytes dan unggahan API. Semua isinya
 * sintetis. Setiap kasus menyebut kode galat yang diharapkan. Zip ditulis tangan (metode simpan tanpa kompresi atau
 * deflate dari fflate) supaya nama ganda dan ukuran palsu bisa dibuat.
 */
import { deflateSync, zipSync } from "fflate";

export type HostileExpect = "file_too_large" | "not_xlsx" | "bad_zip" | "zip_suspicious" | "sheet_limits" | "macro_not_allowed";

export interface HostileCase {
  name: string;
  bytes: Uint8Array;
  expect: HostileExpect;
}

const enc = new TextEncoder();
const bytesOf = (s: string): Uint8Array => enc.encode(s);

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Uji" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;

const SHEET_HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
const SHEET_TAIL = `</sheetData></worksheet>`;

/** Lembar kerja satu tab "Uji" dengan isi <sheetData> yang diberikan apa adanya. */
export function sheetXml(body: string): string {
  return SHEET_HEAD + body + SHEET_TAIL;
}

/** Berkas xlsx minimal; `extra` menambah atau menimpa bagian zip. */
export function minimalXlsx(sheetBody: string, extra: Record<string, string | Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": bytesOf(CONTENT_TYPES),
    "_rels/.rels": bytesOf(ROOT_RELS),
    "xl/workbook.xml": bytesOf(WORKBOOK),
    "xl/_rels/workbook.xml.rels": bytesOf(WORKBOOK_RELS),
    "xl/worksheets/sheet1.xml": bytesOf(sheetXml(sheetBody)),
  };
  for (const [k, v] of Object.entries(extra)) files[k] = typeof v === "string" ? bytesOf(v) : v;
  return zipSync(files, { level: 6 });
}

// ---------------------------------------------------------------------------
// Penulis zip tulis tangan (metode simpan atau deflate), mengizinkan nama ganda dan ukuran palsu.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface RawEntry {
  name: string;
  data: Uint8Array;
  /** Bawaan "store" (tanpa kompresi); "deflate" memakai deflate mentah. */
  method?: "store" | "deflate";
  /** Ukuran asli yang DIKLAIM di direktori pusat (untuk menguji klaim palsu). */
  claimedSize?: number;
}

/** Tulis arsip zip dari daftar entri apa adanya (nama ganda diizinkan). */
export function rawZip(entries: readonly RawEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
  const cat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  };
  for (const e of entries) {
    const name = bytesOf(e.name);
    const method = e.method === "deflate" ? 8 : 0;
    const body = method === 8 ? deflateSync(e.data) : e.data;
    const crc = crc32(e.data);
    const original = e.claimedSize ?? e.data.length;
    const local = cat(u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0x21), u32(crc), u32(body.length), u32(original), u16(name.length), u16(0), name, body);
    chunks.push(local);
    central.push(cat(u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0x21), u32(crc), u32(body.length), u32(original), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name));
    offset += local.length;
  }
  const centralBytes = cat(...central);
  const end = cat(u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(centralBytes.length), u32(offset), u16(0));
  return cat(...chunks, centralBytes, end);
}

/** Bagian standar sebuah xlsx minimal sebagai entri mentah. */
function baseEntries(sheetBody = '<row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row>'): RawEntry[] {
  return [
    { name: "[Content_Types].xml", data: bytesOf(CONTENT_TYPES) },
    { name: "_rels/.rels", data: bytesOf(ROOT_RELS) },
    { name: "xl/workbook.xml", data: bytesOf(WORKBOOK) },
    { name: "xl/_rels/workbook.xml.rels", data: bytesOf(WORKBOOK_RELS) },
    { name: "xl/worksheets/sheet1.xml", data: bytesOf(sheetXml(sheetBody)) },
  ];
}

const cell = (ref: string) => `<c r="${ref}" t="inlineStr"><is><t>x</t></is></c>`;

/** Kumpulan kasus jahat yang HARUS ditolak. */
export function hostileCases(): HostileCase[] {
  const cases: HostileCase[] = [];
  const add = (name: string, bytes: Uint8Array, expect: HostileExpect) => cases.push({ name, bytes, expect });

  // Bukan xlsx
  add("nol byte", new Uint8Array(0), "not_xlsx");
  add("teks biasa", bytesOf("bukan berkas xlsx"), "not_xlsx");
  add("header OLE (xls lama)", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), "not_xlsx");
  add("zip tanpa Content_Types", zipSync({ "a.txt": bytesOf("x") }), "not_xlsx");
  add("zip rusak", (() => {
    const ok = minimalXlsx(cell("A1"));
    return ok.subarray(0, Math.floor(ok.length / 2));
  })(), "bad_zip");

  // Nama entri
  add("entri ../ keluar folder", rawZip([...baseEntries(), { name: "../x.xml", data: bytesOf("<a/>") }]), "zip_suspicious");
  add("entri garis miring balik", rawZip([...baseEntries(), { name: "xl\\evil.xml", data: bytesOf("<a/>") }]), "zip_suspicious");
  add("entri mutlak", rawZip([...baseEntries(), { name: "/etc/x.xml", data: bytesOf("<a/>") }]), "zip_suspicious");
  add("entri nama ganda", rawZip([...baseEntries(), { name: "xl/worksheets/sheet1.xml", data: bytesOf(sheetXml(cell("A1"))) }]), "zip_suspicious");
  add("301 entri", zipSync(Object.fromEntries([...baseEntries(), ...Array.from({ length: 296 }, (_, i) => ({ name: `xl/extra/${i}.txt`, data: bytesOf("x") }))].map((e) => [e.name, e.data]))), "zip_suspicious");

  // Makro dan objek tertanam
  add("vbaProject.bin", minimalXlsx(cell("A1"), { "xl/vbaProject.bin": new Uint8Array([1, 2, 3]) }), "macro_not_allowed");
  add("objek tertanam", minimalXlsx(cell("A1"), { "xl/embeddings/oleObject1.bin": new Uint8Array([1]) }), "macro_not_allowed");
  add("tipe konten bermakro", minimalXlsx(cell("A1"), { "[Content_Types].xml": CONTENT_TYPES.replace("sheet.main+xml", "sheet.macroEnabled.main+xml") }), "macro_not_allowed");

  // Ukuran dan rasio
  add("rasio kompresi tidak wajar", rawZip([...baseEntries(), { name: "xl/media/nol.txt", data: new Uint8Array(3 * 1024 * 1024), method: "deflate" }]), "zip_suspicious");
  add("entri terlalu besar", rawZip([...baseEntries(), { name: "xl/media/besar.txt", data: new Uint8Array(1), claimedSize: 20 * 1024 * 1024 }]), "zip_suspicious");
  add("total terlalu besar", rawZip([...baseEntries(), ...[1, 2, 3].map((i) => ({ name: `xl/media/b${i}.txt`, data: new Uint8Array(1), claimedSize: 14 * 1024 * 1024 }))]), "zip_suspicious");

  // XML berbahaya
  add("DOCTYPE", minimalXlsx(cell("A1"), { "xl/sharedStrings.xml": '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><sst/>' }), "zip_suspicious");
  add("ENTITY di lembar", rawZip(baseEntries("<!ENTITY a 'b'>" + cell("A1"))), "zip_suspicious");
  add("XML UTF-16", minimalXlsx(cell("A1"), { "xl/styles.xml": new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x61, 0x00, 0x2f, 0x00, 0x3e, 0x00]) }), "zip_suspicious");

  // Tag row/c tidak kanonik atau di luar batas (tata bahasa ketat)
  const row = (inner: string, r = "1") => `<row r="${r}">${inner}</row>`;
  add("awalan namespace pada row", minimalXlsx(`<x:row x:r="1"><x:c r="A1"/></x:row>`), "zip_suspicious");
  add("awalan namespace pada c", minimalXlsx(row(`<x:c r="ZZZZZZ1"/>`)), "zip_suspicious");
  // Kelonggaran <xdr:row> hanya untuk xl/drawings; bagian lain dan awalan pada c tetap ditolak
  add("awalan namespace pada row di bagian selain gambar", minimalXlsx(cell("A1"), { "xl/theme/theme1.xml": `<a:theme><a:row/></a:theme>` }), "zip_suspicious");
  add("awalan namespace pada c di gambar", minimalXlsx(cell("A1"), { "xl/drawings/drawing1.xml": `<xdr:wsDr><xdr:c r="ZZZZZZ1"/></xdr:wsDr>` }), "zip_suspicious");
  add("awalan namespace pada row di folder gambar bersarang", minimalXlsx(cell("A1"), { "xl/drawings/x/drawing1.xml": `<xdr:wsDr><xdr:row>1</xdr:row></xdr:wsDr>` }), "zip_suspicious");
  add("kutip tunggal pada r", minimalXlsx(`<row r='1'><c r='A1'/></row>`), "zip_suspicious");
  add("entitas pada r", minimalXlsx(`<row r="1"><c r="A&#49;"/></row>`), "zip_suspicious");
  add("entitas pada nomor baris", minimalXlsx(`<row r="&#57;999999"/>`), "zip_suspicious");
  add("atribut r ganda", minimalXlsx(`<row r="1"><c r="A1" r="ZZZ999"/></row>`), "zip_suspicious");
  add("tag row dengan spasi aneh", minimalXlsx(`<row\u00a0r="1"/>`), "zip_suspicious");
  add("r = Infinity", minimalXlsx(row(`<c r="Infinity"/>`)), "sheet_limits");
  add("r = 1e300", minimalXlsx(`<row r="1e300"/>`), "sheet_limits");
  add("kolom ZZZZZZ", minimalXlsx(row(`<c r="ZZZZZZ1"/>`)), "sheet_limits");
  add("kolom di atas batas (CW1 = 101)", minimalXlsx(row(`<c r="CW1"/>`)), "sheet_limits");
  add("alamat sel A0", minimalXlsx(row(`<c r="A0"/>`)), "sheet_limits");
  add("baris di atas batas", minimalXlsx(`<row r="5001"/>`), "sheet_limits");
  add("700 ribu tag row", minimalXlsx(Array.from({ length: 700_000 }, (_, i) => `<row r="${(i % 5000) + 1}"/>`).join("")), "sheet_limits");
  add("200.001 shared string", minimalXlsx(cell("A1"), { "xl/sharedStrings.xml": `<?xml version="1.0"?><sst>${Array.from({ length: 200_001 }, (_, i) => `<si><t>${i}</t></si>`).join("")}</sst>` }), "sheet_limits");
  add("terlalu banyak sel", minimalXlsx(Array.from({ length: 5000 }, (_, r) => row(Array.from({ length: 41 }, (_, c) => `<c r="${colName(c)}${r + 1}"/>`).join(""), String(r + 1))).join("")), "sheet_limits");

  return cases;
}

/** 0 -> A, 25 -> Z, 26 -> AA. */
function colName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Berkas tepat di atas batas ukuran (5 MiB + 1 byte). */
export function oversizedFile(limit = 5 * 1024 * 1024): Uint8Array {
  const out = new Uint8Array(limit + 1);
  out.set([0x50, 0x4b, 0x03, 0x04]);
  return out;
}
