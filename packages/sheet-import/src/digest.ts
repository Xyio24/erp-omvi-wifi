/**
 * Sidik jari (digest) untuk mengikat tombol Simpan ke simulasi yang dilihat pengguna.
 *
 *  - planDigest: sidik jari MASUKAN rencana (rencana hasil ekstraksi, isu ekstraksi, siklus tagihan, titik
 *    referensi, ada-tidaknya sandi/kunci). Berbeda berarti berkas atau pengaturan berubah sejak simulasi.
 *  - digestOf: sidik jari HASIL penulisan (daftar yang dibuat, diperbarui, dilewati, penghitung, isu, angka).
 *    Berbeda berarti isi database berubah sejak simulasi. Tidak memuat UUID, cap waktu, atau flag dryRun, jadi
 *    hasil dry-run dan hasil apply pada keadaan database yang sama menghasilkan digest yang sama.
 */
import { createHash } from "node:crypto";
import type { Figure, FigureTable } from "@omvi/core";
import type { Issue } from "./issues";

/** JSON kanonik: kunci terurut, Date jadi ISO, undefined dibuang, Map dan Set jadi larik terurut. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canon(value));
}

function canon(value: unknown): unknown {
  if (value === null || value === undefined) return value === undefined ? undefined : null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (Array.isArray(value)) return value.map((v) => canon(v) ?? null);
  if (value instanceof Map) {
    return [...value.entries()].map(([k, v]) => [canon(k), canon(v) ?? null] as const).sort((a, b) => JSON.stringify(a[0]).localeCompare(JSON.stringify(b[0])));
  }
  if (value instanceof Set) return [...value].map((v) => canon(v) ?? null).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = canon((value as Record<string, unknown>)[key]);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

export function sha256Hex(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

export function digestJson(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export interface PlanDigestInput {
  step: string;
  update: boolean;
  today: string;
  plan: unknown;
  issues: readonly Issue[];
  cycleDays: number | null;
  reference: unknown;
  oltName: string | null;
  hasSharedPassword: boolean;
  pppoeMode: string | null;
  hasEncryptionKey: boolean;
  /** Periode compare, bila ada. */
  range?: { from: string; to: string } | null;
}

export function planDigest(input: PlanDigestInput): string {
  return digestJson(input);
}

interface Changes {
  created: string[];
  updated: string[];
  skipped: string[];
}

const changes = (c: Changes) => ({ created: c.created, updated: c.updated, skipped: c.skipped });

/**
 * Proyeksi daftar-putih hasil per langkah. Hanya bidang yang menentukan isi data yang tersimpan; tanpa UUID,
 * cap waktu, atau flag dryRun.
 */
export function projectResult(step: string, result: unknown): unknown {
  const r = result as Record<string, unknown> | null;
  if (!r) return null;
  const c = (key: string) => changes(r[key] as Changes);
  switch (step) {
    case "topology":
      return {
        olt: r.olt,
        ponPorts: c("ponPorts"),
        areas: c("areas"),
        rks: c("rks"),
        odps: c("odps"),
        staffCreated: r.staffCreated,
        photos: r.photos,
        powerReadings: r.powerReadings,
      };
    case "customers":
      return {
        blocked: r.blocked,
        customers: c("customers"),
        subscriptions: c("subscriptions"),
        onus: c("onus"),
        statuses: r.statuses,
        temporaryAssetCodes: r.temporaryAssetCodes,
        pppoePasswords: r.pppoePasswords,
        photos: r.photos,
        powerReadings: r.powerReadings,
        relabeledReadings: r.relabeledReadings,
      };
    case "leads":
      return { blocked: r.blocked, leads: c("leads"), statuses: r.statuses, rows: r.rows, photos: r.photos };
    case "work-orders":
      return { blocked: r.blocked, workOrders: c("workOrders"), statuses: r.statuses, rows: r.rows, photos: r.photos };
    case "payments":
      return {
        blocked: r.blocked,
        payments: c("payments"),
        missingCustomers: r.missingCustomers,
        writtenTotal: r.writtenTotal,
        accountsCreated: r.accountsCreated,
        cashierMatched: r.cashierMatched,
      };
    case "cash":
      return {
        blocked: r.blocked,
        transactions: c("transactions"),
        accountsCreated: r.accountsCreated,
        categoriesCreated: r.categoriesCreated,
        rows: r.rows,
        accounts: r.accounts,
        linkedPayments: r.linkedPayments,
        needsReview: r.needsReview,
      };
    case "stock":
      return {
        blocked: r.blocked,
        models: c("models"),
        counters: r.counters,
        onts: c("onts"),
        merged: r.merged,
        temporaryAssetCodes: r.temporaryAssetCodes,
        credentialsStored: r.credentialsStored,
        credentialsSkipped: r.credentialsSkipped,
        items: c("items"),
        openings: c("openings"),
        issueMovements: c("issueMovements"),
        issueCustomerCode: r.issueCustomerCode,
        issueStaffMatched: r.issueStaffMatched,
        purchaseRequest: r.purchaseRequest,
        negativeBalances: r.negativeBalances,
      };
    default:
      return result;
  }
}

export interface ResultDigestInput {
  step: string;
  result: unknown;
  issues: readonly Issue[];
  figures: readonly Figure[];
  tables: readonly FigureTable[];
}

export function resultDigest(input: ResultDigestInput): string {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const i of input.issues) counts[i.severity] += 1;
  return digestJson({
    step: input.step,
    result: projectResult(input.step, input.result),
    issueCounts: counts,
    issues: input.issues.map((i) => ({ severity: i.severity, at: i.at, ref: i.ref ?? null, message: i.message })),
    figures: input.figures,
    tables: input.tables,
  });
}
