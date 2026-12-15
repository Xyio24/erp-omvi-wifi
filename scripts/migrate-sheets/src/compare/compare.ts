/**
 * Perbandingan spreadsheet vs database ERP untuk parallel run. SEMUA fungsi di sini murni (tanpa database, tanpa
 * berkas): masukannya data dari sheet (rencana hasil extract) dan data dari ERP (dibaca read-only oleh erp.ts),
 * keluarannya daftar selisih beserta dugaan penyebab. Tidak ada yang ditulis ke mana pun.
 */
import { addDays, compareDates, diffDays, type LocalDate } from "@omvi/core";

// ---------------------------------------------------------------------------
// Pelanggan: status & jatuh tempo

/** Kelas status yang dibandingkan: "aktif" / "isolir" / "fasum" (+ kelas lain yang bisa muncul di salah satu sisi). */
export type StatusClass = "aktif" | "isolir" | "fasum" | "menunggu_pasang" | "ditangguhkan" | "berhenti";

export const STATUS_LABELS: Record<StatusClass, string> = {
  aktif: "aktif",
  isolir: "isolir",
  fasum: "fasum",
  menunggu_pasang: "menunggu pasang",
  ditangguhkan: "ditangguhkan",
  berhenti: "berhenti",
};

export interface SheetCustomer {
  code: string;
  cls: StatusClass;
  nextDueDate: LocalDate | null;
  /** Sel Expired di sheet (untuk laporan). */
  where: string;
}

export interface ErpCustomer {
  code: string;
  cls: StatusClass;
  nextDueDate: LocalDate | null;
  /** Isolir ditunda sampai tanggal ini (dihormati penagihan). */
  deferredUntil: LocalDate | null;
  /** Pembayaran terakhir yang tidak dibatalkan di ERP (tanggal WIB + sumbernya), untuk petunjuk penyebab. */
  lastPaymentOn: LocalDate | null;
  lastPaymentSource: string | null;
}

export type CustomerDiffKind = "missing_in_erp" | "missing_in_sheet" | "status" | "due_date";

export interface CustomerDiff {
  kind: CustomerDiffKind;
  code: string;
  sheet: string;
  erp: string;
  cause: string;
}

export interface CustomerCompareOptions {
  today: LocalDate;
  cycleDays: number;
  /** Mode isolir di ERP (pengaturan isolation.mode). */
  isolationMode: "manual" | "auto";
}

export interface CustomerCompareResult {
  sheetCount: number;
  erpCount: number;
  matched: number;
  /** Jumlah pelanggan menurut kelas status di tiap sisi (hanya yang ada di kedua sisi). */
  byStatus: Record<string, { sheet: number; erp: number }>;
  diffs: CustomerDiff[];
}

const fmtDue = (d: LocalDate | null) => d ?? "-";

export function compareCustomers(sheet: readonly SheetCustomer[], erp: readonly ErpCustomer[], opts: CustomerCompareOptions): CustomerCompareResult {
  const sheetByCode = new Map(sheet.map((c) => [c.code, c]));
  const erpByCode = new Map(erp.map((c) => [c.code, c]));
  const diffs: CustomerDiff[] = [];
  const byStatus: CustomerCompareResult["byStatus"] = {};
  const bump = (cls: StatusClass, side: "sheet" | "erp") => {
    const label = STATUS_LABELS[cls];
    const e = (byStatus[label] ??= { sheet: 0, erp: 0 });
    e[side]++;
  };
  let matched = 0;

  for (const s of sheet) {
    const e = erpByCode.get(s.code);
    if (!e) {
      diffs.push({
        kind: "missing_in_erp",
        code: s.code,
        sheet: `${STATUS_LABELS[s.cls]}, jatuh tempo ${fmtDue(s.nextDueDate)}`,
        erp: "tidak ada",
        cause: "Pelanggan ada di sheet tetapi belum ada di ERP: migrasi pelanggan belum dijalankan ulang untuk baris ini, ID salah ketik, atau pelanggan baru yang hanya dicatat di sheet",
      });
      continue;
    }
    matched++;
    bump(s.cls, "sheet");
    bump(e.cls, "erp");
    if (s.cls !== e.cls) diffs.push({ kind: "status", code: s.code, sheet: STATUS_LABELS[s.cls], erp: STATUS_LABELS[e.cls], cause: statusCause(s, e, opts) });
    // Jatuh tempo hanya bermakna untuk layanan yang ditagih di kedua sisi
    const billable = (c: { cls: StatusClass }) => c.cls !== "fasum" && c.cls !== "berhenti" && c.cls !== "menunggu_pasang";
    if (billable(s) && billable(e) && s.nextDueDate && e.nextDueDate && s.nextDueDate !== e.nextDueDate) {
      diffs.push({ kind: "due_date", code: s.code, sheet: s.nextDueDate, erp: e.nextDueDate, cause: dueCause(s.nextDueDate, e, opts) });
    }
  }
  for (const e of erp) {
    if (sheetByCode.has(e.code)) continue;
    if (e.cls === "berhenti") continue; // pelanggan berhenti wajar tidak ada di sheet aktif
    diffs.push({
      kind: "missing_in_sheet",
      code: e.code,
      sheet: "tidak ada",
      erp: `${STATUS_LABELS[e.cls]}, jatuh tempo ${fmtDue(e.nextDueDate)}`,
      cause: "Pelanggan ada di ERP tetapi tidak ada di sheet: pelanggan baru dari PSB yang dibuat di ERP, atau barisnya sudah dihapus dari sheet",
    });
  }
  return { sheetCount: sheet.length, erpCount: erp.filter((e) => e.cls !== "berhenti").length, matched, byStatus, diffs };
}

