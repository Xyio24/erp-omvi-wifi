/**
 * Ekstraksi topologi dari export spreadsheet:
 *   DAS INPUT PELANGGAN → tab "DAS AREA"                         → area + PON port
 *   DATABASE ALL        → tab "DB RK" (+ "Form Instalasi RK")    → RK, port RK, redaman
 *                       → tab "DB ODP" (+ "Form Instalasi ODP")  → ODP, port ODP, redaman, ODP terusan
 *
 * Aturan gabung: nilai di DB RK/DB ODP (sudah divalidasi super admin) diutamakan;
 * bila kosong atau tidak valid, diambil dari jawaban form instalasi teknisi.
 */
import {
  buildOdpCode,
  buildRkCode,
  DEFAULT_REFERENCE,
  distanceMeters,
  legacyOdpPortStrategy,
  normalizeAreaShortCode,
  parseCoordinate,
  parsePonCode,
  parseTopologyCode,
  type LatLng,
  type LocalDate,
} from "@omvi/core";
import { at, type Issues } from "../issues";
import { customerCode, dbm, length, localDate, number, text, url, wibInstant, yesNo } from "../values";
import { assertHeaders, cell, colIndex, getSheet, type Cell, type Row, type Workbook } from "../workbook";

export interface SourceRef {
  sheet: string;
  row: number;
}

export interface PlannedPhoto {
  kind: string;
  url: string;
}

interface PlannedNode {
  code: string;
  location: LatLng | null;
  locationRaw: string | null;
  placement: string | null;
  distanceM: number | null;
  cableType: string | null;
  cableUsedM: number | null;
  inputPowerDbm: number | null;
  /** Redaman output per port; indeks 0 = port 1. */
  portPowerDbm: (number | null)[];
  builtAt: LocalDate | null;
  /** Waktu submit form instalasi (WIB). */
  installedAt: Date | null;
  picName: string | null;
  notes: string | null;
  photos: PlannedPhoto[];
  source: SourceRef;
}

export interface PlannedArea {
  name: string;
  shortCode: string;
  ponCode: string;
  openedAt: LocalDate | null;
  /** "RK yang sudah dibangun" menurut DAS AREA (untuk cek silang). */
  builtRkCount: number | null;
  source: SourceRef;
}

export interface PlannedRk extends PlannedNode {
  areaShortCode: string;
  rkNo: number;
}

export interface PlannedOdp extends PlannedNode {
  rkCode: string;
  rkPort: number;
  /** Kode ODP induk untuk ODP terusan. */
  parentCode: string | null;
  cableNote: string | null;
  /** ID pelanggan lama per port (indeks 0 = port 1), untuk migrasi pelanggan. */
  customerCodes: (string | null)[];
}

export interface TopologyPlan {
  areas: PlannedArea[];
  rks: PlannedRk[];
  odps: PlannedOdp[];
  reference: { point: LatLng; source: string };
}

export interface ExtractOptions {
  /** Titik referensi Plus Code pendek (mis. dari VITE_MAP_CENTER). */
  reference?: LatLng | null;
}

const SHEET_AREA = "DAS AREA";
const SHEET_RK = "DB RK";
const SHEET_ODP = "DB ODP";
const SHEET_FORM_RK = "Form Instalasi RK";
const SHEET_FORM_ODP = "Form Instalasi ODP";

/** Selisih koordinat (meter) yang dilaporkan antara titik instalasi dan titik WO. */
const LOCATION_MISMATCH_M = 50;

const RK_PORT_COLS = ["V", "W", "X", "Y", "Z", "AA", "AB", "AC"];
const FORM_RK_PORT_COLS = ["H", "I", "J", "K", "L", "M", "N", "O"];
const ODP_PORT_COLS = ["S", "T", "U", "V", "W", "X", "Y", "Z"];
const FORM_ODP_PORT_COLS = ["G", "H", "I", "J", "K", "L", "M", "N"];
const ODP_CUSTOMER_COLS = ["AD", "AE", "AF", "AG", "AH", "AI", "AJ", "AK"];

