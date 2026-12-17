/**
 * Ekstraksi inventaris dari export STOCK BARANG:
 *   "Bank"              → model ONT: Model (B), Prefix (C), Last Number (D) = counter kode aset
 *   "Stock Barang"      → master barang + saldo awal (Jumlah); Status/Keterangan disimpan sebagai catatan
 *   "MASTER DB ONT"     → ONT per SN: kode aset (ID), model, superadmin, status Stock/Keluar, tanggal, QC
 *   "INPUT DATA ONT"    → jawaban form input ONT: melengkapi MASTER (SN sama), atau ONT yang belum ada di MASTER
 *   "Log Barang Keluar" → form pengeluaran barang (satu isian): baris barang -> stok keluar
 *   "RAB Pengadaan"     → RAB -> purchase request (draft) + baris
 *   "Stock ONT | View"  → hanya tampilan MASTER, tidak dibaca
 *
 * SN ONT dinormalisasi (huruf besar, tanpa "SN:" & spasi) dan menjadi kunci dedupe. Kredensial superadmin
 * hanya dibawa di memori untuk dienkripsi oleh apply: TIDAK PERNAH dicetak atau ditulis ke laporan.
 *
 * Fungsi ini murni (tanpa database).
 */
import { normalizeGponSn, parseAssetCode, type LocalDate } from "@omvi/core";
import { parseAmount } from "../amounts";
import { at, type Issues } from "../issues";
import { modelKey } from "../ont-models";
import { parseSheetDate, sheetInstant } from "../sheet-dates";
import { customerCode, gponSn, number, text } from "../values";
import { assertHeaders, cell, getSheet, headerText, type Row, type Workbook } from "../workbook";

export const SHEET_BANK = "Bank";
export const SHEET_ITEMS = "Stock Barang";
export const SHEET_MASTER_ONT = "MASTER DB ONT";
export const SHEET_INPUT_ONT = "INPUT DATA ONT";
export const SHEET_ISSUE = "Log Barang Keluar";
export const SHEET_RAB = "RAB Pengadaan";

export type OnuStatus = "stock" | "installed" | "faulty" | "returned" | "lost";

const STATUS_MAP: Record<string, OnuStatus> = {
  stock: "stock",
  stok: "stock",
  ready: "stock",
  gudang: "stock",
  keluar: "installed",
  terpasang: "installed",
  pasang: "installed",
  rusak: "faulty",
  faulty: "faulty",
  retur: "returned",
  return: "returned",
  kembali: "returned",
  hilang: "lost",
  lost: "lost",
};

export interface PlannedModel {
  name: string;
  prefix: string;
  lastNumber: number;
  /** Kategori model menurut MASTER DB ONT (mis. "ZTE Dual-Band"). */
  category: string | null;
  where: string;
}

export interface PlannedItem {
  name: string;
  brand: string | null;
  sku: string | null;
  category: string;
  unit: string;
  /** Saldo awal (kolom Jumlah); null = tidak diisi di sheet. */
  qty: number | null;
  notes: string | null;
  row: number;
  where: string;
}

export interface OntCredentials {
  user: string | null;
  pass: string | null;
}

export interface PlannedOnt {
  sn: string;
  /** false bila SN tidak berbentuk GPON SN (tetap dimigrasi dengan catatan). */
  snValid: boolean;
  /** Kode aset dari MASTER DB ONT; null = belum tercatat (apply memakai kode sementara MIG-<SN>). */
  assetCode: string | null;
  modelText: string | null;
  category: string | null;
  status: OnuStatus;
  statusText: string | null;
  receivedAt: LocalDate | null;
  issuedAt: LocalDate | null;
  qcLabel: string | null;
  notes: string | null;
  /** Rahasia: hanya untuk dienkripsi. */
  superadmin: OntCredentials;
  sheet: string;
  row: number;
  /** Sel SN. */
  where: string;
}

export interface IssueLine {
  label: string | null;
  itemName: string;
  qty: number;
  where: string;
}

export interface PlannedIssue {
  date: LocalDate | null;
  movedAt: Date | null;
  dateWhere: string;
  technician: string | null;
  /** Nama pelanggan di form (data pribadi: hanya untuk dicocokkan, tidak dilaporkan). */
  customerName: string | null;
  customerCode: string | null;
  customerWhere: string;
  lines: IssueLine[];
  onts: { model: string | null; assetCode: string | null; where: string }[];
}