function statusCause(s: SheetCustomer, e: ErpCustomer, opts: CustomerCompareOptions): string {
  if (s.cls === "isolir" && e.cls === "aktif") {
    if (e.deferredUntil && compareDates(e.deferredUntil, opts.today) >= 0) return `Isolir ditunda di ERP sampai ${e.deferredUntil}; sheet menghitung isolir otomatis dari kolom Expired`;
    if (e.nextDueDate && s.nextDueDate && compareDates(e.nextDueDate, s.nextDueDate) > 0) {
      return "Pembayaran sudah dicatat di ERP (jatuh tempo ERP lebih jauh) tetapi belum di LOG Payment/kolom Expired sheet";
    }
    return opts.isolationMode === "manual"
      ? "Mode isolir ERP masih manual: sheet menghitung isolir otomatis dari kolom Expired, di ERP admin belum menekan Isolir"
      : "Sheet sudah lewat jatuh tempo tetapi ERP belum mengisolir: cek job isolir harian & penundaan";
  }
  if (s.cls === "aktif" && e.cls === "isolir") {
    if (e.nextDueDate && s.nextDueDate && compareDates(s.nextDueDate, e.nextDueDate) > 0) {
      return "Pembayaran sudah dicatat di sheet (Expired lebih jauh) tetapi belum di ERP, sehingga layanan masih terisolir di ERP";
    }
    return "Layanan diisolir di ERP (manual) padahal Expired di sheet belum lewat: periksa alasan isolir di riwayat layanan";
  }
  if (s.cls === "fasum" || e.cls === "fasum") {
    return "Penanda fasum berbeda: di sheet fasum ditandai dengan kolom Expired kosong atau \"-\", di ERP dengan tanda fasum pada layanan";
  }
  if (e.cls === "berhenti") return "Layanan sudah dihentikan (dicabut) di ERP tetapi barisnya masih ada di sheet";
  if (s.cls === "menunggu_pasang" && e.cls === "aktif") return "WO PSB sudah divalidasi di ERP (layanan aktif) tetapi baris belum dipindah ke DB Pelanggan Active di sheet";
  if (s.cls === "aktif" && e.cls === "menunggu_pasang") return "Baris sudah di DB Pelanggan Active di sheet tetapi WO PSB belum divalidasi di ERP";
  if (e.cls === "ditangguhkan") return "Layanan ditangguhkan di ERP (status yang tidak ada di sheet)";
  return "Status berbeda tanpa penyebab yang dikenali: periksa riwayat layanan di ERP dan baris pelanggan di sheet";
}