export function extractTopology(das: Workbook, dbAll: Workbook, issues: Issues, options: ExtractOptions = {}): TopologyPlan {
  const areaRows = getSheet(das, SHEET_AREA);
  const rkRows = getSheet(dbAll, SHEET_RK);
  const odpRows = getSheet(dbAll, SHEET_ODP);
  const formRkRows = dbAll.sheets.get(SHEET_FORM_RK) ?? [];
  const formOdpRows = dbAll.sheets.get(SHEET_FORM_ODP) ?? [];

  checkStructure(areaRows, rkRows, odpRows, formRkRows, formOdpRows);

  const reference = chooseReference(options.reference ?? null, [
    ...columnValues(rkRows, ["I", "Q"]),
    ...columnValues(odpRows, ["G", "O"]),
    ...columnValues(formRkRows, ["C"]),
    ...columnValues(formOdpRows, ["C"]),
  ]);

  const areas = extractAreas(areaRows, issues);
  const formRk = latestByCode(formRkRows, SHEET_FORM_RK, issues);
  const formOdp = latestByCode(formOdpRows, SHEET_FORM_ODP, issues);
  const rks = extractRks(rkRows, formRk, areas, reference.point, issues);
  const odps = extractOdps(odpRows, formOdp, rks, reference.point, issues);

  crossCheck(areas, rks, odps, rkRows, formRk, formOdp, issues);
  return { areas, rks, odps, reference };
}

// ---------------------------------------------------------------------------
// Struktur kolom

function checkStructure(areaRows: Row[], rkRows: Row[], odpRows: Row[], formRkRows: Row[], formOdpRows: Row[]): void {
  assertHeaders(areaRows, 3, { A: "Nama area", B: "singkatan Area", C: "Kode Area", D: "Tgl input area", E: "RK yang sudah" }, SHEET_AREA);
  assertHeaders(rkRows, 7, { B: "Tanggal pembuatan RK", C: "Area", H: "Kode RK", I: "Kordinat", L: "Foto Lokasi", Q: "kordinat" }, SHEET_RK);
  assertHeaders(
    rkRows,
    8,
    {
      D: "Port Area",
      E: "Kode Area",
      F: "RK",
      G: "Kode Port",
      J: "Jarak",
      K: "Penempatan",
      M: "Tipe Kabel",
      N: "PJ Teknisi",
      O: "Catatan",
      P: "Kode RK",
      R: "kabel terpakai",
      S: "Foto dalam RK",
      T: "Foto RK jarak jauh",
      U: "Redaman Input",
      V: "Redaman Port 1",
      AC: "Redaman Port 8",
    },
    SHEET_RK,
  );
  assertHeaders(
    odpRows,
    7,
    {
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
      M: "Catatan",
      N: "Kode ODP",
      O: "Kordinat",
      P: "Foto ODP Tampak Dalam",
      Q: "Foto ODP Tampak Jauh",
      R: "Redaman Input",
      S: "Redaman Output Port-1",
      Z: "Redaman Output Port-8",
      AA: "Kabel Terpakai",
      AB: "ODP Terusan",
      AC: "Kode ODP Induk",
      AD: "Customer ID",
      AL: "Port Terpakai",
    },
    SHEET_ODP,
  );
  if (formRkRows.length) {
    assertHeaders(formRkRows, 1, { A: "Timestamp", B: "Kode RK", C: "Kordinat", D: "Kabel Terpakai", G: "Redaman Input", H: "Output Port 1", O: "Output Port 8" }, SHEET_FORM_RK);
  }
  if (formOdpRows.length) {
    assertHeaders(
      formOdpRows,
      1,
      { A: "Timestamp", B: "Kode ODP", C: "Kordinat", F: "Redaman Input", G: "Redaman Output Port-1", N: "Redaman Output Port-8", O: "Kabel Terpakai", P: "ODP Terusan", Q: "Kode ODP Induk" },
      SHEET_FORM_ODP,
    );
  }
}

