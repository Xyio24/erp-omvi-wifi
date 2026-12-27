/**
 * Ekstraksi pelanggan, layanan & ONU dari export spreadsheet:
 *   DATABASE ALL        → "DB Pelanggan Active"      → pelanggan, layanan, ONU, foto, redaman (sudah divalidasi)
 *                       → "DB ODP" (Customer ID)      → cek silang ID pelanggan per port
 *                       → "LOG Payment"               → cek silang ID & tanggal pembayaran terakhir
 *                       → "Daftar paket"              → cek silang nama & harga paket
 *                       → "Form Instalasi Pelanggan"  → hanya dilaporkan bila berisi jawaban
 *   DAS INPUT PELANGGAN → "WO.Pasng Baru"             → PSB yang belum divalidasi → dianggap AKTIF sejak tanggal PSB
 *                       → "Registrasi Customer PSB"   → cek silang port OLT & paket
 *                       → "Bank Name"                 → daftar pilihan Versi Modem
 *                       → "F. Pem Baru"               → program cashback & foto KTP (dicocokkan lewat nomor telepon)
 *   STOCK BARANG        → "MASTER DB ONT"             → kode aset & tanggal per SN
 *                       → "INPUT DATA ONT"            → model per SN (cadangan bila belum ada di MASTER)
 *
 * WO yang belum divalidasi (teknisi lupa mengirim form): aktif sejak Tanggal PSB, jatuh tempo = PSB + siklus
 * tagihan; bila sudah lewat, aturan isolir biasa berlaku. WO tanpa Tanggal PSB (atau PSB di masa depan) tetap
 * "menunggu pemasangan".
 *
 * Status layanan mengikuti rumus "Status Customer" sheet lama, dihitung ulang per hari ini (WIB):
 *   Expired "-" atau kosong  → FASUM (tidak ditagih, status aktif, tanpa jatuh tempo)
 *   Expired <= hari ini      → isolir (isolatedSince = Expired)
 *   selain itu               → aktif, jatuh tempo = Expired
 *
 * Fungsi ini murni (tanpa database). Pengecekan terhadap isi database ada di apply.ts.
 */
import {
  compareDates,
  diffDays,
  DEFAULT_CYCLE_DAYS,
  firstDueDate,
  distanceMeters,
  isInIndonesia,
  isPastIsolationDeadline,
  legacyOdpPortStrategy,
  normalizeGponSn,
  parseCoordinate,
  parseTopologyCode,
  ponCodeToCli,
  type AttachmentKind,
  type LatLng,
  type LocalDate,
} from "@omvi/core";
import { at, type Issues } from "../issues";
import { looksLikeSerialNumber, modelKey } from "../ont-models";
import { chooseReference, type Reference } from "../reference";
import { ODP_CUSTOMER_COLS } from "../topology/extract";
import { customerCode, dbm, gponSn, isBlank, length, localDate, msisdn, number, rupiah, text, url, wibInstant, yesNo } from "../values";
import {
  assertHeaders,
  cell,
  colLetters,
  columnValues,
  findHeaderColumn,
  getSheet,
  headerText,
  type Cell,
  type Row,
  type Workbook,
} from "../workbook";

export const SHEET_ACTIVE = "DB Pelanggan Active";
export const SHEET_WO = "WO.Pasng Baru";
const SHEET_ODP = "DB ODP";
const SHEET_PACKAGES = "Daftar paket";
const SHEET_PAYMENTS = "LOG Payment";
const SHEET_INSTALL_FORM = "Form Instalasi Pelanggan";
const SHEET_REGISTRATION = "Registrasi Customer PSB";
const SHEET_BANK = "Bank Name";
const SHEET_PSB_FORM = "F. Pem Baru";
const SHEET_MASTER_ONT = "MASTER DB ONT";
const SHEET_INPUT_ONT = "INPUT DATA ONT";

/** Koordinat rumah yang lebih jauh dari ini terhadap titik referensi dianggap janggal. */
const FAR_FROM_REFERENCE_M = 50_000;
/** Expired lebih jauh dari ini ke depan dianggap salah ketik tahun (mis. 2028). */
const MAX_DUE_AHEAD_DAYS = 366;
/** Tanggal PSB lebih tua dari ini dianggap salah ketik. */
const MAX_PSB_AGE_DAYS = 20 * 366;
const FASUM_MARKERS = new Set(["-", "--", "\u2013", "\u2014", "fasum"]);

export type PlannedStatus = "active" | "isolated" | "pending_install";
export type CustomerOrigin = "active" | "wo";

type CommonField =
  | "code"
  | "name"
  | "address"
  | "location"
  | "phone"
  | "package"
  | "rk"
  | "odp"
  | "port"
  | "model"
  | "sn"
  | "onu"
  | "tx"
  | "rx"
  | "cable"
  | "psb"
  | "installer"
  | "closing";
export type CustomerField = CommonField | "price" | "paidAt" | "expired" | "status" | "notes" | "requestedAt" | "cashback";
type Columns = Record<CommonField, string> & Partial<Record<CustomerField, string>>;

export interface CustomerSource {
  sheet: string;
  row: number;
  cols: Columns;
}

export interface PlannedAttachment {
  /** Jenis pemilik lampiran (ATTACHMENT_OWNERS di @omvi/core). */
  owner: "customer" | "subscription";
  /** Jenis lampiran yang sah untuk pemiliknya (isAttachmentKindAllowed). */
  kind: AttachmentKind;
  url: string;
}

export interface PlannedOnu {
  sn: string;
  /** "Versi Modem" di sheet pelanggan. */
  modelText: string | null;
  /** Model menurut stok (MASTER DB ONT, atau INPUT DATA ONT). */
  stockModel: string | null;
  /** Kode aset dari MASTER DB ONT; null = belum tercatat (dipakai kode sementara MIG-<SN>). */
  assetCode: string | null;
  receivedAt: LocalDate | null;
  issuedAt: LocalDate | null;
}