function dueCause(sheetDue: LocalDate, e: ErpCustomer, opts: CustomerCompareOptions): string {
  const delta = diffDays(sheetDue, e.nextDueDate!); // positif = ERP lebih jauh
  const abs = Math.abs(delta);
  const parts: string[] = [];
  if (delta > 0) {
    parts.push(`ERP lebih jauh ${abs} hari: pembayaran sudah dicatat di ERP tetapi belum di LOG Payment/Expired sheet`);
    if (e.lastPaymentOn) parts.push(`pembayaran ERP terakhir ${e.lastPaymentOn} (${e.lastPaymentSource ?? "?"})`);
  } else {
    parts.push(`Sheet lebih jauh ${abs} hari: pembayaran dicatat di sheet tetapi belum di ERP (kasir masih memakai sheet?)`);
  }
  if (abs % opts.cycleDays !== 0) {
    parts.push(`selisih bukan kelipatan siklus ${opts.cycleDays} hari: kemungkinan tanggal diubah manual, nominal sebagian, atau tanggal migrasi memakai tanggal PSB`);
  } else if (abs >= opts.cycleDays * 2) {
    parts.push(`setara ${abs / opts.cycleDays} periode`);
  }
  return parts.join("; ");
}

// ---------------------------------------------------------------------------
// Pembayaran dalam satu periode

export interface PaymentLine {
  customerCode: string;
  paidOn: LocalDate;
  amount: number;
  /** Nama akun kas / metode (untuk laporan). */
  account: string | null;
  /** Sumber di ERP ("cashier", "psb", "gateway", "migration") atau alamat sel/baris di sheet. */
  ref: string;
  /** ERP: nominal normal bila nominal diisi manual. */
  normalAmount?: number | null;
}

export type PaymentDiffKind = "sheet_only" | "erp_only" | "amount";

export interface PaymentDiff {
  kind: PaymentDiffKind;
  customerCode: string;
  sheet: PaymentLine | null;
  erp: PaymentLine | null;
  cause: string;
}

export interface PaymentCompareResult {
  from: LocalDate;
  to: LocalDate;
  sheet: { count: number; total: number };
  erp: { count: number; total: number };
  matched: number;
  diffs: PaymentDiff[];
}

/** Selisih tanggal bayar yang masih dianggap pembayaran yang sama (input sheet sering terlambat 1-2 hari). */
export const PAYMENT_DATE_TOLERANCE_DAYS = 3;