// ---------------------------------------------------------------------------
// Area

function extractAreas(rows: Row[], issues: Issues): PlannedArea[] {
  const areas: PlannedArea[] = [];
  for (let i = 3; i < rows.length; i++) {
    const row = rows[i]!;
    const r = i + 1;
    const name = text(cell(row, "A"));
    const shortRaw = text(cell(row, "B"));
    if (!name && !shortRaw) continue;
    if (!name || !shortRaw) {
      issues.error(at(SHEET_AREA, name ? "B" : "A", r), "Nama area dan singkatan wajib diisi");
      continue;
    }
    let shortCode: string;
    let ponCode: string;
    try {
      shortCode = normalizeAreaShortCode(shortRaw);
    } catch (e) {
      issues.error(at(SHEET_AREA, "B", r), (e as Error).message, name);
      continue;
    }
    try {
      const pon = parsePonCode(text(cell(row, "C")) ?? "");
      ponCode = `${pon.shelf}.${pon.slot}.${pon.port}`;
    } catch (e) {
      issues.error(at(SHEET_AREA, "C", r), (e as Error).message, shortCode);
      continue;
    }
    const dup = areas.find((a) => a.shortCode === shortCode || a.name.toLowerCase() === name.toLowerCase() || a.ponCode === ponCode);
    if (dup) {
      issues.error(at(SHEET_AREA, "A", r), `Area ganda dengan baris ${dup.source.row} (nama, singkatan, atau kode PON sama)`, shortCode);
      continue;
    }
    areas.push({
      name,
      shortCode,
      ponCode,
      openedAt: localDate(cell(row, "D")),
      builtRkCount: number(cell(row, "E")),
      source: { sheet: SHEET_AREA, row: r },
    });
  }
  return areas;
}

// ---------------------------------------------------------------------------
// RK

function extractRks(rows: Row[], form: Map<string, FormRow>, areas: PlannedArea[], reference: LatLng, issues: Issues): PlannedRk[] {
  const rks: PlannedRk[] = [];
  for (let i = 8; i < rows.length; i++) {
    const row = rows[i]!;
    const r = i + 1;
    const code = text(cell(row, "H"));
    if (!code) continue;
    const where = (col: string) => at(SHEET_RK, col, r);

    let parsed;
    try {
      parsed = parseTopologyCode(code);
    } catch {
      issues.error(where("H"), `Kode RK tidak dikenali: "${code}"`);
      continue;
    }
    if (parsed.level !== "rk") {
      issues.error(where("H"), `"${code}" bukan kode RK`);
      continue;
    }
    const area = areas.find((a) => a.shortCode === parsed.areaShort);
    if (!area) {
      issues.error(where("H"), `Area "${parsed.areaShort}" tidak ada di DAS AREA`, code);
      continue;
    }
    const expected = buildRkCode(area.shortCode, area.ponCode, parsed.rkNo);
    if (expected !== code) {
      issues.error(where("H"), `Kode RK "${code}" tidak cocok dengan kode area (${expected})`, code);
      continue;
    }
    const rkNoCell = number(cell(row, "F"));
    if (rkNoCell !== null && rkNoCell !== parsed.rkNo) issues.warn(where("F"), `Kolom RK berisi ${rkNoCell}, kode menunjukkan RK ${parsed.rkNo}`, code);
    if (rks.some((x) => x.code === code)) {
      issues.error(where("H"), "Kode RK ganda", code);
      continue;
    }
    const installCode = text(cell(row, "P"));
    if (installCode && installCode !== code) issues.warn(where("P"), `Kode RK di bagian instalasi "${installCode}" berbeda dengan "${code}"`, code);

    const f = form.get(code);
    const fw = (col: string) => (f ? at(SHEET_FORM_RK, col, f.row) : "");
    const location = pickLocation(
      [
        { raw: cell(row, "Q"), where: where("Q"), label: "instalasi" },
        { raw: f ? cell(f.cells, "C") : null, where: fw("C"), label: "form instalasi" },
        { raw: cell(row, "I"), where: where("I"), label: "WO" },
      ],
      reference,
      issues,
      code,
    );
    const ports = RK_PORT_COLS.map((col, p) =>
      preferPower(cell(row, col), where(col), f ? cell(f.cells, FORM_RK_PORT_COLS[p]!) : null, fw(FORM_RK_PORT_COLS[p]!), issues, code),
    );

    rks.push({
      code,
      areaShortCode: area.shortCode,
      rkNo: parsed.rkNo,
      ...location,
      placement: text(cell(row, "K")),
      distanceM: lengthMeters(cell(row, "J"), where("J"), issues, code, "Jarak"),
      cableType: text(cell(row, "M")),
      cableUsedM: preferLength(cell(row, "R"), where("R"), f ? cell(f.cells, "D") : null, fw("D"), issues, code).meters,
      inputPowerDbm: preferPower(cell(row, "U"), where("U"), f ? cell(f.cells, "G") : null, fw("G"), issues, code),
      portPowerDbm: ports,
      builtAt: (f ? localDate(cell(f.cells, "A")) : null) ?? localDate(cell(row, "B")),
      installedAt: f ? wibInstant(cell(f.cells, "A")) : null,
      picName: text(cell(row, "N")),
      notes: text(cell(row, "O")),
      photos: photos([
        ["wo_location", cell(row, "L")],
        ["install_inside", cell(row, "S") ?? (f ? cell(f.cells, "E") : null)],
        ["install_far", cell(row, "T") ?? (f ? cell(f.cells, "F") : null)],
      ]),
      source: { sheet: SHEET_RK, row: r },
    });
  }
  return rks;
}

