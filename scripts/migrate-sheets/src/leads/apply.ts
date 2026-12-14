/**
 * Tulis lead hasil ekstraksi ke tabel leads (+ lampiran foto) dalam SATU transaksi. Dry-run menjalankan semua
 * perintah lalu di-rollback.
 *
 * Status akhir:
 *   - "converted" + tautan ke pelanggan bila nomor telepon cocok dengan tepat satu pelanggan hasil migrasi DAN
 *     namanya mirip; atau bila nama persis sama (minimal dua kata) dengan tepat satu pelanggan. Status final
 *     tidak bisa diubah manual di aplikasi, jadi kecocokan yang meragukan TIDAK ditautkan (diberi peringatan).
 *   - selain itu mengikuti rencana ("scheduled" bila ada request pemasangan yang belum lewat, selain itu "new").
 *
 * Idempoten: lead dikenali dari sumber "migration" + waktu pengisian form + nama + nomor telepon. Yang sudah ada
 * dilewati (foto yang belum ada tetap dilengkapi), kecuali dengan opsi update. Status final di database
 * (converted / rejected / cancelled) tidak pernah diturunkan oleh migrasi.
 */
import { isFinalLeadStatus, type LeadStatus } from "@omvi/core";
import { eq, type DbOrTx } from "@omvi/db";
import { customers, leads, packages } from "@omvi/db/schema";
import { DryRunRollback, emptyChanges, savePhotos, type EntityChanges } from "../db-helpers";
import { auditWriter, staffByExactName, staffCandidates } from "../finance-db";
import type { Issues } from "../issues";
import { nameSimilarity, normalizePersonName, matchName } from "../name-match";
import { modelKey } from "../ont-models";
import type { LeadPlan, PlannedLead } from "./extract";

export interface LeadApplyOptions {
  /** Timpa lead yang sudah ada dengan nilai dari sheet (status final tidak diturunkan). */
  update?: boolean;
  /** Jalankan lalu rollback (default true). */
  dryRun?: boolean;
}

export type LeadMatchKind = "phone" | "name";

export interface LeadOutcome {
  at: string;
  status: LeadStatus;
  /** ID pelanggan yang ditautkan (hanya untuk status converted). */
  customerCode: string | null;
  matchedBy: LeadMatchKind | null;
  packageMatched: boolean;
  closingMatched: boolean;
  photos: number;
  action: "created" | "updated" | "skipped";
}

export interface LeadApplyResult {
  dryRun: boolean;
  blocked: boolean;
  leads: EntityChanges;
  statuses: Record<LeadStatus, number>;
  rows: LeadOutcome[];
  /** Lampiran baru (house + ktp). */
  photos: number;
}

/** Kemiripan nama minimum agar kecocokan lewat nomor telepon dianggap pemilik yang sama. */
const PHONE_MATCH_MIN_NAME_SCORE = 0.5;

export async function applyLeads(db: DbOrTx, plan: LeadPlan, issues: Issues, options: LeadApplyOptions = {}): Promise<LeadApplyResult> {
  const dryRun = options.dryRun ?? true;
  try {
    return await db.transaction(async (tx) => {
      const result = await applyLeadsTx(tx, plan, issues, { ...options, dryRun });
      if (dryRun || result.blocked) throw new DryRunRollback(result);
      return result;
    });
  } catch (e) {
    if (e instanceof DryRunRollback) return e.result as LeadApplyResult;
    throw e;
  }
}

const leadKey = (submittedAt: Date, name: string, phone: string | null) => `${submittedAt.toISOString()}|${name.trim().toLowerCase()}|${phone ?? ""}`;

