/**
 * Angka penting tiap langkah untuk layar persetujuan: hitungan per entitas, angka uang, tabel per akun kas,
 * dan jumlah tulisan. Dihitung dari rencana (isi sheet) dan hasil penulisan; tidak pernah memuat nama,
 * telepon, atau alamat pelanggan.
 */
import { formatRupiah, type Figure, type FigureTable, type RunCount, type SheetImportStep } from "@omvi/core";
import type { CashApplyResult } from "./cash/apply";
import { totalsByAccount, type CashPlan } from "./cash/extract";
import type { EntityChanges } from "./db-helpers";
import type { CustomerApplyResult } from "./customers/apply";
import type { CustomerPlan } from "./customers/extract";
import type { LeadApplyResult } from "./leads/apply";
import type { LeadPlan } from "./leads/extract";
import type { PaymentApplyResult } from "./payments/apply";
import type { PaymentPlan } from "./payments/extract";
import type { Reference } from "./reference";
import type { StockApplyResult } from "./stock/apply";
import type { StockPlan } from "./stock/extract";
import type { ApplyResult as TopologyApplyResult } from "./topology/apply";
import type { TopologyPlan } from "./topology/extract";
import type { NodeWoApplyResult } from "./work-orders/apply";
import type { NodeWoPlan } from "./work-orders/extract";

export interface Measures {
  figures: Figure[];
  tables: FigureTable[];
}

const count = (label: string, value: number, tone?: Figure["tone"]): Figure => ({ label, kind: "count", value, ...(tone ? { tone } : {}) });
const money = (label: string, value: number, tone?: Figure["tone"]): Figure => ({ label, kind: "money", value, ...(tone ? { tone } : {}) });
const text = (label: string, value: string, tone?: Figure["tone"]): Figure => ({ label, kind: "text", value, ...(tone ? { tone } : {}) });

const entity = (label: string, c: EntityChanges | undefined): RunCount => ({
  label,
  created: c?.created.length ?? 0,
  updated: c?.updated.length ?? 0,
  skipped: c?.skipped.length ?? 0,
});

const sum = (c: EntityChanges | undefined) => (c ? c.created.length + c.updated.length : 0);

/** Hitungan per entitas (tabel "Data, Baru, Diperbarui, Dilewati"). */
export function countsOf(step: SheetImportStep, result: unknown): RunCount[] {
  if (!result) return [];
  switch (step) {
    case "topology": {
      const r = result as TopologyApplyResult;
      return [entity("PON port", r.ponPorts), entity("Area", r.areas), entity("RK", r.rks), entity("ODP", r.odps)];
    }
    case "customers": {
      const r = result as CustomerApplyResult;
      return [entity("Pelanggan", r.customers), entity("Layanan", r.subscriptions), entity("ONU", r.onus)];
    }
    case "leads":
      return [entity("Lead", (result as LeadApplyResult).leads)];
    case "work-orders":
      return [entity("Work order", (result as NodeWoApplyResult).workOrders)];
    case "payments":
      return [entity("Pembayaran", (result as PaymentApplyResult).payments)];
    case "cash":
      return [entity("Transaksi kas", (result as CashApplyResult).transactions)];
    case "stock": {
      const r = result as StockApplyResult;
      return [
        entity("Model ONT", r.models),
        entity("ONT", r.onts),
        entity("Barang", r.items),
        entity("Saldo awal", r.openings),
        entity("Barang keluar", r.issueMovements),
      ];
    }
    default:
      return [];
  }
}

/**
 * Jumlah tulisan yang akan terjadi (dibuat + diperbarui semua entitas, ditambah penghitung tambahan seperti
 * foto, redaman, dan pelabelan ulang). Run yang hanya menambah tautan foto tetap punya tulisan.
 */