export interface PlannedCustomer {
  /** ID pelanggan lama, dipakai apa adanya (juga username PPPoE). */
  code: string;
  origin: CustomerOrigin;
  name: string;
  phone: string | null;
  address: string | null;
  location: LatLng | null;
  locationRaw: string | null;
  closingByLabel: string | null;
  cashbackProgram: string | null;
  notes: string | null;
  packageName: string;
  /** Kolom "Harga" di sheet, dibandingkan dengan harga paket di database. */
  sheetPrice: number | null;
  status: PlannedStatus;
  isFasum: boolean;
  nextDueDate: LocalDate | null;
  isolatedSince: LocalDate | null;
  psbDate: LocalDate | null;
  activatedAt: Date | null;
  /** "Pembayaran Diterima" di sheet. */
  lastPaidOn: LocalDate | null;
  odpCode: string;
  odpPort: number;
  /** Singkatan area dari kode ODP ("TSTM"); PON port layanan diambil dari area ini. */
  areaShortCode: string;
  /** Singkatan area + kode PON dari kode ODP, untuk cek nomor ONU ganda per PON. */
  ponKey: string;
  ponCode: string;
  onuIndex: number | null;
  onu: PlannedOnu | null;
  txDbm: number | null;
  rxDbm: number | null;
  /** Waktu ukur redaman instalasi (tanggal PSB 00:00 WIB). */
  measuredAt: Date | null;
  installerName: string | null;
  cableUsedM: number | null;
  attachments: PlannedAttachment[];
  source: CustomerSource;
}

export interface SheetPackage {
  name: string;
  price: number | null;
  where: string;
}

export interface CustomerPlan {
  customers: PlannedCustomer[];
  /** Isi tab "Daftar paket" (dibandingkan dengan tabel paket). */
  sheetPackages: SheetPackage[];
  /** Pilihan "Versi Modem" di tab Bank Name (dicek pemetaannya ke model ONT). */
  modemOptions: { value: string; where: string }[];
  reference: Reference;
  /** Tanggal acuan status (WIB). */
  today: LocalDate;
  counts: { activeRows: number; workOrders: number; odpPortIds: number; payments: number; stockOnts: number };
}

export interface CustomerSources {
  dbAll: Workbook;
  das: Workbook;
  /** Export STOCK BARANG (opsional: tanpa ini semua ONU memakai kode aset sementara). */
  stock: Workbook | null;
}

export interface CustomerExtractOptions {
  today: LocalDate;
  /** Titik referensi Plus Code pendek (mis. dari VITE_MAP_CENTER). */
  reference?: LatLng | null;
  /** Nama sumber titik referensi di laporan (bawaan "VITE_MAP_CENTER"; web memakai teks tanpa nama variabel). */
  referenceLabel?: string;
  /** Siklus tagihan (pengaturan "billing".cycleDays); default 30 hari. */
  cycleDays?: number;
}

/** Alamat sel sumber untuk satu kolom pelanggan (dipakai juga oleh apply untuk laporan). */
export function cellOf(c: PlannedCustomer, field: CustomerField): string {
  return at(c.source.sheet, c.source.cols[field] ?? c.source.cols.code, c.source.row);
}

const ACTIVE_COLS: Columns = {
  name: "B",
  address: "C",
  location: "D",
  phone: "E",
  package: "F",
  code: "G",
  rk: "H",
  odp: "I",
  port: "J",
  model: "K",
  sn: "L",
  onu: "M",
  tx: "N",
  rx: "O",
  cable: "U",
  psb: "V",
  installer: "W",
  closing: "X",
  price: "AB",
  paidAt: "AC",
  expired: "AD",
  status: "AE",
  notes: "AI",
};
/** Foto: rumah, jalur kabel, modem (ONT / SN), speedtest, redaman di ODP. */
const ACTIVE_PHOTOS: PhotoColumn[] = [
  ["house", "customer", "P"],
  ["cable_route", "subscription", "Q"],
  ["ont", "subscription", "R"],
  ["speedtest", "subscription", "S"],
  ["power_reading", "subscription", "T"],
];

const WO_COLS: Columns = {
  closing: "B",
  requestedAt: "C",
  name: "D",
  address: "E",
  phone: "F",
  location: "G",
  code: "J",
  package: "K",
  psb: "L",
  rk: "M",
  odp: "N",
  port: "O",
  installer: "P",
  sn: "Q",
  model: "R",
  onu: "S",
  tx: "T",
  rx: "U",
  cable: "Y",
};
const WO_PHOTOS: PhotoColumn[] = [
  ["house", "customer", "H"],
  ["cable_route", "subscription", "I"],
  ["ont", "subscription", "V"],
  ["speedtest", "subscription", "W"],
  ["power_reading", "subscription", "X"],
];

type PhotoColumn = [kind: AttachmentKind, owner: PlannedAttachment["owner"], col: string];

interface StockOnt {
  assetCode: string | null;
  model: string | null;
  status: string | null;
  receivedAt: LocalDate | null;
  issuedAt: LocalDate | null;
  where: string;
  sheet: string;
}

interface Context {
  issues: Issues;
  today: LocalDate;
  reference: LatLng;
  stock: Map<string, StockOnt>;
  /** Panjang siklus tagihan (hari) untuk jatuh tempo pertama. */
  cycleDays: number;
}