export function comparePayments(
  sheet: readonly PaymentLine[],
  erp: readonly PaymentLine[],
  range: { from: LocalDate; to: LocalDate },
  knownErpCustomers: ReadonlySet<string>,
): PaymentCompareResult {
  const inRange = (p: PaymentLine) => compareDates(p.paidOn, range.from) >= 0 && compareDates(p.paidOn, range.to) <= 0;
  // Pencocokan memakai rentang yang diperlebar sebesar toleransi tanggal supaya pasangan di tepi periode tidak
  // terlepas; yang dilaporkan (jumlah, total, selisih) tetap hanya baris yang jatuh di periode asli.
  const wide = { from: addDays(range.from, -PAYMENT_DATE_TOLERANCE_DAYS), to: addDays(range.to, PAYMENT_DATE_TOLERANCE_DAYS) };
  const inWide = (p: PaymentLine) => compareDates(p.paidOn, wide.from) >= 0 && compareDates(p.paidOn, wide.to) <= 0;
  const sheetRows = sheet.filter(inRange);
  const erpRows = erp.filter(inRange);
  const sheetWide = sheet.filter(inWide);
  const erpWide = erp.filter(inWide);
  const sum = (rows: readonly PaymentLine[]) => rows.reduce((s, p) => s + p.amount, 0);
  // Baris dalam periode dipasangkan lebih dulu agar baris di tepi tidak "mencuri" pasangannya
  const byPriority = (a: PaymentLine, b: PaymentLine) => Number(inRange(b)) - Number(inRange(a)) || a.paidOn.localeCompare(b.paidOn);

  const diffs: PaymentDiff[] = [];
  let matched = 0;
  const codes = [...new Set([...sheetWide, ...erpWide].map((p) => p.customerCode))].sort();
  for (const code of codes) {
    const s = sheetWide.filter((p) => p.customerCode === code).sort(byPriority);
    const e = erpWide.filter((p) => p.customerCode === code).sort(byPriority);
    // Tahap 1: nominal sama dan tanggal berdekatan
    const sLeft: PaymentLine[] = [];
    const eLeft = [...e];
    for (const sp of s) {
      const i = eLeft.findIndex((ep) => ep.amount === sp.amount && Math.abs(diffDays(ep.paidOn, sp.paidOn)) <= PAYMENT_DATE_TOLERANCE_DAYS);
      if (i >= 0) {
        const [ep] = eLeft.splice(i, 1);
        if (inRange(sp) || inRange(ep!)) matched++;
      } else {
        sLeft.push(sp);
      }
    }
    // Tahap 2: sisanya dipasangkan menurut urutan tanggal bila tanggalnya berdekatan (nominal beda)
    const sPaired = new Set<PaymentLine>();
    for (const sp of sLeft) {
      const j = eLeft.findIndex((ep) => Math.abs(diffDays(ep.paidOn, sp.paidOn)) <= PAYMENT_DATE_TOLERANCE_DAYS);
      if (j < 0) continue;
      const ep = eLeft.splice(j, 1)[0]!;
      sPaired.add(sp);
      if (!inRange(sp) && !inRange(ep)) continue;
      diffs.push({ kind: "amount", customerCode: code, sheet: sp, erp: ep, cause: amountCause(sp, ep) });
    }
    for (const sp of sLeft) {
      if (sPaired.has(sp) || !inRange(sp)) continue;
      diffs.push({
        kind: "sheet_only",
        customerCode: code,
        sheet: sp,
        erp: null,
        cause: knownErpCustomers.has(code)
          ? "Ada di LOG Payment tetapi belum dicatat di ERP: kasir masih mencatat di sheet lama, atau pembayaran dicatat dengan tanggal/periode lain di ERP"
          : "Ada di LOG Payment tetapi pelanggannya tidak ada di ERP (lihat selisih pelanggan: ID salah ketik atau belum dimigrasi)",
      });
    }
    for (const ep of eLeft) {
      if (!inRange(ep)) continue;
      diffs.push({
        kind: "erp_only",
        customerCode: code,
        sheet: null,
        erp: ep,
        cause:
          ep.ref === "gateway"
            ? "Pembayaran lewat payment gateway: tidak pernah masuk LOG Payment di sheet"
            : ep.ref === "psb"
              ? "Pembayaran pertama dari validasi WO PSB di ERP: belum diinput ke LOG Payment"
              : ep.ref === "migration"
                ? "Hasil migrasi sebelumnya (MIG-...) yang tidak ada lagi di sheet: baris LOG Payment dihapus/diubah sesudah migrasi"
                : "Dicatat di ERP tetapi belum diinput ke LOG Payment: wajar bila sheet tidak lagi diisi selama parallel run",
      });
    }
  }
  return { from: range.from, to: range.to, sheet: { count: sheetRows.length, total: sum(sheetRows) }, erp: { count: erpRows.length, total: sum(erpRows) }, matched, diffs };
}

function amountCause(s: PaymentLine, e: PaymentLine): string {
  const delta = e.amount - s.amount;
  const base = `Nominal ERP ${delta > 0 ? "lebih besar" : "lebih kecil"} ${Math.abs(delta)}`;
  if (e.normalAmount != null) return `${base}: nominal diisi manual di ERP (nominal normal ${e.normalAmount}); pastikan alasan override benar`;
  return `${base} dari sheet: salah ketik nominal, pembayaran sebagian, atau diskon/biaya tambahan yang hanya dicatat di satu sisi`;
}

// ---------------------------------------------------------------------------
// Total kas per akun

export interface CashTotals {
  account: string;
  totalIn: number;
  totalOut: number;
}

export interface CashAccountDiff {
  account: string;
  sheet: { totalIn: number; totalOut: number; net: number } | null;
  erp: { totalIn: number; totalOut: number; net: number } | null;
  cause: string;
}

export interface CashCompareResult {
  from: LocalDate;
  to: LocalDate;
  /** Semua akun yang dibandingkan (selisih atau tidak). */
  accounts: { account: string; sheet: CashTotals | null; erp: CashTotals | null; same: boolean }[];
  diffs: CashAccountDiff[];
}