// ---------------------------------------------------------------------------
// ODP

function extractOdps(rows: Row[], form: Map<string, FormRow>, rks: PlannedRk[], reference: LatLng, issues: Issues): PlannedOdp[] {
  const odps: PlannedOdp[] = [];
  const seenCustomers = new Map<string, string>();

  for (let i = 8; i < rows.length; i++) {
    const row = rows[i]!;
    const r = i + 1;
    const code = text(cell(row, "F"));
    if (!code) continue;
    const where = (col: string) => at(SHEET_ODP, col, r);

    let parsed;
    try {
      parsed = parseTopologyCode(code);
    } catch {
      issues.error(where("F"), `Kode ODP tidak dikenali: "${code}"`);
      continue;
    }
    if (parsed.level !== "odp") {
      issues.error(where("F"), `"${code}" bukan kode ODP`);
      continue;
    }
    const rkCode = text(cell(row, "D")) ?? "";
    const rk = rks.find((x) => x.code === rkCode);
    if (!rk) {
      issues.error(where("D"), `RK "${rkCode}" tidak ada di DB RK`, code);
      continue;
    }
    const rkPort = number(cell(row, "E")) ?? parsed.rkPort;
    let expected: string;
    try {
      expected = buildOdpCode(rk.code, rkPort);
    } catch (e) {
      issues.error(where("E"), (e as Error).message, code);
      continue;
    }
    if (expected !== code) {
      issues.error(where("F"), `Kode ODP "${code}" tidak cocok dengan RK ${rk.code} port ${rkPort} (${expected})`, code);
      continue;
    }
    if (odps.some((x) => x.code === code)) {
      issues.error(where("F"), "Kode ODP ganda", code);
      continue;
    }
    const installCode = text(cell(row, "N"));
    if (installCode && installCode !== code) issues.warn(where("N"), `Kode ODP di bagian instalasi "${installCode}" berbeda dengan "${code}"`, code);

    const f = form.get(code);
    const fw = (col: string) => (f ? at(SHEET_FORM_ODP, col, f.row) : "");
    const location = pickLocation(
      [
        { raw: cell(row, "O"), where: where("O"), label: "instalasi" },
        { raw: f ? cell(f.cells, "C") : null, where: fw("C"), label: "form instalasi" },
        { raw: cell(row, "G"), where: where("G"), label: "WO" },
      ],
      reference,
      issues,
      code,
    );
    const ports = ODP_PORT_COLS.map((col, p) =>
      preferPower(cell(row, col), where(col), f ? cell(f.cells, FORM_ODP_PORT_COLS[p]!) : null, fw(FORM_ODP_PORT_COLS[p]!), issues, code),
    );
    const cable = preferLength(cell(row, "AA"), where("AA"), f ? cell(f.cells, "O") : null, fw("O"), issues, code);

    // ODP terusan: induknya ODP lain, bukan langsung dari port RK
    const terusan = yesNo(cell(row, "AB")) ?? (f ? yesNo(cell(f.cells, "P")) : null);
    const indukText = text(cell(row, "AC")) ?? (f ? text(cell(f.cells, "Q")) : null);
    let parentCode: string | null = null;
    const notes = [text(cell(row, "M"))];
    if (terusan) {
      if (!indukText) issues.error(where("AC"), "ODP terusan tanpa kode ODP induk", code);
      else if (indukText === code) issues.error(where("AC"), "ODP induk tidak boleh dirinya sendiri", code);
      else parentCode = indukText;
    } else if (indukText && indukText.toLowerCase() !== "induk") {
      notes.push(`Keterangan feed: ${indukText}`);
    }

    const customerCodes = ODP_CUSTOMER_COLS.map((col, p) => {
      const raw = cell(row, col);
      const id = customerCode(raw);
      if (raw !== null && text(raw) !== null && !id) issues.warn(where(col), `ID pelanggan "${text(raw)}" bukan angka, diabaikan`, code);
      if (!id) return null;
      const generated = legacyOdpPortStrategy.generate({ odpCode: code, odpPort: p + 1 });
      if (id !== generated) issues.warn(where(col), `ID ${id} di port ${p + 1} tidak sesuai pola skema lama (${generated})`, code);
      const other = seenCustomers.get(id);
      if (other) issues.error(where(col), `ID pelanggan ${id} juga tercatat di ${other}`, code);
      seenCustomers.set(id, `${code} port ${p + 1}`);
      return id;
    });
    const usedCount = number(cell(row, "AL"));
    const filled = customerCodes.filter(Boolean).length;
    if (usedCount !== null && usedCount !== filled) {
      issues.warn(where("AL"), `"Port Terpakai" = ${usedCount}, tetapi ada ${filled} ID pelanggan di port`, code);
    }

    odps.push({
      code,
      rkCode: rk.code,
      rkPort,
      parentCode,
      ...location,
      placement: text(cell(row, "I")),
      distanceM: lengthMeters(cell(row, "H"), where("H"), issues, code, "Jarak"),
      cableType: text(cell(row, "K")),
      cableUsedM: cable.meters,
      cableNote: cable.note,
      inputPowerDbm: preferPower(cell(row, "R"), where("R"), f ? cell(f.cells, "F") : null, fw("F"), issues, code),
      portPowerDbm: ports,
      builtAt: (f ? localDate(cell(f.cells, "A")) : null) ?? localDate(cell(row, "B")),
      installedAt: f ? wibInstant(cell(f.cells, "A")) : null,
      picName: text(cell(row, "L")),
      notes: notes.filter(Boolean).join("\n") || null,
      photos: photos([
        ["wo_location", cell(row, "J")],
        ["install_inside", cell(row, "P") ?? (f ? cell(f.cells, "D") : null)],
        ["install_far", cell(row, "Q") ?? (f ? cell(f.cells, "E") : null)],
      ]),
      customerCodes,
      source: { sheet: SHEET_ODP, row: r },
    });
  }

  for (const odp of odps) {
    if (odp.parentCode && !odps.some((o) => o.code === odp.parentCode)) {
      issues.error(at(SHEET_ODP, "AC", odp.source.row), `ODP induk "${odp.parentCode}" tidak ada di DB ODP`, odp.code);
      odp.parentCode = null;
    }
  }
  return odps;
}