export function extractCustomers(src: CustomerSources, issues: Issues, options: CustomerExtractOptions): CustomerPlan {
  const activeRows = getSheet(src.dbAll, SHEET_ACTIVE);
  const woRows = getSheet(src.das, SHEET_WO);
  const odpRows = getSheet(src.dbAll, SHEET_ODP);
  checkStructure(activeRows, woRows, odpRows);

  const packageRows = optionalTab(src.dbAll, SHEET_PACKAGES, 4, { B: "Paket", C: "Harga" }, issues);
  const paymentRows = optionalTab(src.dbAll, SHEET_PAYMENTS, 7, { B: "ID Pelanggan", C: "Payment Date", H: "Nominal", I: "Type Customer" }, issues);
  const bankRows = optionalTab(src.das, SHEET_BANK, 3, { C: "Versi Modem" }, issues);
  let masterRows: Row[] = [];
  let inputRows: Row[] = [];
  if (src.stock) {
    masterRows = optionalTab(src.stock, SHEET_MASTER_ONT, 1, { B: "ID", C: "Model", E: "GPON SN", H: "Status", I: "Tanggal Masuk", J: "Tanggal Keluar" }, issues);
    inputRows = optionalTab(src.stock, SHEET_INPUT_ONT, 1, { B: "Model ONT", D: "GPON SN" }, issues);
  } else {
    issues.warn("", "Export STOCK BARANG tidak ditemukan: semua ONU baru memakai kode aset sementara MIG-<SN>");
  }

  const reference = chooseReference(options.reference ?? null, [...columnValues(activeRows, ["D"]), ...columnValues(woRows, ["G"])], options.referenceLabel);
  const stock = readStock(masterRows, inputRows, issues);
  const ctx: Context = { issues, today: options.today, reference: reference.point, stock, cycleDays: options.cycleDays ?? DEFAULT_CYCLE_DAYS };

  const cashbackActive = findHeaderColumn(activeRows, 7, "cashback");
  const cashbackWo = findHeaderColumn(woRows, 6, "cashback");
  if (!cashbackActive) issues.info(at(SHEET_ACTIVE, "A", 7), `Tidak ada kolom cashback: program cashback hanya diambil dari tab "${SHEET_PSB_FORM}"`);

  const active = readRows(activeRows, 8, { sheet: SHEET_ACTIVE, origin: "active", cols: { ...ACTIVE_COLS, ...(cashbackActive ? { cashback: cashbackActive } : {}) }, photos: ACTIVE_PHOTOS }, ctx);
  const workOrders = readRows(woRows, 8, { sheet: SHEET_WO, origin: "wo", cols: { ...WO_COLS, ...(cashbackWo ? { cashback: cashbackWo } : {}) }, photos: WO_PHOTOS }, ctx);
  const customers = mergeAndCheckDuplicates(active, workOrders, issues);
  readPsbForm(src.das.sheets.get(SHEET_PSB_FORM) ?? [], customers, issues);

  const odpPortIds = readOdpPortIds(odpRows, issues);
  crossCheckOdpPorts(customers, odpPortIds, issues);
  const payments = readPayments(paymentRows, issues);
  crossCheckPayments(customers, payments, options.today, issues);
  crossCheckRegistration(src.das.sheets.get(SHEET_REGISTRATION) ?? [], customers, issues);
  checkInstallForm(src.dbAll.sheets.get(SHEET_INSTALL_FORM) ?? [], issues);

  return {
    customers,
    sheetPackages: readPackages(packageRows),
    modemOptions: readModemOptions(bankRows, issues),
    reference,
    today: options.today,
    counts: {
      activeRows: active.length,
      workOrders: workOrders.length,
      odpPortIds: odpPortIds.length,
      payments: payments.length,
      stockOnts: stock.size,
    },
  };
}

// ---------------------------------------------------------------------------
// Struktur kolom

function checkStructure(activeRows: Row[], woRows: Row[], odpRows: Row[]): void {
  assertHeaders(
    activeRows,
    7,
    {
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
      L: "Input SN",
      M: "No onu",
      N: "REDAMAN TX",
      O: "REDAMAN RX",
      P: "Foto Rumah",
      Q: "Foto Jalur",
      R: "Foto Modem",
      S: "Screenshot SpeedTest",
      T: "Foto Redaman",
      U: "Kabel Real",
      V: "Tanggal PSB",
      W: "Teknisi",
      X: "Closing By",
      AB: "Harga",
      AC: "Pembayaran Diterima",
      AD: "Expired",
      AE: "Status Customer",
      AI: "Catatan",
    },
    SHEET_ACTIVE,
  );
  assertHeaders(
    woRows,
    6,
    {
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
      Q: "Input SN",
      R: "Versi Modem",
      S: "No onu",
      T: "REDAMAN TX",
      U: "REDAMAN RX",
      V: "Foto Modem",
      W: "Screenshot SpeedTest",
      X: "Foto Redaman",
      Y: "Kabel Real",
    },
    SHEET_WO,
  );
  assertHeaders(odpRows, 7, { F: "Kode ODP", AD: "Customer ID" }, SHEET_ODP);
}