export function compareCash(sheet: readonly CashTotals[], erp: readonly CashTotals[], range: { from: LocalDate; to: LocalDate }): CashCompareResult {
  const names = [...new Set([...sheet.map((t) => t.account), ...erp.map((t) => t.account)])].sort();
  const sMap = new Map(sheet.map((t) => [t.account, t]));
  const eMap = new Map(erp.map((t) => [t.account, t]));
  const accounts: CashCompareResult["accounts"] = [];
  const diffs: CashAccountDiff[] = [];
  const net = (t: CashTotals | undefined) => (t ? { totalIn: t.totalIn, totalOut: t.totalOut, net: t.totalIn - t.totalOut } : null);
  for (const name of names) {
    const s = sMap.get(name);
    const e = eMap.get(name);
    const si = s?.totalIn ?? 0;
    const so = s?.totalOut ?? 0;
    const ei = e?.totalIn ?? 0;
    const eo = e?.totalOut ?? 0;
    const same = si === ei && so === eo;
    accounts.push({ account: name, sheet: s ?? null, erp: e ?? null, same });
    if (!same) diffs.push({ account: name, sheet: net(s), erp: net(e), cause: cashCause(name, s, e, si - ei, so - eo) });
  }
  return { from: range.from, to: range.to, accounts, diffs };
}

function cashCause(name: string, s: CashTotals | undefined, e: CashTotals | undefined, inDelta: number, outDelta: number): string {
  if (!s) return `Akun ${name} hanya ada di ERP: belum ada baris untuk akun ini di LOG UANG (atau namanya ditulis lain di sheet)`;
  if (!e) return `Akun ${name} hanya ada di LOG UANG: belum dibuat di ERP atau belum ada mutasi pada periode ini`;
  const parts: string[] = [];
  if (inDelta > 0) parts.push(`uang masuk di sheet lebih besar ${inDelta}: pembayaran/pemasukan di LOG UANG belum dicatat di ERP (cocokkan dengan selisih pembayaran)`);
  if (inDelta < 0) parts.push(`uang masuk di ERP lebih besar ${-inDelta}: pembayaran di ERP belum ditulis ke LOG UANG`);
  if (outDelta > 0) parts.push(`uang keluar di sheet lebih besar ${outDelta}: pengeluaran/fee/transfer keluar di LOG UANG belum dicatat di ERP`);
  if (outDelta < 0) parts.push(`uang keluar di ERP lebih besar ${-outDelta}: pengeluaran, fee, atau transfer antar akun di ERP belum ditulis ke LOG UANG`);
  return parts.join("; ");
}

// ---------------------------------------------------------------------------
// Stok

export interface StockItemLine {
  /** Kunci pencocokan: nama + merek, huruf kecil, spasi dirapikan. */
  key: string;
  name: string;
  brand: string | null;
  qty: number;
}

export interface StockItemDiff {
  kind: "qty" | "missing_in_erp" | "missing_in_sheet";
  name: string;
  brand: string | null;
  sheetQty: number | null;
  erpQty: number | null;
  cause: string;
}

export interface OntLine {
  sn: string;
  status: string;
}

export interface OntDiff {
  kind: "status" | "missing_in_erp" | "missing_in_sheet";
  sn: string;
  sheet: string;
  erp: string;
  cause: string;
}

export interface StockCompareResult {
  items: { sheet: number; erp: number; matched: number; diffs: StockItemDiff[] };
  onts: { sheet: number; erp: number; matched: number; byStatus: Record<string, { sheet: number; erp: number }>; diffs: OntDiff[] };
}

export const normalizeKey = (name: string, brand: string | null) => `${name.trim().replace(/\s+/g, " ").toLowerCase()}|${(brand ?? "").trim().replace(/\s+/g, " ").toLowerCase()}`;

const EPS = 1e-6;