export interface RabLine {
  name: string;
  category: string | null;
  brand: string | null;
  qty: number;
  unit: string | null;
  unitPrice: number;
  total: number | null;
  /** Teks kolom Link Pembelian (judul produk); disimpan sebagai catatan, tidak pernah dibuka. */
  linkText: string | null;
  link: string | null;
  notes: string | null;
  row: number;
  where: string;
}

export interface PlannedRab {
  lines: RabLine[];
  /** Total di baris terakhir (kolom Harga Total tanpa nama barang). */
  sheetTotal: number | null;
  totalWhere: string | null;
}

export interface StockPlan {
  models: PlannedModel[];
  items: PlannedItem[];
  onts: PlannedOnt[];
  issue: PlannedIssue | null;
  rab: PlannedRab | null;
  file: string;
  counts: { masterRows: number; inputRows: number; inputOnly: number; duplicates: number };
}

export function extractStock(book: Workbook, issues: Issues): StockPlan {
  const bankRows = getSheet(book, SHEET_BANK);
  assertHeaders(bankRows, 1, { B: "Model", C: "Prefix", D: "Last Number" }, SHEET_BANK);
  const itemRows = getSheet(book, SHEET_ITEMS);
  assertHeaders(itemRows, 1, { B: "Nama Barang", C: "Kode Barang", D: "Kategori", E: "Merk", F: "Jumlah", G: "Satuan", H: "Keterangan", I: "Status" }, SHEET_ITEMS);
  const masterRows = getSheet(book, SHEET_MASTER_ONT);
  assertHeaders(masterRows, 1, { B: "ID", C: "Model", D: "Kategori", E: "GPON SN", F: "Superadmin", H: "Status", I: "Tanggal Masuk", J: "Tanggal Keluar", K: "Teknisi", L: "Catatan" }, SHEET_MASTER_ONT);
  assertHeaders(masterRows, 2, { F: "Username", G: "Password" }, SHEET_MASTER_ONT);
  const inputRows = book.sheets.get(SHEET_INPUT_ONT) ?? [];
  if (inputRows.length) {
    assertHeaders(inputRows, 1, { A: "Timestamp", B: "Model ONT", D: "GPON SN", E: "User Superadmin", F: "Pass Superadmin", G: "Status", H: "Tanggal Masuk" }, SHEET_INPUT_ONT);
  } else {
    issues.info("", `Tab "${SHEET_INPUT_ONT}" tidak ada atau kosong`);
  }

  const { onts, counts } = readOnts(masterRows, inputRows, issues);
  const models = readModels(bankRows, onts, issues);
  return {
    models,
    items: readItems(itemRows, issues),
    onts,
    issue: readIssueForm(book.sheets.get(SHEET_ISSUE) ?? null, issues),
    rab: readRab(book.sheets.get(SHEET_RAB) ?? null, issues),
    file: book.file,
    counts,
  };
}

// ---------------------------------------------------------------------------
// Model ONT (tab Bank)