// ---------------------------------------------------------------------------
// Cek silang antar sheet

function crossCheck(
  areas: PlannedArea[],
  rks: PlannedRk[],
  odps: PlannedOdp[],
  rkRows: Row[],
  formRk: Map<string, FormRow>,
  formOdp: Map<string, FormRow>,
  issues: Issues,
): void {
  for (const area of areas) {
    const count = rks.filter((r) => r.areaShortCode === area.shortCode).length;
    if (area.builtRkCount !== null && area.builtRkCount !== count) {
      issues.warn(at(SHEET_AREA, "E", area.source.row), `DAS AREA mencatat ${area.builtRkCount} RK, DB RK berisi ${count}`, area.shortCode);
    }
  }
  for (const rk of rks) {
    const used = number(cell(rkRows[rk.source.row - 1], "AD"));
    const count = odps.filter((o) => o.rkCode === rk.code).length;
    if (used !== null && used !== count) {
      issues.warn(at(SHEET_RK, "AD", rk.source.row), `"Total Port Terpakai" = ${used}, DB ODP berisi ${count} ODP untuk RK ini`, rk.code);
    }
  }
  for (const [code, f] of formRk) {
    if (!rks.some((r) => r.code === code)) issues.warn(at(SHEET_FORM_RK, "B", f.row), "Ada di form instalasi tapi belum divalidasi ke DB RK; tidak dimigrasi", code);
  }
  for (const [code, f] of formOdp) {
    if (!odps.some((o) => o.code === code)) issues.warn(at(SHEET_FORM_ODP, "B", f.row), "Ada di form instalasi tapi belum divalidasi ke DB ODP; tidak dimigrasi", code);
  }
}