export function compareStock(
  sheetItems: readonly (StockItemLine | { key: string; name: string; brand: string | null; qty: number | null })[],
  erpItems: readonly StockItemLine[],
  sheetOnts: readonly OntLine[],
  erpOnts: readonly OntLine[],
): StockCompareResult {
  const eMap = new Map(erpItems.map((i) => [i.key, i]));
  const sKeys = new Set<string>();
  const itemDiffs: StockItemDiff[] = [];
  let matchedItems = 0;
  for (const s of sheetItems) {
    sKeys.add(s.key);
    const e = eMap.get(s.key);
    if (!e) {
      itemDiffs.push({ kind: "missing_in_erp", name: s.name, brand: s.brand, sheetQty: s.qty, erpQty: null, cause: "Barang ada di sheet Stock Barang tetapi belum ada di master barang ERP: jalankan migrasi stok atau buat barangnya" });
      continue;
    }
    matchedItems++;
    if (s.qty === null) continue; // jumlah tidak diisi di sheet: tidak bisa dibandingkan
    if (Math.abs(s.qty - e.qty) > EPS) {
      const delta = e.qty - s.qty;
      itemDiffs.push({
        kind: "qty",
        name: s.name,
        brand: s.brand,
        sheetQty: s.qty,
        erpQty: e.qty,
        cause:
          delta < 0
            ? `Stok ERP lebih sedikit ${-delta}: pemakaian material WO yang sudah divalidasi di ERP belum dikurangkan di sheet, atau barang masuk di sheet belum dicatat di ERP`
            : `Stok ERP lebih banyak ${delta}: barang masuk/retur dicatat di ERP lebih dulu, atau pemakaian di sheet belum dicatat di ERP`,
      });
    }
  }
  for (const e of erpItems) {
    if (!sKeys.has(e.key)) {
      itemDiffs.push({ kind: "missing_in_sheet", name: e.name, brand: e.brand, sheetQty: null, erpQty: e.qty, cause: "Barang ada di ERP tetapi tidak ada di sheet Stock Barang: barang baru yang dibuat di ERP" });
    }
  }

  const sOnt = new Map(sheetOnts.map((o) => [o.sn.toUpperCase(), o.status]));
  const eOnt = new Map(erpOnts.map((o) => [o.sn.toUpperCase(), o.status]));
  const ontDiffs: OntDiff[] = [];
  const byStatus: StockCompareResult["onts"]["byStatus"] = {};
  const bump = (status: string, side: "sheet" | "erp") => ((byStatus[status] ??= { sheet: 0, erp: 0 })[side]++);
  for (const s of sheetOnts) bump(s.status, "sheet");
  for (const e of erpOnts) bump(e.status, "erp");
  let matchedOnts = 0;
  for (const [sn, status] of sOnt) {
    const e = eOnt.get(sn);
    if (e === undefined) {
      ontDiffs.push({ kind: "missing_in_erp", sn, sheet: status, erp: "tidak ada", cause: "ONT ada di MASTER DB ONT tetapi belum terdaftar di ERP: migrasi stok belum dijalankan ulang atau ONT baru dibeli" });
      continue;
    }
    matchedOnts++;
    if (e !== status) ontDiffs.push({ kind: "status", sn, sheet: status, erp: e, cause: ontStatusCause(status, e) });
  }
  for (const [sn, status] of eOnt) {
    if (!sOnt.has(sn)) ontDiffs.push({ kind: "missing_in_sheet", sn, sheet: "tidak ada", erp: status, cause: "ONT terdaftar di ERP (dari data pelanggan atau penerimaan barang) tetapi tidak ada di MASTER DB ONT" });
  }
  ontDiffs.sort((a, b) => a.sn.localeCompare(b.sn));
  itemDiffs.sort((a, b) => a.name.localeCompare(b.name));
  return {
    items: { sheet: sheetItems.length, erp: erpItems.length, matched: matchedItems, diffs: itemDiffs },
    onts: { sheet: sheetOnts.length, erp: erpOnts.length, matched: matchedOnts, byStatus, diffs: ontDiffs },
  };
}

function ontStatusCause(sheet: string, erp: string): string {
  if (sheet === "stock" && erp === "installed") return "ONU sudah dipasang di ERP (WO divalidasi / provisioning) tetapi masih tercatat stok di MASTER DB ONT";
  if (sheet === "installed" && erp === "stock") return "ONU dilepas/dikembalikan ke stok di ERP, atau sheet menandainya terpasang sebelum WO divalidasi di ERP";
  return "Status ONT berbeda: periksa riwayat perangkat di ERP dan baris MASTER DB ONT";
}

// ---------------------------------------------------------------------------
// Periode

/** Periode bawaan: 7 hari terakhir sampai hari ini (prosedur mingguan). */
export function defaultRange(today: LocalDate, days = 7): { from: LocalDate; to: LocalDate } {
  return { from: addDays(today, -(days - 1)), to: today };
}
