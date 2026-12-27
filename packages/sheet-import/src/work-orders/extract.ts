/**
 * Ekstraksi work order RK & ODP yang masih terbuka dari export DAS INPUT PELANGGAN:
 *   "Shet Wo RK"  (judul baris 3, data mulai baris 4)
 *     A Tanggal input WO · B Area · C Port Area · D Kode Area · E RK · F Kode Port · G Kode RK · H Koordinat · I Jarak ·
 *     J Penempatan · K Foto lokasi · L Tipe kabel · M PJ teknisi · N Catatan
 *   "Shet Wo ODP" (judul baris 7, data mulai baris 8)
 *     B Tanggal input WO · C Area · D Kode RK · E Port RK · F Kode ODP · G Koordinat · H Jarak · I Penempatan ·
 *     J Link foto · K Tipe kabel · L PJ teknisi · M Catatan
 *
 * WO yang sudah selesai dihapus dari sheet (deleteRow setelah validasi), jadi baris yang masih ada = WO terbuka.
 * Baris placeholder rumus ("##") dilewati. "Jadwal New" bukan sumber data: itu pembuat pesan WhatsApp dispatch
 * (sudah digantikan fitur dispatch di modul work order), jadi tidak dimigrasi.
 *
 * Fungsi ini murni (tanpa database). Pengecekan terhadap topologi di database (RK/ODP sudah dibangun, area
 * ada, teknisi dikenal) ada di apply.ts.
 */
import { buildOdpCode, buildRkCode, parseTopologyCode, type LatLng, type LocalDate, type ParsedTopologyCode } from "@omvi/core";
import { customerLocation } from "../customers/extract";
import { at, type Issues } from "../issues";
import { chooseReference, type Reference } from "../reference";
import { isBlank, length, localDate, number, text, urlList } from "../values";
import { assertHeaders, cell, columnValues, type Row, type Workbook } from "../workbook";

export const SHEET_WO_RK = "Shet Wo RK";
export const SHEET_WO_ODP = "Shet Wo ODP";

export type NodeWoType = "build_rk" | "build_odp";

interface SheetLayout {
  sheet: string;
  type: NodeWoType;
  headerRow: number;
  headers: Record<string, string>;
  cols: {
    date: string;
    area: string;
    rkCode?: string;
    rkNo?: string;
    areaCode?: string;
    areaPortCode?: string;
    rkPort?: string;
    odpCode?: string;
    location: string;
    distance: string;
    placement: string;
    photo: string;
    cable: string;
    technician: string;
    notes: string;
  };
  /** Kolom yang dicek untuk membedakan baris placeholder ("##") dari WO sungguhan. */
  keyCols: string[];
}

const LAYOUTS: SheetLayout[] = [
  {
    sheet: SHEET_WO_RK,
    type: "build_rk",
    headerRow: 3,
    headers: {
      A: "Tanggal input",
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
      N: "Catatan",
    },
    cols: {
      date: "A",
      area: "B",
      areaCode: "D",
      rkNo: "E",
      areaPortCode: "F",
      rkCode: "G",
      location: "H",
      distance: "I",
      placement: "J",
      photo: "K",
      cable: "L",
      technician: "M",
      notes: "N",
    },
    keyCols: ["A", "B", "C", "D", "E", "F", "G"],
  },
  {
    sheet: SHEET_WO_ODP,
    type: "build_odp",
    headerRow: 7,
    headers: {
      B: "Tanggal Input",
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
      M: "Catatan",
    },
    cols: {
      date: "B",
      area: "C",
      rkCode: "D",
      rkPort: "E",
      odpCode: "F",
      location: "G",
      distance: "H",
      placement: "I",
      photo: "J",
      cable: "K",
      technician: "L",
      notes: "M",
    },
    keyCols: ["B", "C", "D", "E", "F"],
  },
];

export interface PlannedNodeWo {
  type: NodeWoType;
  sheet: string;
  row: number;
  /** Alamat sel pertama baris (kunci baris di laporan). */
  at: string;
  /** Kode RK ("TSTM 1.2.3.1") atau ODP ("TSTM 1.2.3.1.2") yang akan dibangun. */
  plannedCode: string;
  areaShortCode: string;
  ponCode: string;
  rkNo: number;
  /** Kode RK induk (untuk ODP; sama dengan plannedCode untuk RK). */
  rkCode: string;
  /** Port RK 1..8 (hanya ODP). */
  rkPort: number | null;
  inputDate: LocalDate | null;
  location: LatLng | null;
  locationRaw: string | null;
  distanceM: number | null;
  placement: string | null;
  cableType: string | null;
  /** Nama PJ teknisi di sheet (dicocokkan ke pegawai ber-role Teknisi oleh apply). */
  technicianNames: string[];
  /** Catatan sheet + keterangan jarak yang bukan angka. */
  notes: string | null;
  photoUrls: string[];
}