// ---------------------------------------------------------------------------
// Helper

interface FormRow {
  row: number;
  cells: Row;
}

/** Jawaban form terbaru per kode (form bisa diisi ulang). */
function latestByCode(rows: Row[], sheet: string, issues: Issues): Map<string, FormRow> {
  const map = new Map<string, FormRow>();
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i]!;
    const code = text(cell(cells, "B"));
    if (!code) continue;
    const prev = map.get(code);
    if (prev) {
      const newer = timeOf(cell(cells, "A")) >= timeOf(cell(prev.cells, "A"));
      issues.info(at(sheet, "B", i + 1), `Form diisi lebih dari sekali; dipakai jawaban ${newer ? "baris ini" : `baris ${prev.row}`}`, code);
      if (!newer) continue;
    }
    map.set(code, { row: i + 1, cells });
  }
  return map;
}

function timeOf(value: Cell): number {
  return value instanceof Date ? value.getTime() : 0;
}

function columnValues(rows: Row[], cols: string[]): Cell[] {
  const idx = cols.map(colIndex);
  return rows.flatMap((row) => idx.map((i) => row[i] ?? null));
}

/**
 * Titik referensi untuk Plus Code pendek: konfigurasi (VITE_MAP_CENTER), atau rata-rata
 * koordinat desimal di data itu sendiri, atau titik bawaan.
 */
function chooseReference(configured: LatLng | null, rawCoords: Cell[]): TopologyPlan["reference"] {
  if (configured) return { point: configured, source: "VITE_MAP_CENTER" };
  const points = rawCoords
    .map((c) => parseCoordinate(text(c)))
    .filter((p): p is NonNullable<typeof p> => p !== null && p.source === "decimal" && p.inIndonesia);
  if (points.length) {
    const lat = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const lng = points.reduce((s, p) => s + p.lng, 0) / points.length;
    return { point: { lat, lng }, source: `rata-rata ${points.length} koordinat desimal di data` };
  }
  return { point: DEFAULT_REFERENCE, source: "titik bawaan" };
}

interface LocationCandidate {
  raw: Cell;
  where: string;
  label: string;
}

