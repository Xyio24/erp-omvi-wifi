/**
 * Job latar belakang payment gateway (dijalankan apps/worker, rekonsiliasi juga bisa dipicu dari API):
 *
 * - expireDueCharges: charge "pending" yang lewat masa berlaku menjadi "expired". Webhook "lunas" yang
 *   datang terlambat tetap bisa memposting (lihat decideSettlement di @omvi/core).
 * - pollPendingCharges: cek status ke provider untuk charge yang menunggu lama, HANYA bila kunci live
 *   provider tersimpan. Temuan "lunas" TIDAK diposting dari sini: charge masuk antrean tinjauan
 *   (reviewReason "poll_paid") dan staf memverifikasinya di ERP (API memeriksa ulang ke provider lalu memposting).
 * - runReconciliation: mencocokkan charge, pembayaran, dan kas untuk satu tanggal bisnis.
 */
import {
  BUSINESS_TIMEZONE,
  addDays,
  needsStatusPoll,
  paymentGatewaySettingsSchema,
  reconcileGatewayRows,
  summarizeFindings,
  todayLocal,
  type ChargeStatus,
  type GatewayChannel,
  type GatewayEnvironment,
  type LocalDate,
  type ReconciliationRow,
} from "@omvi/core";
import { and, asc, eq, inArray, isNotNull, lte, sql, type Db, type SecretBox } from "@omvi/db";
import { auditLogs, paymentGatewayCharges, paymentGatewayCredentials, paymentGatewayReconciliations, settings } from "@omvi/db/schema";
import { getGatewayAdapter } from "./index";
import type { FetchLike, GatewayCredentials } from "./types";

const SYSTEM_LABEL = "Sistem (payment gateway)";

async function readSettings(db: Db) {
  const [row] = await db.select().from(settings).where(eq(settings.key, "payment_gateway"));
  const parsed = paymentGatewaySettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : paymentGatewaySettingsSchema.parse({});
}

/** Charge menunggu bayar yang lewat masa berlaku -> expired. */
export async function expireDueCharges(db: Db, now: Date = new Date()): Promise<{ expired: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(paymentGatewayCharges)
      .set({ status: "expired" })
      .where(and(eq(paymentGatewayCharges.status, "pending"), lte(paymentGatewayCharges.expiresAt, now)))
      .returning({ id: paymentGatewayCharges.id, externalId: paymentGatewayCharges.externalId });
    if (rows.length) {
      await tx.insert(auditLogs).values(
        rows.map((r) => ({
          actorUserId: null,
          actorLabel: SYSTEM_LABEL,
          action: "gateway.charge_expired",
          entityType: "payment_gateway_charge",
          entityId: r.id,
          before: { status: "pending" },
          after: { status: "expired", externalId: r.externalId },
        })),
      );
    }
    return { expired: rows.length };
  });
}

export interface PollOptions {
  box: SecretBox | null;
  fetchImpl?: FetchLike;
  now?: Date;
  /** Batas charge per putaran (bawaan 50). */
  limit?: number;
  log?: (line: string) => void;
}

export interface PollResult {
  checked: number;
  /** Charge yang dilaporkan lunas oleh provider dan dipindah ke tinjauan. */
  foundPaid: number;
  expired: number;
  failed: number;
  errors: number;
  skipped: boolean;
}

async function loadCredentials(db: Db, box: SecretBox, provider: "midtrans" | "xendit", environment: GatewayEnvironment): Promise<GatewayCredentials | null> {
  const [row] = await db
    .select()
    .from(paymentGatewayCredentials)
    .where(and(eq(paymentGatewayCredentials.provider, provider), eq(paymentGatewayCredentials.environment, environment)));
  if (!row?.apiKeyEnc) return null;
  return { environment, apiKey: box.decrypt(row.apiKeyEnc), webhookSecret: row.webhookSecretEnc ? box.decrypt(row.webhookSecretEnc) : null };
}