export interface NodeWoPlan {
  workOrders: PlannedNodeWo[];
  /** Baris yang berisi WO sungguhan (bukan placeholder), termasuk yang dilewati. */
  filledRows: number;
  skippedRows: number;
  reference: Reference;
  file: string;
}

export interface NodeWoExtractOptions {
  /** Titik referensi Plus Code pendek (mis. dari VITE_MAP_CENTER). */
  reference?: LatLng | null;
  /** Nama sumber titik referensi di laporan (bawaan "VITE_MAP_CENTER"). */
  referenceLabel?: string;
}

/** Sel placeholder rumus sheet lama: "##", "#N/A", "#VALUE!". */
function isPlaceholder(v: unknown): boolean {
  return typeof v === "string" && v.trim().startsWith("#");
}

function rowIsEmpty(row: Row | undefined, keyCols: string[]): boolean {
  return keyCols.every((c) => {
    const v = cell(row, c);
    return isBlank(v) || isPlaceholder(v);
  });
}

export function extractNodeWorkOrders(das: Workbook, issues: Issues, options: NodeWoExtractOptions = {}): NodeWoPlan {
  const sheets = LAYOUTS.map((l) => {
    const rows = das.sheets.get(l.sheet);
    if (!rows) throw new Error(`Tab "${l.sheet}" tidak ada di ${das.file}`);
    assertHeaders(rows, l.headerRow, l.headers, l.sheet);
    return { layout: l, rows };
  });
  const reference = chooseReference(
    options.reference ?? null,
    sheets.flatMap(({ layout, rows }) => columnValues(rows.slice(layout.headerRow), [layout.cols.location])),
    options.referenceLabel,
  );

  const workOrders: PlannedNodeWo[] = [];
  const seen = new Map<string, string>();
  let filledRows = 0;
  let skippedRows = 0;
  for (const { layout, rows } of sheets) {
    for (let i = layout.headerRow; i < rows.length; i++) {
      const row = rows[i];
      if (rowIsEmpty(row, layout.keyCols)) continue;
      filledRows++;
      const r = i + 1;
      const planned = readRow(layout, row!, r, reference.point, issues);
      if (!planned) {
        skippedRows++;
        continue;
      }
      const dup = seen.get(`${planned.type}|${planned.plannedCode}`);
      if (dup) {
        issues.warn(planned.at, `${planned.plannedCode} juga tercatat di ${dup}; WO ganda tidak dibuat dua kali`, planned.plannedCode);
        skippedRows++;
        continue;
      }
      seen.set(`${planned.type}|${planned.plannedCode}`, planned.at);
      workOrders.push(planned);
    }
  }
  return { workOrders, filledRows, skippedRows, reference, file: das.file };
}

function readRow(layout: SheetLayout, row: Row, r: number, reference: LatLng, issues: Issues): PlannedNodeWo | null {
  const { cols } = layout;
  const where = (col: string) => at(layout.sheet, col, r);
  const rowAt = where(cols.date);

  const id = layout.type === "build_rk" ? readRkIdentity(layout, row, r, issues) : readOdpIdentity(layout, row, r, issues);
  if (!id) return null;
  const ref = id.plannedCode;

  const inputRaw = cell(row, cols.date);
  const inputDate = localDate(inputRaw);
  if (!inputDate) issues.info(rowAt, "Tanggal input WO kosong atau tidak terbaca; tanggal pembuatan WO memakai saat migrasi", ref);

  const { location, locationRaw } = customerLocation(cell(row, cols.location), { issues, reference }, where(cols.location), ref, "lokasi");

  const dist = length(cell(row, cols.distance));
  if (dist.invalid) issues.warn(where(cols.distance), "Jarak tidak wajar (negatif / terlalu jauh); dikosongkan", ref);
  const noteParts: string[] = [];
  if (dist.note) noteParts.push(`Jarak di sheet: ${dist.note}`);
  const sheetNotes = text(cell(row, cols.notes));
  if (sheetNotes) noteParts.push(sheetNotes);

  const photo = urlList(cell(row, cols.photo));
  if (photo.invalid) issues.warn(where(cols.photo), `Foto lokasi bukan tautan yang valid (${photo.invalid} bagian); tidak dimigrasi`, ref);

  const technicianNames = (text(cell(row, cols.technician)) ?? "")
    .split(/\s*(?:[,;&/\n]|\bdan\b)\s*/i)
    .map((n) => n.trim())
    .filter(Boolean);

  return {
    type: layout.type,
    sheet: layout.sheet,
    row: r,
    at: rowAt,
    ...id,
    inputDate,
    location,
    locationRaw,
    distanceM: dist.meters,
    placement: text(cell(row, cols.placement)),
    cableType: text(cell(row, cols.cable)),
    technicianNames,
    notes: noteParts.length ? noteParts.join("\n") : null,
    photoUrls: photo.urls,
  };
}

