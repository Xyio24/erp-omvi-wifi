import { auditLogs, type DbOrTx } from "@omvi/db";
import type { Context } from "hono";
import type { AuthedEnv } from "../types";

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Buang kolom rahasia (…Enc) & geometri mentah dari snapshot audit. */
export function redact<T>(row: T): T {
  if (!row || typeof row !== "object") return row;
  return Object.fromEntries(
    Object.entries(row as Record<string, unknown>).map(([k, v]) => [k, k.endsWith("Enc") ? (v ? "***" : null) : v]),
  ) as T;
}

export function clientIp(c: Context): string | null {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

export async function audit(c: Context<AuthedEnv>, tx: DbOrTx, e: AuditEntry): Promise<void> {
  const user = c.get("user");
  await tx.insert(auditLogs).values({
    actorUserId: user.id,
    actorLabel: user.name,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    before: e.before === undefined ? null : redact(e.before),
    after: e.after === undefined ? null : redact(e.after),
    ip: clientIp(c),
    userAgent: c.req.header("user-agent") ?? null,
  });
}