function readModels(rows: Row[], onts: PlannedOnt[], issues: Issues): PlannedModel[] {
  const out: PlannedModel[] = [];
  for (let i = 1; i < rows.length; i++) {
    const name = text(cell(rows[i], "B"));
    const prefix = text(cell(rows[i], "C"));
    if (!name && !prefix) continue;
    const where = at(SHEET_BANK, "B", i + 1);
    if (!name || !prefix) {
      issues.warn(where, "Model atau prefix kosong; baris dilewati");
      continue;
    }
    const last = number(cell(rows[i], "D"));
    if (last === null || !Number.isInteger(last) || last < 0) issues.warn(at(SHEET_BANK, "D", i + 1), `Last Number "${text(cell(rows[i], "D"))}" tidak valid; dianggap 0`);
    if (out.some((m) => modelKey(m.name) === modelKey(name) || m.prefix.toUpperCase() === prefix.toUpperCase())) {
      issues.warn(where, `Model/prefix ${name} (${prefix}) ganda; baris dilewati`);
      continue;
    }
    // Counter tidak boleh tertinggal dari kode aset yang sudah terpakai di MASTER DB ONT
    let lastNumber = last !== null && Number.isInteger(last) && last > 0 ? last : 0;
    for (const o of onts) {
      const parsed = o.assetCode ? parseAssetCode(o.assetCode) : null;
      if (parsed && parsed.prefix === prefix.toUpperCase() && parsed.sequence > lastNumber) {
        issues.warn(at(SHEET_BANK, "D", i + 1), `Last Number ${lastNumber} tertinggal dari kode aset ${o.assetCode} (${o.where}); counter dinaikkan`);
        lastNumber = parsed.sequence;
      }
    }
    const category = onts.find((o) => o.modelText && modelKey(o.modelText) === modelKey(name) && o.category)?.category ?? null;
    out.push({ name, prefix: prefix.toUpperCase(), lastNumber, category, where });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Barang & saldo awal (tab Stock Barang)

function readItems(rows: Row[], issues: Issues): PlannedItem[] {
  const out: PlannedItem[] = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const name = text(cell(row, "B"));
    if (!name) continue;
    const r = i + 1;
    const where = at(SHEET_ITEMS, "B", r);
    const brand = text(cell(row, "E"));
    const dup = out.find((x) => x.name.toLowerCase() === name.toLowerCase() && (x.brand ?? "").toLowerCase() === (brand ?? "").toLowerCase());
    if (dup) {
      issues.warn(where, `Barang "${name}"${brand ? ` (${brand})` : ""} ganda dengan ${dup.where}; baris dilewati`);
      continue;
    }
    const qtyCell = cell(row, "F");
    let qty = number(qtyCell);
    if (qty === null && text(qtyCell) !== null) {
      issues.warn(at(SHEET_ITEMS, "F", r), `Jumlah "${text(qtyCell)}" bukan angka; saldo awal tidak diisi`);
    } else if (qty === null) {
      issues.info(at(SHEET_ITEMS, "F", r), `Jumlah "${name}" kosong; barang dibuat tanpa saldo awal`);
    } else if (qty < 0) {
      issues.warn(at(SHEET_ITEMS, "F", r), `Jumlah negatif (${qty}); saldo awal tidak diisi`);
      qty = null;
    }
    const keterangan = text(cell(row, "H"));
    const status = text(cell(row, "I"));
    if (status && /terpakai/i.test(status)) {
      issues.warn(
        at(SHEET_ITEMS, "I", r),
        `Status "${status}": saldo awal memakai kolom Jumlah apa adanya (${qty ?? "-"}); bila Jumlah belum dikurangi pemakaian, koreksi lewat penyesuaian stok`,
      );
    }
    const notes = [keterangan, status ? `Status sheet: ${status}` : null].filter(Boolean).join("; ") || null;
    out.push({
      name,
      brand,
      sku: text(cell(row, "C")),
      category: text(cell(row, "D")) ?? "Lainnya",
      unit: text(cell(row, "G")) ?? "Pcs",
      qty,
      notes,
      row: r,
      where,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// ONT (MASTER DB ONT + INPUT DATA ONT), dedupe lewat SN

function statusOf(raw: string | null, where: string, issues: Issues): OnuStatus {
  if (!raw) {
    issues.warn(where, "Status ONT kosong; dianggap stok");
    return "stock";
  }
  const s = STATUS_MAP[raw.trim().toLowerCase()];
  if (!s) issues.warn(where, `Status ONT "${raw}" tidak dikenali; dianggap stok`);
  return s ?? "stock";
}

function snOf(raw: string, where: string, issues: Issues): { sn: string; valid: boolean } {
  const checked = gponSn(raw);
  if (checked.value) return { sn: checked.value, valid: true };
  const sn = normalizeGponSn(raw);
  issues.warn(where, `SN "${sn}" tidak berbentuk GPON SN (4 huruf + 8 hex); tetap dimigrasi, periksa label perangkat`);
  return { sn, valid: false };
}

function readOnts(masterRows: Row[], inputRows: Row[], issues: Issues): { onts: PlannedOnt[]; counts: StockPlan["counts"] } {
  const bySn = new Map<string, PlannedOnt>();
  const assetOwners = new Map<string, string>();
  let masterCount = 0;
  let duplicates = 0;

  for (let i = 2; i < masterRows.length; i++) {
    const row = masterRows[i];
    const snText = text(cell(row, "E"));
    if (!snText) {
      if (text(cell(row, "B")) || text(cell(row, "C"))) issues.warn(at(SHEET_MASTER_ONT, "E", i + 1), "GPON SN kosong; ONT dilewati");
      continue;
    }
    masterCount++;
    const r = i + 1;
    const where = at(SHEET_MASTER_ONT, "E", r);
    const { sn, valid } = snOf(snText, where, issues);
    const prev = bySn.get(sn);
    if (prev) {
      issues.warn(where, `SN ${sn} ganda di ${SHEET_MASTER_ONT} (${prev.where}); baris ini dilewati`);
      duplicates++;
      continue;
    }
    let assetCode = text(cell(row, "B"));
    const codeWhere = at(SHEET_MASTER_ONT, "B", r);
    if (assetCode) {
      const parsed = parseAssetCode(assetCode);
      const owner = assetOwners.get(assetCode.toUpperCase());
      if (!parsed) {
        issues.warn(codeWhere, `Kode aset "${assetCode}" tidak berformat PREFIX-NNN; ONT memakai kode sementara`);
        assetCode = null;
      } else if (owner) {
        issues.warn(codeWhere, `Kode aset ${assetCode} ganda dengan ${owner}; ONT ini memakai kode sementara`);
        assetCode = null;
      } else {
        assetCode = assetCode.toUpperCase();
        assetOwners.set(assetCode, codeWhere);
      }
    } else {
      issues.warn(codeWhere, `Kode aset kosong; ONT ${sn} memakai kode sementara MIG-${sn}`);
    }
    const statusText = text(cell(row, "H"));
    bySn.set(sn, {
      sn,
      snValid: valid,
      assetCode,
      modelText: text(cell(row, "C")),
      category: text(cell(row, "D")),
      status: statusOf(statusText, at(SHEET_MASTER_ONT, "H", r), issues),
      statusText,
      receivedAt: parseSheetDate(cell(row, "I")),
      issuedAt: parseSheetDate(cell(row, "J")),
      qcLabel: text(cell(row, "K")),
      notes: text(cell(row, "L")),
      superadmin: { user: text(cell(row, "F")), pass: text(cell(row, "G")) },
      sheet: SHEET_MASTER_ONT,
      row: r,
      where,
    });
  }

  // INPUT DATA ONT: jawaban form; SN yang sama diambil dari jawaban terbaru
  const latest = new Map<string, { row: Row; r: number; at: number }>();
  let inputCount = 0;
  for (let i = 1; i < inputRows.length; i++) {
    const row = inputRows[i];
    const snText = text(cell(row, "D"));
    if (!snText) continue;
    inputCount++;
    const sn = gponSn(snText).value ?? normalizeGponSn(snText);
    const stamp = sheetInstant(cell(row, "A"))?.getTime() ?? 0;
    const prev = latest.get(sn);
    if (prev) {
      issues.info(at(SHEET_INPUT_ONT, "D", i + 1), `SN ${sn} juga diisi di ${at(SHEET_INPUT_ONT, "D", prev.r)}; dipakai jawaban terbaru`);
      duplicates++;
      if (stamp < prev.at) continue;
    }
    latest.set(sn, { row: row ?? [], r: i + 1, at: stamp });
  }
  let inputOnly = 0;
  for (const [sn, { row, r }] of latest) {
    const where = at(SHEET_INPUT_ONT, "D", r);
    const master = bySn.get(sn);
    const creds: OntCredentials = { user: text(cell(row, "E")), pass: text(cell(row, "F")) };
    const statusText = text(cell(row, "G"));
    if (master) {
      // MASTER yang dipakai; INPUT hanya melengkapi isian yang kosong
      if (!master.superadmin.user && !master.superadmin.pass && (creds.user || creds.pass)) {
        master.superadmin = creds;
        issues.info(master.where, `Superadmin ONT ${sn} diambil dari ${SHEET_INPUT_ONT} (${where})`);
      }
      master.modelText ??= text(cell(row, "B"));
      master.category ??= text(cell(row, "C"));
      master.receivedAt ??= parseSheetDate(cell(row, "H"));
      master.qcLabel ??= text(cell(row, "I"));
      master.notes ??= text(cell(row, "J"));
      const inputStatus = statusText ? STATUS_MAP[statusText.toLowerCase()] : undefined;
      if (inputStatus && inputStatus !== master.status) {
        issues.info(master.where, `Status ${SHEET_INPUT_ONT} (${where}) "${statusText}" berbeda dengan MASTER "${master.statusText}"; dipakai MASTER`);
      }
      continue;
    }
    inputOnly++;
    const { sn: normalized, valid } = snOf(text(cell(row, "D"))!, where, issues);
    issues.info(where, `SN ${normalized} hanya ada di ${SHEET_INPUT_ONT}; dibuat dengan kode aset sementara MIG-${normalized}`);
    bySn.set(normalized, {
      sn: normalized,
      snValid: valid,
      assetCode: null,
      modelText: text(cell(row, "B")),
      category: text(cell(row, "C")),
      status: statusOf(statusText, at(SHEET_INPUT_ONT, "G", r), issues),
      statusText,
      receivedAt: parseSheetDate(cell(row, "H")),
      issuedAt: null,
      qcLabel: text(cell(row, "I")),
      notes: text(cell(row, "J")),
      superadmin: creds,
      sheet: SHEET_INPUT_ONT,
      row: r,
      where,
    });
  }
  const onts = [...bySn.values()];
  for (const o of onts) {
    if (o.status === "installed" && !o.issuedAt) issues.info(o.where, `ONT ${o.sn} berstatus Keluar tanpa Tanggal Keluar`);
  }
  return { onts, counts: { masterRows: masterCount, inputRows: inputCount, inputOnly, duplicates } };
}

// ---------------------------------------------------------------------------
// Form pengeluaran barang (tab Log Barang Keluar)

function readIssueForm(rows: Row[] | null, issues: Issues): PlannedIssue | null {
  if (!rows) {
    issues.info("", `Tab "${SHEET_ISSUE}" tidak ada; tidak ada barang keluar yang dimigrasi`);
    return null;
  }
  const find = (label: string) => rows.findIndex((r) => headerText(cell(r, "B")) === label);
  const value = (label: string) => {
    const i = find(label);
    return i < 0 ? { cell: null, where: at(SHEET_ISSUE, "D", 1), r: -1 } : { cell: cell(rows[i], "D"), where: at(SHEET_ISSUE, "D", i + 1), r: i + 1 };
  };
  const date = value("tanggal");
  const tech = value("teknisi");
  const customer = value("nama pelanggan");
  const code = value("id pelanggan");
  const listStart = rows.findIndex((r) => headerText(cell(r, "B")).startsWith("list barang"));
  if (date.r < 0 || listStart < 0) {
    issues.warn(at(SHEET_ISSUE, "B", 1), `Struktur form ${SHEET_ISSUE} tidak dikenali (label Tanggal / LIST BARANG KELUAR); dilewati`);
    return null;
  }
  const lines: IssueLine[] = [];
  const onts: PlannedIssue["onts"] = [];
  for (let i = listStart + 1; i < rows.length; i++) {
    const label = text(cell(rows[i], "B"));
    if (label && /klik|submit/i.test(label)) break;
    const itemName = text(cell(rows[i], "D"));
    if (!itemName) continue;
    const where = at(SHEET_ISSUE, "D", i + 1);
    const qtyCell = cell(rows[i], "E");
    if (label?.toLowerCase() === "ont" || parseAssetCode(text(qtyCell) ?? "")) {
      onts.push({ model: itemName, assetCode: text(qtyCell)?.toUpperCase() ?? null, where });
      continue;
    }
    const qty = number(qtyCell);
    if (qty === null || qty <= 0) {
      issues.warn(at(SHEET_ISSUE, "E", i + 1), `Jumlah "${text(qtyCell) ?? ""}" untuk "${itemName}" tidak valid; baris dilewati`);
      continue;
    }
    lines.push({ label, itemName, qty, where });
  }
  const parsedDate = parseSheetDate(date.cell);
  const hasContent = lines.length > 0 || onts.length > 0;
  if (!hasContent) {
    issues.info(date.where, `Form ${SHEET_ISSUE} kosong`);
    return null;
  }
  if (!parsedDate) issues.warn(date.where, "Tanggal form barang keluar kosong atau tidak terbaca; barang keluar memakai tanggal migrasi");
  return {
    date: parsedDate,
    movedAt: parsedDate ? new Date(`${parsedDate}T00:00:00+07:00`) : null,
    dateWhere: date.where,
    technician: text(tech.cell),
    customerName: text(customer.cell),
    customerCode: customerCode(code.cell),
    customerWhere: customer.where,
    lines,
    onts,
  };
}

// ---------------------------------------------------------------------------
// RAB Pengadaan

function readRab(rows: Row[] | null, issues: Issues): PlannedRab | null {
  if (!rows) {
    issues.info("", `Tab "${SHEET_RAB}" tidak ada`);
    return null;
  }
  try {
    assertHeaders(rows, 1, { B: "Nama Barang", C: "Kategori", D: "Merk", E: "Jumlah", F: "Satuan", G: "Harga Satuan", H: "Harga Total", I: "Link", J: "Keterangan" }, SHEET_RAB);
  } catch (e) {
    issues.warn(at(SHEET_RAB, "A", 1), `${(e as Error).message} Tab ini dilewati.`);
    return null;
  }
  const lines: RabLine[] = [];
  let sheetTotal: number | null = null;
  let totalWhere: string | null = null;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const r = i + 1;
    const name = text(cell(row, "B"));
    const total = parseAmount(cell(row, "H"));
    if (!name) {
      if (total.value !== null) {
        sheetTotal = total.value;
        totalWhere = at(SHEET_RAB, "H", r);
      }
      continue;
    }
    const where = at(SHEET_RAB, "B", r);
    const qty = number(cell(row, "E"));
    // Baris RAB di ERP wajib berjumlah > 0 (CHECK purchase_request_lines_qty_positive), jadi baris
    // berjumlah 0 atau tidak valid (mis. "belum butuh") tidak diimpor; isinya tetap ada di laporan.
    if (qty === null || qty <= 0) {
      if (qty === 0) issues.info(at(SHEET_RAB, "E", r), `Jumlah 0 untuk "${name}"; baris tidak diimpor (RAB di ERP butuh jumlah lebih dari 0)`);
      else issues.warn(at(SHEET_RAB, "E", r), `Jumlah "${text(cell(row, "E")) ?? ""}" tidak valid untuk "${name}"; baris tidak diimpor`);
      if (total.value) issues.warn(at(SHEET_RAB, "H", r), `Harga total ${total.value} pada baris yang tidak diimpor`);
      continue;
    }
    const unitPrice = parseAmount(cell(row, "G"));
    if (unitPrice.value === null || unitPrice.value < 0) issues.warn(at(SHEET_RAB, "G", r), `Harga satuan "${text(cell(row, "G")) ?? ""}" tidak valid; dianggap 0`);
    const q = qty;
    const price = unitPrice.value !== null && unitPrice.value >= 0 ? unitPrice.value : 0;
    if (total.value !== null && Math.round(q * price) !== total.value) {
      issues.warn(at(SHEET_RAB, "H", r), `Harga total ${total.value} berbeda dengan jumlah × harga satuan (${Math.round(q * price)})`);
    }
    const linkText = text(cell(row, "I"));
    lines.push({
      name,
      category: text(cell(row, "C")),
      brand: text(cell(row, "D")),
      qty: q,
      unit: text(cell(row, "F")),
      unitPrice: price,
      total: total.value,
      linkText,
      link: linkText && /^https?:\/\//i.test(linkText) ? linkText : null,
      notes: text(cell(row, "J")),
      row: r,
      where,
    });
  }
  const sum = lines.reduce((s, l) => s + Math.round(l.qty * l.unitPrice), 0);
  if (sheetTotal !== null && sheetTotal !== sum) issues.warn(totalWhere!, `Total RAB di sheet ${sheetTotal}, jumlah baris ${sum}`);
  return { lines, sheetTotal, totalWhere };
}