export async function pollPendingCharges(db: Db, opts: PollOptions): Promise<PollResult> {
  const result: PollResult = { checked: 0, foundPaid: 0, expired: 0, failed: 0, errors: 0, skipped: false };
  if (!opts.box) return { ...result, skipped: true };
  const now = opts.now ?? new Date();
  const cfg = await readSettings(db);
  const candidates = await db
    .select()
    .from(paymentGatewayCharges)
    .where(and(eq(paymentGatewayCharges.status, "pending"), inArray(paymentGatewayCharges.provider, ["midtrans", "xendit"]), isNotNull(paymentGatewayCharges.providerRef)))
    .orderBy(asc(paymentGatewayCharges.createdAt))
    .limit(500);
  const due = candidates.filter((c) => needsStatusPoll({ status: c.status as ChargeStatus, createdAt: c.createdAt, lastPolledAt: c.lastPolledAt }, cfg.pollAfterMinutes, now)).slice(0, opts.limit ?? 50);
  if (!due.length) return result;

  const credCache = new Map<string, GatewayCredentials | null>();
  for (const charge of due) {
    const provider = charge.provider as "midtrans" | "xendit";
    const cacheKey = `${provider}:${charge.environment}`;
    if (!credCache.has(cacheKey)) credCache.set(cacheKey, await loadCredentials(db, opts.box, provider, charge.environment));
    const creds = credCache.get(cacheKey);
    if (!creds) continue; // tidak ada kunci untuk lingkungan ini: tidak memanggil provider
    const adapter = getGatewayAdapter(provider, opts.fetchImpl);
    if (!adapter.getStatus) continue;
    result.checked += 1;
    try {
      const status = await adapter.getStatus(creds, { externalId: charge.externalId, providerRef: charge.providerRef, channel: charge.channel as GatewayChannel });
      await db.transaction(async (tx) => {
        const [locked] = await tx.select().from(paymentGatewayCharges).where(eq(paymentGatewayCharges.id, charge.id)).for("update");
        if (!locked || locked.status !== "pending") return; // berubah (webhook) selagi dicek
        const base = { lastPolledAt: now };
        if (status.status === "paid") {
          await tx.update(paymentGatewayCharges).set({ ...base, status: "review", reviewReason: "poll_paid" }).where(eq(paymentGatewayCharges.id, charge.id));
          await tx.insert(auditLogs).values({ actorUserId: null, actorLabel: SYSTEM_LABEL, action: "gateway.charge_poll_paid", entityType: "payment_gateway_charge", entityId: charge.id, after: { externalId: charge.externalId, providerStatus: status.rawStatus, amount: status.amount } });
          result.foundPaid += 1;
        } else if (status.status === "expired") {
          await tx.update(paymentGatewayCharges).set({ ...base, status: "expired" }).where(eq(paymentGatewayCharges.id, charge.id));
          result.expired += 1;
        } else if (status.status === "failed") {
          await tx.update(paymentGatewayCharges).set({ ...base, status: "failed", failureReason: `Provider melaporkan ${status.rawStatus}` }).where(eq(paymentGatewayCharges.id, charge.id));
          result.failed += 1;
        } else {
          await tx.update(paymentGatewayCharges).set(base).where(eq(paymentGatewayCharges.id, charge.id));
        }
      });
    } catch (e) {
      result.errors += 1;
      // Pesan GatewayError sudah aman (tanpa kunci)
      opts.log?.(`[gateway] Cek status ${charge.externalId} gagal: ${e instanceof Error ? e.message : "kesalahan tidak dikenal"}`);
      await db.update(paymentGatewayCharges).set({ lastPolledAt: now }).where(eq(paymentGatewayCharges.id, charge.id));
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Rekonsiliasi
// ---------------------------------------------------------------------------

interface RawRow extends Record<string, unknown> {
  charge_id: string | null;
  external_id: string | null;
  charge_status: ChargeStatus | null;
  expires_at: Date | string | null;
  base_amount: number | null;
  payment_id: string | null;
  payment_code: string | null;
  payment_amount: number | null;
  payment_voided: boolean;
  cash_in_count: number;
  cash_in_total: number;
}

function dayStart(day: LocalDate): Date {
  // 00:00 Asia/Jakarta = UTC+7 tanpa DST
  if (BUSINESS_TIMEZONE !== "Asia/Jakarta") throw new Error("Zona bisnis berubah: perbarui perhitungan awal hari");
  return new Date(`${day}T00:00:00+07:00`);
}

export interface ReconcileOptions {
  businessDate?: LocalDate;
  trigger: "schedule" | "manual";
  requestedBy?: string | null;
  now?: Date;
}

export interface ReconcileOutcome {
  /** null = job terjadwal untuk tanggal ini sudah pernah diklaim (worker lain / sudah jalan). */
  id: string | null;
  summary: Record<string, number>;
  findingCount: number;
}

/** Kumpulkan baris rekonsiliasi untuk satu tanggal bisnis (charge terkait tanggal itu + yang belum selesai). */
export async function collectReconciliationRows(db: Db, businessDate: LocalDate): Promise<ReconciliationRow[]> {
  const start = dayStart(businessDate);
  const end = dayStart(addDays(businessDate, 1));
  const chargeRows = await db.execute<RawRow>(sql`
    select c.id as charge_id, c.external_id, c.status as charge_status, c.expires_at, c.base_amount,
           p.id as payment_id, p.code as payment_code, p.amount as payment_amount, (p.voided_at is not null) as payment_voided,
           coalesce((select count(*) from cash_transactions t where t.ref_type = 'payment' and t.ref_id = p.id and t.direction = 'in'), 0)::int as cash_in_count,
           coalesce((select sum(t.amount) from cash_transactions t where t.ref_type = 'payment' and t.ref_id = p.id and t.direction = 'in'), 0)::int as cash_in_total
    from payment_gateway_charges c
    left join payments p on p.id = c.payment_id
    where (c.created_at >= ${start.toISOString()}::timestamptz and c.created_at < ${end.toISOString()}::timestamptz)
       or (c.paid_at >= ${start.toISOString()}::timestamptz and c.paid_at < ${end.toISOString()}::timestamptz)
       or c.status in ('pending', 'review')
    order by c.created_at`);
  const orphanRows = await db.execute<RawRow>(sql`
    select null::uuid as charge_id, null::text as external_id, null::text as charge_status, null::timestamptz as expires_at, null::int as base_amount,
           p.id as payment_id, p.code as payment_code, p.amount as payment_amount, (p.voided_at is not null) as payment_voided,
           0 as cash_in_count, 0 as cash_in_total
    from payments p
    where p.source = 'gateway' and p.paid_at >= ${start.toISOString()}::timestamptz and p.paid_at < ${end.toISOString()}::timestamptz
      and not exists (select 1 from payment_gateway_charges c where c.payment_id = p.id)`);
  return [...chargeRows.rows, ...orphanRows.rows].map((r) => ({
    chargeId: r.charge_id,
    externalId: r.external_id,
    chargeStatus: r.charge_status,
    expiresAt: r.expires_at ? new Date(r.expires_at) : null,
    baseAmount: r.base_amount,
    paymentId: r.payment_id,
    paymentCode: r.payment_code,
    paymentAmount: r.payment_amount,
    paymentVoided: Boolean(r.payment_voided),
    cashInCount: Number(r.cash_in_count),
    cashInTotal: Number(r.cash_in_total),
  }));
}

export async function runReconciliation(db: Db, opts: ReconcileOptions): Promise<ReconcileOutcome> {
  const now = opts.now ?? new Date();
  const businessDate = opts.businessDate ?? todayLocal(now);
  const [run] = await db
    .insert(paymentGatewayReconciliations)
    .values({ businessDate, trigger: opts.trigger, status: "running", requestedBy: opts.requestedBy ?? null, startedAt: now })
    .onConflictDoNothing()
    .returning({ id: paymentGatewayReconciliations.id });
  if (!run) return { id: null, summary: {}, findingCount: 0 };
  try {
    const rows = await collectReconciliationRows(db, businessDate);
    const findings = reconcileGatewayRows(rows, now);
    const paidToday = rows.filter((r) => r.chargeStatus === "paid" && r.paymentId);
    const summary: Record<string, number> = {
      charges: rows.filter((r) => r.chargeId).length,
      paid: paidToday.length,
      paidAmount: paidToday.reduce((s, r) => s + (r.paymentAmount ?? 0), 0),
      findings: findings.length,
      ...Object.fromEntries(Object.entries(summarizeFindings(findings)).map(([k, v]) => [`issue_${k}`, v])),
    };
    await db
      .update(paymentGatewayReconciliations)
      .set({ status: "success", finishedAt: new Date(), summary, findings })
      .where(eq(paymentGatewayReconciliations.id, run.id));
    return { id: run.id, summary, findingCount: findings.length };
  } catch (e) {
    await db
      .update(paymentGatewayReconciliations)
      .set({ status: "failed", finishedAt: new Date(), error: (e instanceof Error ? e.message : "gagal").slice(0, 500) })
      .where(eq(paymentGatewayReconciliations.id, run.id));
    throw e;
  }
}