export function writesOf(step: SheetImportStep, result: unknown): number {
  if (!result) return 0;
  switch (step) {
    case "topology": {
      const r = result as TopologyApplyResult;
      return sum(r.ponPorts) + sum(r.areas) + sum(r.rks) + sum(r.odps) + r.staffCreated.length + (r.olt.created ? 1 : 0) + r.photos + r.powerReadings;
    }
    case "customers": {
      const r = result as CustomerApplyResult;
      return sum(r.customers) + sum(r.subscriptions) + sum(r.onus) + r.photos + r.powerReadings + r.relabeledReadings + r.pppoePasswords;
    }
    case "leads": {
      const r = result as LeadApplyResult;
      return sum(r.leads) + r.photos;
    }
    case "work-orders": {
      const r = result as NodeWoApplyResult;
      return sum(r.workOrders) + r.photos;
    }
    case "payments": {
      const r = result as PaymentApplyResult;
      return sum(r.payments) + r.accountsCreated.length;
    }
    case "cash": {
      const r = result as CashApplyResult;
      // Tautan pembayaran tidak dihitung: ia hanya mengulang isi baris yang sudah ada, jadi diulang tanpa perubahan tetap 0
      return sum(r.transactions) + r.accountsCreated.length + r.categoriesCreated.length;
    }
    case "stock": {
      const r = result as StockApplyResult;
      const pr = r.purchaseRequest && r.purchaseRequest.status !== "skipped" ? 1 : 0;
      return sum(r.models) + sum(r.onts) + sum(r.items) + sum(r.openings) + sum(r.issueMovements) + pr + r.credentialsStored;
    }
    default:
      return 0;
  }
}

function referenceFigure(ref: Reference): Figure {
  const label = `${ref.point.lat.toFixed(5)},${ref.point.lng.toFixed(5)} (${ref.source})`;
  return text("Referensi Plus Code", label, ref.source === "titik bawaan" ? "warning" : undefined);
}

function periodOf(dates: readonly string[]): string {
  if (!dates.length) return "-";
  const sorted = [...dates].sort();
  return `${sorted[0]} s/d ${sorted[sorted.length - 1]}`;
}