interface Identity {
  plannedCode: string;
  areaShortCode: string;
  ponCode: string;
  rkNo: number;
  rkCode: string;
  rkPort: number | null;
}

function tryParse<L extends ParsedTopologyCode["level"]>(code: string | null, level: L): Extract<ParsedTopologyCode, { level: L }> | null {
  if (!code) return null;
  try {
    const p = parseTopologyCode(code);
    return p.level === level ? (p as Extract<ParsedTopologyCode, { level: L }>) : null;
  } catch {
    return null;
  }
}

function readRkIdentity(layout: SheetLayout, row: Row, r: number, issues: Issues): Identity | null {
  const { cols } = layout;
  const where = (col: string) => at(layout.sheet, col, r);
  const rkText = text(cell(row, cols.rkCode!));
  const fromCode = tryParse(rkText, "rk");
  const areaPort = tryParse(text(cell(row, cols.areaPortCode!)), "area");
  const rkNoCell = number(cell(row, cols.rkNo!));
  const fromParts = areaPort && rkNoCell !== null && Number.isInteger(rkNoCell) ? { areaShort: areaPort.areaShort, ponCode: areaPort.ponCode, rkNo: rkNoCell } : null;

  const chosen = fromCode ? { areaShort: fromCode.areaShort, ponCode: fromCode.ponCode, rkNo: fromCode.rkNo } : fromParts;
  if (!chosen) {
    issues.warn(where(cols.rkCode!), "Kode RK tidak terbaca (butuh Kode RK, atau Kode Port + nomor RK); baris tidak diimpor");
    return null;
  }
  if (fromCode && fromParts && (fromCode.areaShort !== fromParts.areaShort || fromCode.ponCode !== fromParts.ponCode || fromCode.rkNo !== fromParts.rkNo)) {
    issues.warn(where(cols.rkCode!), "Kode RK berbeda dengan Kode Port + nomor RK di baris yang sama; baris tidak diimpor");
    return null;
  }
  let plannedCode: string;
  try {
    plannedCode = buildRkCode(chosen.areaShort, chosen.ponCode, chosen.rkNo);
  } catch (e) {
    issues.warn(where(cols.rkCode!), `${(e as Error).message}; baris tidak diimpor`);
    return null;
  }
  return { plannedCode, areaShortCode: chosen.areaShort, ponCode: chosen.ponCode, rkNo: chosen.rkNo, rkCode: plannedCode, rkPort: null };
}

function readOdpIdentity(layout: SheetLayout, row: Row, r: number, issues: Issues): Identity | null {
  const { cols } = layout;
  const where = (col: string) => at(layout.sheet, col, r);
  const fromOdp = tryParse(text(cell(row, cols.odpCode!)), "odp");
  const rk = tryParse(text(cell(row, cols.rkCode!)), "rk");
  const portCell = number(cell(row, cols.rkPort!));
  const fromParts = rk && portCell !== null && Number.isInteger(portCell) ? { areaShort: rk.areaShort, ponCode: rk.ponCode, rkNo: rk.rkNo, rkPort: portCell } : null;

  const chosen = fromOdp ? { areaShort: fromOdp.areaShort, ponCode: fromOdp.ponCode, rkNo: fromOdp.rkNo, rkPort: fromOdp.rkPort } : fromParts;
  if (!chosen) {
    issues.warn(where(cols.odpCode!), "Kode ODP tidak terbaca (butuh Kode ODP, atau Kode RK + port RK); baris tidak diimpor");
    return null;
  }
  if (fromOdp && fromParts && (fromOdp.areaShort !== fromParts.areaShort || fromOdp.ponCode !== fromParts.ponCode || fromOdp.rkNo !== fromParts.rkNo || fromOdp.rkPort !== fromParts.rkPort)) {
    issues.warn(where(cols.odpCode!), "Kode ODP berbeda dengan Kode RK + port RK di baris yang sama; baris tidak diimpor");
    return null;
  }
  try {
    const rkCode = buildRkCode(chosen.areaShort, chosen.ponCode, chosen.rkNo);
    const plannedCode = buildOdpCode(rkCode, chosen.rkPort);
    return { plannedCode, areaShortCode: chosen.areaShort, ponCode: chosen.ponCode, rkNo: chosen.rkNo, rkCode, rkPort: chosen.rkPort };
  } catch (e) {
    issues.warn(where(cols.odpCode!), `${(e as Error).message}; baris tidak diimpor`);
    return null;
  }
}