/** Pilih koordinat valid pertama (instalasi → form → WO) dan laporkan selisih besar. */
function pickLocation(
  candidates: LocationCandidate[],
  reference: LatLng,
  issues: Issues,
  ref: string,
): { location: LatLng | null; locationRaw: string | null } {
  let chosen: { point: LatLng; raw: string; label: string } | null = null;
  const seen = new Set<string>();
  for (const c of candidates) {
    const raw = text(c.raw);
    // DB & form sering berisi teks yang sama: cukup diperiksa sekali
    if (!raw || !c.where || seen.has(raw)) continue;
    seen.add(raw);
    const p = parseCoordinate(raw, reference);
    if (!p) {
      issues.warn(c.where, `Koordinat ${c.label} "${raw}" tidak bisa dibaca`, ref);
      continue;
    }
    if (!p.inIndonesia) {
      issues.warn(c.where, `Koordinat ${c.label} "${raw}" di luar Indonesia, diabaikan`, ref);
      continue;
    }
    const point = { lat: p.lat, lng: p.lng };
    if (p.source === "pluscode") issues.info(c.where, `Plus Code "${raw}" dibaca sebagai ${point.lat.toFixed(6)},${point.lng.toFixed(6)}`, ref);
    if (!chosen) {
      chosen = { point, raw, label: c.label };
    } else {
      const d = distanceMeters(chosen.point, point);
      if (d > LOCATION_MISMATCH_M) {
        issues.warn(c.where, `Koordinat ${c.label} berjarak ${Math.round(d)} m dari koordinat ${chosen.label}; dipakai koordinat ${chosen.label}`, ref);
      }
    }
  }
  if (!chosen) issues.warn(candidates[0]?.where ?? "", "Tidak ada koordinat yang valid", ref);
  return { location: chosen?.point ?? null, locationRaw: chosen?.raw ?? null };
}

/** Redaman dari DB, atau dari form bila DB kosong/tidak valid. */
function preferPower(dbValue: Cell, dbWhere: string, formValue: Cell, formWhere: string, issues: Issues, ref: string): number | null {
  const fromDb = dbm(dbValue, issues, dbWhere, ref);
  if (fromDb !== null) return fromDb;
  if (!formWhere) return null;
  const fromForm = dbm(formValue, issues, formWhere, ref);
  if (fromForm !== null && text(dbValue) !== null) issues.info(dbWhere, `Dipakai nilai form instalasi ${fromForm} dBm`, ref);
  return fromForm;
}

/** Panjang kabel dari DB, atau dari form bila DB kosong/tidak valid. */
function preferLength(dbValue: Cell, dbWhere: string, formValue: Cell, formWhere: string, issues: Issues, ref: string) {
  const fromDb = length(dbValue);
  if (fromDb.invalid) issues.warn(dbWhere, `Kabel terpakai "${text(dbValue)}" tidak wajar`, ref);
  if (fromDb.meters !== null || fromDb.note !== null) return fromDb;
  if (!formWhere) return fromDb;
  const fromForm = length(formValue);
  if (fromForm.invalid) issues.warn(formWhere, `Kabel terpakai "${text(formValue)}" tidak wajar`, ref);
  if (fromForm.meters !== null && fromDb.invalid) issues.info(dbWhere, `Dipakai nilai form instalasi ${fromForm.meters} m`, ref);
  return fromForm;
}

function lengthMeters(value: Cell, where: string, issues: Issues, ref: string, label: string): number | null {
  const v = length(value);
  if (v.invalid) issues.warn(where, `${label} "${text(value)}" tidak wajar, dikosongkan`, ref);
  if (v.note) issues.warn(where, `${label} "${v.note}" bukan angka, dikosongkan`, ref);
  return v.meters;
}

function photos(entries: [kind: string, value: Cell][]): PlannedPhoto[] {
  const out: PlannedPhoto[] = [];
  for (const [kind, value] of entries) {
    const u = url(value);
    if (u && !out.some((p) => p.url === u)) out.push({ kind, url: u });
  }
  return out;
}