export function figuresOf(step: SheetImportStep, plan: unknown, result: unknown): Measures {
  const figures: Figure[] = [];
  const tables: FigureTable[] = [];
  switch (step) {
    case "topology": {
      const p = plan as TopologyPlan;
      const r = result as TopologyApplyResult | null;
      figures.push(count("Area di sheet", p.areas.length), count("RK di sheet", p.rks.length), count("ODP di sheet", p.odps.length));
      figures.push(count("Port ODP terisi ID pelanggan", p.odps.reduce((n, o) => n + o.customerCodes.filter(Boolean).length, 0)));
      figures.push(referenceFigure(p.reference));
      if (r) figures.push(text("OLT tujuan", `${r.olt.name}${r.olt.created ? " (baru)" : ""}`), count("Link foto baru", r.photos), count("Titik redaman instalasi", r.powerReadings));
      break;
    }
    case "customers": {
      const p = plan as CustomerPlan;
      const r = result as CustomerApplyResult | null;
      figures.push(count("Pelanggan di rencana", p.customers.length), count("ONU di rencana", p.customers.filter((c) => c.onu).length));
      figures.push(referenceFigure(p.reference));
      if (r) {
        figures.push(
          count("Layanan aktif", r.statuses.active),
          count("Layanan isolir", r.statuses.isolated),
          count("Layanan FASUM", r.statuses.fasum),
          count("Layanan menunggu pemasangan", r.statuses.pending_install),
          count("ONU dengan kode aset sementara", r.temporaryAssetCodes, r.temporaryAssetCodes > 0 ? "warning" : undefined),
          count("Layanan dengan password PPPoE terisi", r.pppoePasswords),
          count("Link foto baru", r.photos),
          count("Titik redaman", r.powerReadings),
        );
      }
      break;
    }
    case "leads": {
      const p = plan as LeadPlan;
      const r = result as LeadApplyResult | null;
      figures.push(count("Baris form di sheet", p.answerRows), count("Baris dilewati", p.skippedRows), count("Lead di rencana", p.leads.length), referenceFigure(p.reference));
      if (r) figures.push(count("Lead baru", r.statuses.new), count("Lead terjadwal", r.statuses.scheduled), count("Lead jadi pelanggan", r.statuses.converted), count("Link foto baru", r.photos));
      break;
    }
    case "work-orders": {
      const p = plan as NodeWoPlan;
      const r = result as NodeWoApplyResult | null;
      figures.push(count("Baris berisi WO di sheet", p.filledRows), count("Baris dilewati", p.skippedRows), count("WO di rencana", p.workOrders.length), referenceFigure(p.reference));
      if (r) figures.push(count("WO draf", r.statuses.draft), count("WO sudah ditugaskan", r.statuses.assigned), count("Link foto baru", r.photos));
      break;
    }
    case "payments": {
      const p = plan as PaymentPlan;
      const r = result as PaymentApplyResult | null;
      figures.push(
        money("Total nominal di sheet", p.totals.amount),
        money("Tunai di sheet", p.totals.cash),
        money("Transfer di sheet", p.totals.transfer),
        text("Periode pembayaran", periodOf(p.payments.map((x) => x.paidOn))),
        count("Baris sheet dilewati", p.counts.skipped),
      );
      if (r) {
        const missing = new Set(r.missingCustomers);
        const skippedAmount = p.payments.filter((x) => missing.has(x.code)).reduce((s, x) => s + x.amount, 0);
        figures.push(
          count("Pembayaran ditulis", sum(r.payments)),
          count("Pembayaran sudah ada", r.payments.skipped.length),
          money("Total nominal ditulis", r.writtenTotal),
          count("Pembayaran dilewati (pelanggan tidak ada)", r.missingCustomers.length, r.missingCustomers.length > 0 ? "warning" : undefined),
          money("Nominal dilewati", skippedAmount, skippedAmount > 0 ? "warning" : undefined),
        );
      }
      break;
    }
    case "cash": {
      const p = plan as CashPlan;
      const r = result as CashApplyResult | null;
      const textTotal = p.tabs.reduce((s, t) => s + Math.abs(t.textIn) + Math.abs(t.textOut), 0);
      figures.push(count("Baris kas di rencana", p.rows.length), money("Nominal dari sel teks", textTotal));
      if (r) {
        figures.push(
          count("Transaksi ditulis", sum(r.transactions)),
          count("Transaksi sudah ada", r.transactions.skipped.length),
          count("Tertaut ke pembayaran", r.linkedPayments),
          count("Perlu ditinjau", r.needsReview, r.needsReview > 0 ? "warning" : undefined),
        );
        tables.push({
          title: "Akun kas: total sheet dibanding total impor",
          columns: ["Akun", "Masuk sheet", "Masuk impor", "Keluar sheet", "Keluar impor", "Saldo database", "Baris lain di database", "Status"],
          rows: r.accounts.map((a) => ({
            cells: [a.account, formatRupiah(a.sheetIn), formatRupiah(a.dbIn), formatRupiah(a.sheetOut), formatRupiah(a.dbOut), formatRupiah(a.balance), a.otherRows, a.ok ? "COCOK" : "TIDAK COCOK"],
            tone: a.ok ? ("ok" as const) : ("danger" as const),
          })),
        });
        const bad = r.accounts.filter((a) => !a.ok).length;
        figures.push(text("Pencocokan total per akun", bad ? `${bad} akun TIDAK COCOK` : "Semua akun COCOK", bad ? "danger" : "ok"));
      } else {
        tables.push({
          title: "Akun kas: total di sheet",
          columns: ["Akun", "Baris", "Masuk sheet", "Keluar sheet"],
          rows: totalsByAccount(p.rows).map((t) => ({ cells: [t.account.name, t.rows, formatRupiah(t.totalIn), formatRupiah(t.totalOut)] })),
        });
      }
      break;
    }
    case "stock": {
      const p = plan as StockPlan;
      const r = result as StockApplyResult | null;
      figures.push(count("Model ONT di sheet", p.models.length), count("ONT di sheet", p.onts.length), count("Barang di sheet", p.items.length), count("Baris RAB", p.rab?.lines.length ?? 0));
      if (r) {
        figures.push(
          count("Model ONT dibuat atau diperbarui", sum(r.models)),
          count("ONT dibuat", r.onts.created.length),
          count("ONT diperbarui", r.onts.updated.length),
          count("ONT digabung dengan data pelanggan", r.merged.length),
          count("Barang dibuat atau diperbarui", sum(r.items)),
          count("Saldo awal ditulis", sum(r.openings)),
          count("Barang keluar ditulis", sum(r.issueMovements)),
          count("Kredensial superadmin ONT tersimpan", r.credentialsStored),
          count("Kredensial superadmin ONT tidak tersimpan", r.credentialsSkipped, r.credentialsSkipped > 0 ? "warning" : undefined),
          count("Barang dengan saldo negatif", r.negativeBalances.length, r.negativeBalances.length > 0 ? "warning" : undefined),
        );
      }
      break;
    }
    default:
      break;
  }
  return { figures, tables };
}