/** Tab pelengkap: bila tidak ada atau strukturnya berubah, dilewati dengan peringatan (bukan menghentikan migrasi). */
function optionalTab(book: Workbook, sheet: string, headerRow: number, expected: Record<string, string>, issues: Issues): Row[] {
  const rows = book.sheets.get(sheet);
  if (!rows) {
    issues.warn("", `Tab "${sheet}" tidak ada di ${book.file}; cek silang dari tab ini dilewati`);
    return [];
  }
  try {
    assertHeaders(rows, headerRow, expected, sheet);
  } catch (e) {
    issues.warn(at(sheet, "A", headerRow), `${(e as Error).message} Tab ini dilewati.`);
    return [];
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Baris pelanggan (DB Pelanggan Active & WO.Pasng Baru)

interface Layout {
  sheet: string;
  origin: CustomerOrigin;
  cols: Columns;
  photos: PhotoColumn[];
}

function readRows(rows: Row[], firstRow: number, layout: Layout, ctx: Context): PlannedCustomer[] {
  const out: PlannedCustomer[] = [];
  for (let i = firstRow - 1; i < rows.length; i++) {
    const c = readCustomer(rows[i]!, i + 1, layout, ctx);
    if (c) out.push(c);
  }
  return out;
}

function readCustomer(row: Row, r: number, layout: Layout, ctx: Context): PlannedCustomer | null {
  const { issues, today } = ctx;
  const cols = layout.cols;
  const get = (f: CustomerField): Cell => (cols[f] ? cell(row, cols[f]!) : null);
  const where = (f: CustomerField) => at(layout.sheet, cols[f] ?? cols.code, r);
  const isWo = layout.origin === "wo";

  const rawCode = get("code");
  const name = text(get("name"));
  const code = customerCode(rawCode);
  if (!code && !name && text(rawCode) === null) return null; // baris kosong
  if (!code) {
    const detail = text(rawCode) ? `"${text(rawCode)}" bukan angka` : "kosong";
    if (isWo) issues.warn(where("code"), `ID pelanggan ${detail}: WO ini dilewati (ID belum terbit?)`);
    else issues.error(where("code"), `ID pelanggan ${detail}`);
    return null;
  }
  if (!name) {
    issues.error(where("name"), "Nama pelanggan kosong", code);
    return null;
  }
  const packageName = text(get("package"));
  if (!packageName) {
    issues.error(where("package"), "Paket layanan kosong", code);
    return null;
  }

  // ----- ODP & port -----
  const odpCode = text(get("odp"));
  let parsed;
  try {
    parsed = parseTopologyCode(odpCode ?? "");
  } catch {
    parsed = null;
  }
  if (!odpCode || !parsed || parsed.level !== "odp") {
    issues.error(where("odp"), odpCode ? `Kode ODP "${odpCode}" tidak dikenali` : "Kode ODP kosong", code);
    return null;
  }
  const port = number(get("port"));
  if (port === null || !Number.isInteger(port) || port < 1 || port > 8) {
    issues.error(where("port"), `Nomor port ODP harus 1-8, isinya ${JSON.stringify(text(get("port")))}`, code);
    return null;
  }
  const rkText = text(get("rk"));
  if (rkText && !odpCode.startsWith(`${rkText}.`)) issues.warn(where("rk"), `Nama RK "${rkText}" tidak cocok dengan ODP ${odpCode}`, code);
  const pattern = legacyOdpPortStrategy.generate({ odpCode, odpPort: port });
  if (pattern !== code) {
    issues.warn(where("code"), `ID tidak sesuai pola skema lama untuk ${odpCode} port ${port} (${pattern}); ID lama tetap dipakai apa adanya`, code);
  }

  // ----- Data pelanggan -----
  const phone = msisdn(get("phone"));
  if (phone.invalid) issues.warn(where("phone"), "Nomor telepon tidak valid, dikosongkan", code);
  const location = customerLocation(get("location"), ctx, where("location"), code);
  const cashback = text(get("cashback"));

  // ----- Tanggal & status -----
  const psbDate = localDate(get("psb")) ?? (isWo ? localDate(get("requestedAt")) : null);
  if (!psbDate && !isWo) issues.warn(where("psb"), "Tanggal PSB kosong atau tidak terbaca", code);
  if (psbDate && compareDates(psbDate, today) > 0 && !isWo) issues.warn(where("psb"), `Tanggal PSB ${psbDate} di masa depan`, code);
  if (psbDate && diffDays(psbDate, today) > MAX_PSB_AGE_DAYS) issues.warn(where("psb"), `Tanggal PSB ${psbDate} mencurigakan (terlalu lama)`, code);

  const psbCell = localDate(get("psb"));
  let status: PlannedStatus = isWo ? "pending_install" : "active";
  let isFasum = false;
  let nextDueDate: LocalDate | null = null;
  let isolatedSince: LocalDate | null = null;
  let lastPaidOn: LocalDate | null = null;
  if (!isWo) {
    const state = legacyState(get("expired"), today);
    if (state.kind === "error") {
      issues.error(where("expired"), state.message, code);
      return null;
    }
    if (state.kind === "fasum") {
      isFasum = true;
      if (state.blank) {
        issues.warn(
          where("expired"),
          'Expired kosong: dianggap FASUM (tidak ditagih) sesuai aturan migrasi, padahal rumus lama sheet menganggapnya ISOLIR. Isi "-" untuk FASUM atau tanggal untuk pelanggan berbayar',
          code,
        );
      }
    } else {
      nextDueDate = state.expired;
      if (state.isolated) {
        status = "isolated";
        isolatedSince = state.expired;
        if (isPastIsolationDeadline(state.expired, today)) {
          issues.warn(where("expired"), `Isolir sejak ${state.expired}, sudah lewat masa isolir 3 bulan (kandidat cabut)`, code);
        }
      }
      if (diffDays(today, state.expired) > MAX_DUE_AHEAD_DAYS) {
        issues.warn(where("expired"), `Expired ${state.expired} lebih dari setahun ke depan; periksa tahunnya`, code);
      }
      if (psbDate && compareDates(state.expired, psbDate) < 0) issues.warn(where("expired"), `Expired ${state.expired} lebih awal dari tanggal PSB ${psbDate}`, code);
    }
    const sheetStatus = text(get("status"))?.toUpperCase() ?? null;
    if (sheetStatus === "FASUM" && !isFasum) issues.warn(where("status"), "Status sheet FASUM tetapi kolom Expired berisi tanggal; dipakai tanggal Expired", code);
    if (isFasum && sheetStatus && sheetStatus !== "FASUM") issues.warn(where("status"), `Status sheet "${sheetStatus}" tetapi Expired kosong/"-"; dianggap FASUM`, code);

    lastPaidOn = localDate(get("paidAt"));
    if (lastPaidOn && compareDates(lastPaidOn, today) > 0) issues.warn(where("paidAt"), `Tanggal Pembayaran Diterima ${lastPaidOn} di masa depan`, code);
    if (lastPaidOn && nextDueDate && compareDates(lastPaidOn, nextDueDate) > 0) {
      issues.warn(where("paidAt"), `Pembayaran diterima ${lastPaidOn} setelah Expired ${nextDueDate}; Expired belum diperbarui?`, code);
    }
  }

  // WO yang tidak pernah divalidasi (teknisi lupa mengirim form) dianggap sudah AKTIF sejak tanggal PSB
  let activeSincePsb = false;
  if (isWo) {
    if (!psbCell) {
      issues.warn(where("psb"), "WO tanpa Tanggal PSB: tetap menunggu pemasangan (tidak bisa diaktifkan tanpa tanggal)", code);
    } else if (compareDates(psbCell, today) > 0) {
      issues.warn(where("psb"), `Tanggal PSB ${psbCell} di masa depan: WO tetap menunggu pemasangan`, code);
    } else {
      activeSincePsb = true;
      status = "active";
      nextDueDate = firstDueDate(psbCell, ctx.cycleDays);
      if (compareDates(nextDueDate, today) <= 0) {
        status = "isolated";
        isolatedSince = nextDueDate;
      }
      issues.info(
        where("psb"),
        `WO belum divalidasi dimigrasi sebagai pelanggan ${status === "active" ? "AKTIF" : "ISOLIR (jatuh tempo sudah lewat)"} sejak PSB ${psbCell}; jatuh tempo ${nextDueDate} (PSB + ${ctx.cycleDays} hari)`,
        code,
      );
    }
  }

  // ----- ONU -----
  const onuRaw = get("onu");
  let onuIndex: number | null = null;
  if (text(onuRaw) !== null) {
    const n = number(onuRaw);
    if (n !== null && Number.isInteger(n) && n >= 1 && n <= 128) onuIndex = n;
    else issues.warn(where("onu"), `Nomor ONU "${text(onuRaw)}" tidak valid (1-128), dikosongkan`, code);
  } else if (!isWo) {
    issues.warn(where("onu"), "Nomor ONU kosong", code);
  }
  const onu = readOnu(get("sn"), text(get("model")), where("sn"), where("model"), isWo, ctx, code);

  const cable = length(get("cable"));
  if (cable.invalid) issues.warn(where("cable"), `Kabel terpakai "${text(get("cable"))}" tidak wajar, diabaikan`, code);

  return {
    code,
    origin: layout.origin,
    name,
    phone: phone.value,
    address: text(get("address")),
    ...location,
    closingByLabel: text(get("closing")),
    cashbackProgram: cashback,
    notes: text(get("notes")),
    packageName,
    sheetPrice: isFasum ? null : rupiah(get("price")),
    status,
    isFasum,
    nextDueDate,
    isolatedSince,
    psbDate,
    activatedAt: (!isWo || activeSincePsb) && psbDate ? wibMidnight(psbDate) : null,
    lastPaidOn,
    odpCode,
    odpPort: port,
    areaShortCode: parsed.areaShort,
    ponKey: `${parsed.areaShort} ${parsed.ponCode}`,
    ponCode: parsed.ponCode,
    onuIndex,
    onu,
    txDbm: dbm(get("tx"), issues, where("tx"), code),
    rxDbm: dbm(get("rx"), issues, where("rx"), code),
    measuredAt: psbDate ? wibMidnight(psbDate) : null,
    installerName: text(get("installer")),
    cableUsedM: cable.meters,
    attachments: attachmentsOf(row, layout.photos),
    source: { sheet: layout.sheet, row: r, cols },
  };
}

type LegacyState =
  | { kind: "fasum"; blank: boolean }
  | { kind: "dated"; expired: LocalDate; isolated: boolean }
  | { kind: "error"; message: string };

/** Rumus "Status Customer" sheet lama, dihitung ulang terhadap `today`. */
export function legacyState(expiredCell: Cell, today: LocalDate): LegacyState {
  if (isBlank(expiredCell)) return { kind: "fasum", blank: true };
  if (typeof expiredCell === "string" && FASUM_MARKERS.has(expiredCell.trim().toLowerCase())) return { kind: "fasum", blank: false };
  const expired = localDate(expiredCell);
  if (!expired) return { kind: "error", message: `Tanggal Expired "${text(expiredCell) ?? String(expiredCell)}" tidak bisa dibaca` };
  return { kind: "dated", expired, isolated: compareDates(expired, today) <= 0 };
}

function wibMidnight(d: LocalDate): Date {
  return new Date(`${d}T00:00:00+07:00`);
}

/**
 * Koordinat rumah (atau titik lain, lewat `label`); lintang tanpa tanda minus diperbaiki bila hasilnya dekat
 * area layanan. Dipakai juga oleh migrasi lead & work order.
 */
export function customerLocation(
  raw: Cell,
  ctx: { issues: Issues; reference: LatLng },
  where: string,
  ref: string,
  label = "rumah",
): { location: LatLng | null; locationRaw: string | null } {
  const { issues, reference } = ctx;
  const s = text(raw);
  if (!s) {
    issues.warn(where, `Koordinat ${label} kosong`, ref);
    return { location: null, locationRaw: null };
  }
  const p = parseCoordinate(s, reference);
  if (!p) {
    issues.warn(where, `Koordinat ${label} tidak bisa dibaca, dikosongkan`, ref);
    return { location: null, locationRaw: s };
  }
  let point: LatLng = { lat: p.lat, lng: p.lng };
  // Lintang positif yang jauh dari area layanan, padahal versi negatifnya dekat: tanda minus terlupa
  const flipped = { lat: -p.lat, lng: p.lng };
  if (
    p.lat > 0 &&
    distanceMeters(point, reference) > FAR_FROM_REFERENCE_M &&
    isInIndonesia(flipped) &&
    distanceMeters(flipped, reference) <= FAR_FROM_REFERENCE_M
  ) {
    issues.warn(where, `Lintang koordinat ${label} tanpa tanda minus; dibaca sebagai lintang selatan (dekat area layanan)`, ref);
    point = flipped;
  } else if (!p.inIndonesia) {
    issues.warn(where, `Koordinat ${label} di luar Indonesia, dikosongkan`, ref);
    return { location: null, locationRaw: s };
  }
  const d = distanceMeters(point, reference);
  if (d > FAR_FROM_REFERENCE_M) issues.warn(where, `Koordinat ${label} berjarak ${Math.round(d / 1000)} km dari titik referensi; periksa`, ref);
  if (p.source === "pluscode") issues.info(where, `Plus Code ${label} dibaca memakai titik referensi`, ref);
  return { location: point, locationRaw: s };
}

function readOnu(snCell: Cell, modelText: string | null, snWhere: string, modelWhere: string, isWo: boolean, ctx: Context, ref: string): PlannedOnu | null {
  const { issues, stock } = ctx;
  const sn = gponSn(snCell);
  if (sn.invalid) {
    issues.warn(snWhere, `SN ONU "${text(snCell)}" tidak valid; ONU tidak dimigrasi`, ref);
    return null;
  }
  if (!sn.value) {
    if (!isWo) issues.warn(snWhere, "SN ONU kosong; ONU tidak dimigrasi", ref);
    return null;
  }
  const st = stock.get(sn.value) ?? null;
  if (!st) {
    issues.info(snWhere, `SN ${sn.value} tidak ada di stok ONT; bila ONU belum ada di database, dibuat dengan kode aset sementara MIG-${sn.value}`, ref);
  } else {
    if (st.sheet === SHEET_MASTER_ONT && st.status && st.status.toLowerCase() !== "keluar") {
      issues.warn(st.where, `SN ${sn.value} terpasang di pelanggan ${ref} tetapi status stok "${st.status}" (seharusnya Keluar)`, ref);
    }
    if (modelText && st.model && modelKey(modelText) !== modelKey(st.model)) {
      issues.warn(modelWhere, `Versi Modem "${modelText}" berbeda dengan model di stok (${st.where}: "${st.model}"); dipakai Versi Modem`, ref);
    }
  }
  if (!modelText && !st?.model) issues.warn(modelWhere, "Versi Modem kosong dan model tidak ada di stok", ref);
  return {
    sn: sn.value,
    modelText,
    stockModel: st?.model ?? null,
    assetCode: st?.assetCode ?? null,
    receivedAt: st?.receivedAt ?? null,
    issuedAt: st?.issuedAt ?? null,
  };
}

function attachmentsOf(row: Row, columns: PhotoColumn[]): PlannedAttachment[] {
  const out: PlannedAttachment[] = [];
  for (const [kind, owner, col] of columns) {
    const u = url(cell(row, col));
    if (u && !out.some((a) => a.url === u)) out.push({ owner, kind, url: u });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Duplikat di dalam rencana

function mergeAndCheckDuplicates(active: PlannedCustomer[], workOrders: PlannedCustomer[], issues: Issues): PlannedCustomer[] {
  const out: PlannedCustomer[] = [];
  const byCode = new Map<string, PlannedCustomer>();
  for (const c of [...active, ...workOrders]) {
    const prev = byCode.get(c.code);
    if (prev) {
      if (prev.origin === "active" && c.origin === "wo") {
        issues.info(cellOf(c, "code"), `ID sudah ada di ${SHEET_ACTIVE} (${cellOf(prev, "code")}): WO ini dianggap sudah divalidasi dan dilewati`, c.code);
      } else {
        issues.error(cellOf(c, "code"), `ID pelanggan ganda dengan ${cellOf(prev, "code")}`, c.code);
      }
      continue;
    }
    byCode.set(c.code, c);
    out.push(c);
  }

  const byPort = new Map<string, PlannedCustomer>();
  const bySlot = new Map<string, PlannedCustomer>();
  const bySn = new Map<string, PlannedCustomer>();
  const byName = new Map<string, PlannedCustomer>();
  const byPhone = new Map<string, PlannedCustomer>();
  for (const c of out) {
    const portKey = `${c.odpCode}#${c.odpPort}`;
    const samePort = byPort.get(portKey);
    if (samePort) issues.error(cellOf(c, "port"), `Port ${c.odpCode}/${c.odpPort} juga dipakai ID ${samePort.code} (${cellOf(samePort, "port")})`, c.code);
    else byPort.set(portKey, c);

    if (c.onuIndex !== null) {
      const slotKey = `${c.ponKey}#${c.onuIndex}`;
      const sameSlot = bySlot.get(slotKey);
      if (sameSlot) issues.error(cellOf(c, "onu"), `Nomor ONU ${c.onuIndex} di PON ${c.ponKey} juga dipakai ID ${sameSlot.code} (${cellOf(sameSlot, "onu")})`, c.code);
      else bySlot.set(slotKey, c);
    }
    if (c.onu) {
      const sameSn = bySn.get(c.onu.sn);
      if (sameSn) issues.error(cellOf(c, "sn"), `SN ${c.onu.sn} juga dipakai ID ${sameSn.code} (${cellOf(sameSn, "sn")})`, c.code);
      else bySn.set(c.onu.sn, c);
    }

    // Nama / nomor telepon sama: bisa pelanggan dengan 2 layanan, bisa juga data ganda
    const nameKey = c.name.toLowerCase();
    const sameName = byName.get(nameKey);
    if (sameName) issues.warn(cellOf(c, "name"), `Nama pelanggan sama dengan ID ${sameName.code} (${cellOf(sameName, "name")}); pastikan bukan data ganda`, c.code);
    else byName.set(nameKey, c);
    if (c.phone) {
      const samePhone = byPhone.get(c.phone);
      if (samePhone) issues.warn(cellOf(c, "phone"), `Nomor telepon sama dengan ID ${samePhone.code} (${cellOf(samePhone, "phone")})`, c.code);
      else byPhone.set(c.phone, c);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Form pemasangan baru ("F. Pem Baru"): program cashback & foto KTP.
// Form tidak punya ID pelanggan, jadi baris dicocokkan lewat nomor telepon.

function readPsbForm(rows: Row[], customers: PlannedCustomer[], issues: Issues): void {
  const cashCol = findHeaderColumn(rows, 1, "cashback");
  const ktpCol = findHeaderColumn(rows, 1, "ktp");
  const phoneCol = findHeaderColumn(rows, 1, "whatsapp");
  if (!phoneCol || (!cashCol && !ktpCol)) return;
  const byPhone = new Map<string, PlannedCustomer[]>();
  for (const c of customers) if (c.phone) byPhone.set(c.phone, [...(byPhone.get(c.phone) ?? []), c]);

  for (let i = 1; i < rows.length; i++) {
    // Jawaban form selalu punya Timestamp; baris contoh/catatan di bawah header dilewati
    if (!wibInstant(cell(rows[i], "A"))) continue;
    const phone = msisdn(cell(rows[i], phoneCol)).value;
    const matches = phone ? (byPhone.get(phone) ?? []) : [];
    const matchProblem = (what: string) =>
      matches.length ? `${what} cocok dengan ${matches.length} pelanggan (nomor telepon sama); tidak dipakai` : `${what} tidak bisa dicocokkan ke pelanggan lewat nomor telepon; tidak dipakai`;

    // Program cashback
    const answer = cashCol ? text(cell(rows[i], cashCol)) : null;
    if (cashCol && answer && yesNo(answer) !== false) {
      const where = at(SHEET_PSB_FORM, cashCol, i + 1);
      if (matches.length !== 1) {
        issues.warn(where, matchProblem("Jawaban cashback"));
      } else {
        const c = matches[0]!;
        if (c.cashbackProgram && c.cashbackProgram !== answer) {
          issues.warn(where, `Jawaban cashback berbeda dengan ${cellOf(c, "cashback")}; dipakai isian sheet pelanggan`, c.code);
        } else {
          if (!c.cashbackProgram) issues.info(where, "Program cashback diambil dari form pemasangan (cocok lewat nomor telepon)", c.code);
          c.cashbackProgram = answer;
        }
      }
    }

    // Foto KTP: lampiran pelanggan (isinya hanya bisa dibuka owner, super admin, admin & kasir)
    if (ktpCol) {
      const raw = text(cell(rows[i], ktpCol));
      if (!raw) continue;
      const where = at(SHEET_PSB_FORM, ktpCol, i + 1);
      const link = url(cell(rows[i], ktpCol));
      if (!link) {
        issues.warn(where, "Foto KTP bukan tautan yang valid; tidak dimigrasi");
      } else if (matches.length !== 1) {
        issues.warn(where, matchProblem("Foto KTP"));
      } else {
        const c = matches[0]!;
        if (!c.attachments.some((a) => a.owner === "customer" && a.kind === "ktp" && a.url === link)) {
          c.attachments.push({ owner: "customer", kind: "ktp", url: link });
          issues.info(where, "Foto KTP diambil dari form pemasangan (cocok lewat nomor telepon)", c.code);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Cek silang: ID pelanggan per port di DB ODP

interface OdpPortId {
  code: string;
  odpCode: string;
  port: number;
  where: string;
}

function readOdpPortIds(rows: Row[], issues: Issues): OdpPortId[] {
  const out: OdpPortId[] = [];
  for (let i = 8; i < rows.length; i++) {
    const row = rows[i]!;
    const odpCode = text(cell(row, "F"));
    if (!odpCode) continue;
    ODP_CUSTOMER_COLS.forEach((col, p) => {
      const raw = cell(row, col);
      const code = customerCode(raw);
      const where = at(SHEET_ODP, col, i + 1);
      if (!code) {
        if (text(raw) !== null) issues.warn(where, `ID pelanggan "${text(raw)}" di port bukan angka, diabaikan`, odpCode);
        return;
      }
      out.push({ code, odpCode, port: p + 1, where });
    });
  }
  return out;
}

function crossCheckOdpPorts(customers: PlannedCustomer[], portIds: OdpPortId[], issues: Issues): void {
  const byPort = new Map<string, OdpPortId>();
  const byCode = new Map<string, OdpPortId[]>();
  for (const p of portIds) {
    byPort.set(`${p.odpCode}#${p.port}`, p);
    const list = byCode.get(p.code) ?? [];
    list.push(p);
    byCode.set(p.code, list);
  }
  for (const [code, list] of byCode) {
    for (const extra of list.slice(1)) issues.warn(extra.where, `ID ${code} juga tercatat di ${list[0]!.where}`, extra.odpCode);
  }

  const planned = new Set(customers.map((c) => c.code));
  for (const c of customers) {
    const atPort = byPort.get(`${c.odpCode}#${c.odpPort}`);
    if (atPort && atPort.code !== c.code) {
      issues.error(cellOf(c, "port"), `${SHEET_ODP} (${atPort.where}) mencatat port ${c.odpCode}/${c.odpPort} untuk ID ${atPort.code}, bukan ${c.code}`, c.code);
      continue;
    }
    if (atPort) continue;
    const elsewhere = byCode.get(c.code)?.[0];
    if (elsewhere) {
      issues.error(
        cellOf(c, "port"),
        `${SHEET_ODP} (${elsewhere.where}) mencatat ID ini di ${elsewhere.odpCode} port ${elsewhere.port}, bukan ${c.odpCode} port ${c.odpPort}`,
        c.code,
      );
    } else {
      issues.warn(cellOf(c, "port"), `Pelanggan tanpa port: ID tidak tercatat di ${SHEET_ODP} (${c.odpCode} port ${c.odpPort} kosong)`, c.code);
    }
  }
  for (const p of portIds) {
    if (!planned.has(p.code)) {
      issues.warn(p.where, `Port tanpa pelanggan: ID ${p.code} di port ${p.port} tidak ada di ${SHEET_ACTIVE} maupun ${SHEET_WO}`, p.odpCode);
    }
  }
}

// ---------------------------------------------------------------------------
// Cek silang: LOG Payment

interface PaymentRow {
  code: string;
  paidOn: LocalDate | null;
  /** Sel ID pelanggan. */
  where: string;
  /** Sel tanggal bayar. */
  dateWhere: string;
}

function readPayments(rows: Row[], issues: Issues): PaymentRow[] {
  const out: PaymentRow[] = [];
  for (let i = 8; i < rows.length; i++) {
    const row = rows[i]!;
    const raw = cell(row, "B");
    const code = customerCode(raw);
    const where = at(SHEET_PAYMENTS, "B", i + 1);
    const dateWhere = at(SHEET_PAYMENTS, "C", i + 1);
    if (!code) {
      if (text(raw) !== null) issues.warn(where, `ID pelanggan "${text(raw)}" bukan angka, baris pembayaran diabaikan`);
      continue;
    }
    const paidOn = localDate(cell(row, "C"));
    if (!paidOn) issues.warn(dateWhere, "Tanggal pembayaran tidak terbaca", code);
    out.push({ code, paidOn, where, dateWhere });
  }
  return out;
}

function crossCheckPayments(customers: PlannedCustomer[], payments: PaymentRow[], today: LocalDate, issues: Issues): void {
  if (!payments.length) return;
  const byCode = new Map<string, PaymentRow[]>();
  for (const p of payments) {
    const list = byCode.get(p.code) ?? [];
    list.push(p);
    byCode.set(p.code, list);
    if (p.paidOn && compareDates(p.paidOn, today) > 0) issues.warn(p.dateWhere, `Tanggal pembayaran ${p.paidOn} di masa depan`, p.code);
  }
  const planned = new Map(customers.map((c) => [c.code, c]));
  for (const [code, list] of byCode) {
    if (!planned.has(code)) {
      issues.warn(
        list[0]!.where,
        `ID ${code} punya ${list.length} pembayaran di ${SHEET_PAYMENTS} tetapi tidak ada di ${SHEET_ACTIVE} maupun ${SHEET_WO} (pelanggan berhenti atau salah ketik?)`,
        code,
      );
    }
  }
  for (const c of customers) {
    if (c.origin !== "active") continue;
    const list = byCode.get(c.code) ?? [];
    if (!c.isFasum && !list.length) issues.warn(cellOf(c, "code"), `Pelanggan berbayar tanpa catatan di ${SHEET_PAYMENTS}`, c.code);
    if (c.isFasum && list.length) issues.warn(cellOf(c, "code"), `Pelanggan FASUM punya ${list.length} pembayaran di ${SHEET_PAYMENTS}`, c.code);
    const last = list.reduce<PaymentRow | null>((m, p) => (p.paidOn && (!m?.paidOn || compareDates(p.paidOn, m.paidOn) > 0) ? p : m), null);
    if (c.lastPaidOn && last?.paidOn && last.paidOn !== c.lastPaidOn) {
      issues.warn(cellOf(c, "paidAt"), `Pembayaran Diterima ${c.lastPaidOn} berbeda dengan pembayaran terakhir di ${SHEET_PAYMENTS} (${last.paidOn}, ${last.where})`, c.code);
    }
  }
}

// ---------------------------------------------------------------------------
// Cek silang: Registrasi Customer PSB (blok "Customer ID" + "No Port OLT")

function crossCheckRegistration(rows: Row[], customers: PlannedCustomer[], issues: Issues): void {
  const byCode = new Map(customers.map((c) => [c.code, c]));
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const idCol = row.findIndex((v) => headerText(v) === "customer id");
    const portCol = row.findIndex((v) => headerText(v).startsWith("no port olt"));
    if (idCol < 0 || portCol < 0) continue;
    const planCol = row.findIndex((v) => headerText(v).startsWith("subscribe plan"));
    for (let j = i + 1; j < rows.length; j++) {
      const data = rows[j] ?? [];
      const code = customerCode(data[idCol] ?? null);
      if (!code) break;
      const where = (col: number) => at(SHEET_REGISTRATION, colLetters(col), j + 1);
      const c = byCode.get(code);
      if (!c) {
        issues.warn(where(idCol), `ID ${code} tidak ada di ${SHEET_ACTIVE} maupun ${SHEET_WO}`, code);
        continue;
      }
      const portText = text(data[portCol] ?? null);
      const expected = ponCodeToCli(c.ponCode);
      if (portText && portText.replace(/^gpon-olt_/i, "").replace(/\./g, "/") !== expected) {
        issues.warn(where(portCol), `No Port OLT "${portText}" berbeda dengan PON area ODP ${c.odpCode} (${expected})`, code);
      }
      const planText = planCol >= 0 ? text(data[planCol] ?? null) : null;
      if (planText && modelKey(planText) !== modelKey(c.packageName)) {
        issues.warn(where(planCol), `Paket "${planText}" berbeda dengan paket di sheet pelanggan ("${c.packageName}")`, code);
      }
    }
  }
}

/** Form Instalasi Pelanggan belum dipakai di sheet lama; laporkan bila ternyata ada jawaban. */
function checkInstallForm(rows: Row[], issues: Issues): void {
  const answers = rows.slice(1).filter((r) => r.some((v) => text(v) !== null)).length;
  if (answers) issues.warn(at(SHEET_INSTALL_FORM, "A", 2), `${answers} jawaban ${SHEET_INSTALL_FORM} belum dipetakan dan tidak dimigrasi`);
}

// ---------------------------------------------------------------------------
// Stok ONT, paket, pilihan modem

function readStock(masterRows: Row[], inputRows: Row[], issues: Issues): Map<string, StockOnt> {
  const map = new Map<string, StockOnt>();
  const assetOwners = new Map<string, string>();
  for (let i = 2; i < masterRows.length; i++) {
    const row = masterRows[i]!;
    const snText = text(cell(row, "E"));
    if (!snText) continue;
    const where = at(SHEET_MASTER_ONT, "E", i + 1);
    const sn = normalizeGponSn(snText);
    const prev = map.get(sn);
    if (prev) {
      issues.warn(where, `SN ${sn} ganda di ${SHEET_MASTER_ONT} (${prev.where})`);
      continue;
    }
    let assetCode = text(cell(row, "B"));
    if (assetCode) {
      const owner = assetOwners.get(assetCode.toUpperCase());
      if (owner) {
        issues.warn(at(SHEET_MASTER_ONT, "B", i + 1), `Kode aset ${assetCode} ganda dengan ${owner}; SN ini memakai kode sementara`);
        assetCode = null;
      } else {
        assetOwners.set(assetCode.toUpperCase(), at(SHEET_MASTER_ONT, "B", i + 1));
      }
    }
    map.set(sn, {
      assetCode,
      model: text(cell(row, "C")),
      status: text(cell(row, "H")),
      receivedAt: localDate(cell(row, "I")),
      issuedAt: localDate(cell(row, "J")),
      where,
      sheet: SHEET_MASTER_ONT,
    });
  }
  // INPUT DATA ONT: hanya untuk SN yang belum tercatat di MASTER (model cadangan, tanpa kode aset)
  for (let i = 1; i < inputRows.length; i++) {
    const row = inputRows[i]!;
    const snText = text(cell(row, "D"));
    if (!snText) continue;
    const sn = normalizeGponSn(snText);
    if (map.has(sn)) continue;
    map.set(sn, {
      assetCode: null,
      model: text(cell(row, "B")),
      status: text(cell(row, "G")),
      receivedAt: localDate(cell(row, "H")),
      issuedAt: null,
      where: at(SHEET_INPUT_ONT, "D", i + 1),
      sheet: SHEET_INPUT_ONT,
    });
  }
  return map;
}

function readPackages(rows: Row[]): SheetPackage[] {
  const out: SheetPackage[] = [];
  for (let i = 4; i < rows.length; i++) {
    const name = text(cell(rows[i], "B"));
    if (name) out.push({ name, price: rupiah(cell(rows[i], "C")), where: at(SHEET_PACKAGES, "B", i + 1) });
  }
  return out;
}

function readModemOptions(rows: Row[], issues: Issues): CustomerPlan["modemOptions"] {
  const out: CustomerPlan["modemOptions"] = [];
  for (let i = 3; i < rows.length; i++) {
    const value = text(cell(rows[i], "C"));
    if (!value) continue;
    const where = at(SHEET_BANK, "C", i + 1);
    // Pilihan yang berisi serial number berarti salah isi (SN masuk ke daftar model)
    if (looksLikeSerialNumber(value)) issues.warn(where, `Pilihan Versi Modem "${value}" tampak seperti serial number, bukan model; periksa isian Bank Name`);
    out.push({ value, where });
  }
  return out;
}