export async function applyLeadsTx(tx: DbOrTx, plan: LeadPlan, issues: Issues, options: LeadApplyOptions & { dryRun: boolean }): Promise<LeadApplyResult> {
  const update = options.update ?? false;
  const result: LeadApplyResult = {
    dryRun: options.dryRun,
    blocked: false,
    leads: emptyChanges(),
    statuses: { new: 0, scheduled: 0, converted: 0, rejected: 0, cancelled: 0 },
    rows: [],
    photos: 0,
  };
  const errorsBefore = issues.count("error");
  const audit = auditWriter(tx);

  // ----- Data acuan -----
  const customerRows = await tx.select({ id: customers.id, name: customers.name, code: customers.code, phone: customers.phone }).from(customers);
  const customerList = customerRows.map(({ id, name, code }) => ({ id, name, code }));
  const byId = new Map(customerList.map((c) => [c.id, c]));
  const customersByPhone = new Map<string, typeof customerList>();
  for (const c of customerRows) {
    if (c.phone) customersByPhone.set(c.phone, [...(customersByPhone.get(c.phone) ?? []), byId.get(c.id)!]);
  }
  const staffList = await staffCandidates(tx);
  const packageRows = await tx.select({ id: packages.id, name: packages.name }).from(packages);
  const packageByKey = new Map(packageRows.map((p) => [modelKey(p.name), p.id]));
  const existingRows = await tx.select().from(leads).where(eq(leads.source, "migration"));
  const existingByKey = new Map(existingRows.map((l) => [leadKey(l.submittedAt, l.name, l.phone), l]));

  for (const lead of plan.leads) {
    const match = matchCustomer(lead, customerList, customersByPhone, issues);
    const packageId = lead.packageText ? (packageByKey.get(modelKey(lead.packageText)) ?? null) : null;
    if (lead.packageText && !packageId) {
      issues.info(lead.at, "Minat paket tidak ada di tabel paket; hanya disimpan sebagai teks (packageInterest)");
    }
    const closingByStaffId = staffByExactName(staffList, lead.closingByLabel);
    const planned: LeadStatus = match ? "converted" : lead.status;

    const existing = existingByKey.get(leadKey(lead.submittedAt, lead.name, lead.phone)) ?? null;
    const values = {
      source: "migration" as const,
      closingByStaffId,
      closingByLabel: lead.closingByLabel,
      name: lead.name,
      address: lead.address,
      phone: lead.phone,
      location: lead.location,
      locationRaw: lead.locationRaw,
      packageId,
      packageInterest: lead.packageText,
      requestedInstallDate: lead.requestedInstallDate,
      cashbackInfo: lead.cashbackInfo,
      submittedAt: lead.submittedAt,
    };

    let id: string;
    let action: LeadOutcome["action"];
    let finalStatus: LeadStatus;
    let linkedId: string | null;
    if (existing) {
      id = existing.id;
      if (update) {
        // Status final di database tidak diturunkan; selain itu mengikuti sheet
        finalStatus = isFinalLeadStatus(existing.status) ? existing.status : planned;
        linkedId = existing.convertedCustomerId ?? (finalStatus === "converted" ? (match?.candidate.id ?? null) : null);
        await tx.update(leads).set({ ...values, status: finalStatus, convertedCustomerId: linkedId, updatedAt: new Date() }).where(eq(leads.id, id));
        await audit("lead.update", "lead", id, summary(lead, finalStatus, linkedId ? (byId.get(linkedId)?.code ?? null) : null), { status: existing.status });
        result.leads.updated.push(lead.at);
        action = "updated";
      } else {
        finalStatus = existing.status;
        linkedId = existing.convertedCustomerId;
        result.leads.skipped.push(lead.at);
        action = "skipped";
      }
    } else {
      finalStatus = planned;
      linkedId = match?.candidate.id ?? null;
      const [created] = await tx.insert(leads).values({ ...values, status: planned, convertedCustomerId: linkedId }).returning({ id: leads.id });
      id = created!.id;
      await audit("lead.create", "lead", id, summary(lead, planned, match?.candidate.code ?? null));
      result.leads.created.push(lead.at);
      action = "created";
    }

    const photos = await savePhotos(tx, "lead", id, lead.photos);
    result.photos += photos;
    result.statuses[finalStatus]++;
    result.rows.push({
      at: lead.at,
      status: finalStatus,
      customerCode: linkedId ? (byId.get(linkedId)?.code ?? null) : null,
      matchedBy: match?.by ?? null,
      packageMatched: packageId !== null,
      closingMatched: closingByStaffId !== null,
      photos: lead.photos.length,
      action,
    });
  }

  result.blocked = issues.count("error") > errorsBefore;
  return result;
}

interface CustomerMatch {
  candidate: { id: string; name: string; code: string };
  by: LeadMatchKind;
}

/**
 * Pelanggan hasil migrasi yang sama dengan lead ini, atau null. Hanya kecocokan yang yakin; sisanya diberi
 * peringatan supaya admin menautkan manual.
 */
function matchCustomer(
  lead: PlannedLead,
  all: { id: string; name: string; code: string }[],
  byPhone: Map<string, { id: string; name: string; code: string }[]>,
  issues: Issues,
): CustomerMatch | null {
  const samePhone = lead.phone ? (byPhone.get(lead.phone) ?? []) : [];
  if (samePhone.length > 1) {
    issues.warn(lead.at, `Nomor telepon cocok dengan ${samePhone.length} pelanggan (${samePhone.map((c) => c.code).join(", ")}); tidak ditautkan otomatis`);
  } else if (samePhone.length === 1) {
    const c = samePhone[0]!;
    if (nameSimilarity(lead.name, c.name).score >= PHONE_MATCH_MIN_NAME_SCORE) return { candidate: c, by: "phone" };
    issues.warn(lead.at, `Nomor telepon sama dengan pelanggan ${c.code} tetapi namanya berbeda; tidak ditautkan otomatis (tinjau manual)`, c.code);
    return null;
  }
  // Tanpa kecocokan nomor: nama persis (sapaan & urutan diabaikan), minimal dua kata supaya nama pendek tidak salah tautan
  if (normalizePersonName(lead.name).split(" ").filter(Boolean).length < 2) return null;
  const byName = matchName(lead.name, all);
  if (byName.kind === "exact") return { candidate: byName.candidate, by: "name" };
  if (byName.kind === "fuzzy" || byName.kind === "weak") {
    issues.info(lead.at, `Nama mirip dengan pelanggan ${byName.candidate.code} (skor ${byName.score}); tidak ditautkan otomatis`, byName.candidate.code);
  } else if (byName.kind === "ambiguous") {
    issues.info(lead.at, `Nama cocok dengan beberapa pelanggan (${byName.candidates.map((c) => c.code).join(", ")}); tidak ditautkan otomatis`);
  }
  return null;
}

function summary(lead: PlannedLead, status: LeadStatus, customerCode: string | null) {
  return {
    source: lead.at,
    status,
    customer: status === "converted" ? customerCode : null,
    hasPhone: lead.phone !== null,
    hasLocation: lead.location !== null,
    photos: lead.photos.length,
  };
}

