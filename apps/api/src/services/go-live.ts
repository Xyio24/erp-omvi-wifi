/**
 * Kumpulkan "fakta" kesiapan go-live untuk aturan murni di packages/core/src/go-live.ts.
 *
 * Hanya MEMBACA: database, pengaturan, berkas status host (read-only), dan environment proses.
 * Tidak menghubungi perangkat atau layanan luar (router, OLT, WAHA, gateway). Tidak ada rahasia yang
 * keluar: kolom terenkripsi hanya dipakai sebagai penanda "sudah diisi".
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { countImports, MIGRATION_AUDIT_ACTOR, READINESS_ROLES, type GoLiveFacts, type JobFact, type ReadinessRole } from "@omvi/core";
import { and, count, eq, hotspotProfiles, inArray, isSet, MIGRATIONS_FOLDER, sql, type DbOrTx } from "@omvi/db";
import { auditLogs, cashAccounts, isolationEvents, messageOutbox, olts, packages, settings, staff, staffRoles, waTargets } from "@omvi/db/schema";
import { db } from "../db";
import { env } from "../env";
import { listRouters } from "../lib/mikrotik";
import { wahaConfigured, webhookHmacKey } from "../lib/whatsapp";
import { SETTING_SCHEMAS, type SettingKey, type SettingValue } from "../routes/settings";
import { collectPppoeSharedFacts } from "./pppoe-shared";
import { getBackupStatus, getRestoreTestStatus, type JobStatus } from "./host-status";

const iso = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function jobFact(s: JobStatus): JobFact {
  return { available: s.available, state: s.state, lastSuccessAt: s.lastSuccessAt, warning: s.warning };
}

/**
 * Jumlah catatan audit pelaku migrasi per aksi, beserta waktu terakhirnya. Dipakai kesiapan Go-Live (jumlah impor per
 * langkah) dan menu Impor Data (langkah mana yang sudah pernah diimpor), baik dari CLI maupun dari web: pustaka impor
 * menulis baris audit yang sama (pelaku MIGRATION_AUDIT_ACTOR) di kedua jalur.
 */
export async function countImportsByAction(tx: DbOrTx = db): Promise<{ action: string; n: number; last: Date | null }[]> {
  const rows = await tx
    .select({ action: auditLogs.action, n: sql<number>`count(*)::int`, last: sql<Date | string | null>`max(${auditLogs.at})` })
    .from(auditLogs)
    .where(eq(auditLogs.actorLabel, MIGRATION_AUDIT_ACTOR))
    .groupBy(auditLogs.action);
  // Agregat SQL mentah tidak dipetakan drizzle: bisa berupa teks, jadi dijadikan Date di sini
  return rows.map((r) => ({ action: r.action, n: r.n, last: r.last ? new Date(r.last) : null }));
}

/** Baca satu pengaturan dari hasil query tunggal; kunci hilang atau rusak = null (pemanggil memakai bawaan aman). */
function pick<K extends SettingKey>(rows: Map<string, unknown>, key: K): SettingValue<K> | null {
  if (!rows.has(key)) return null;
  const parsed = SETTING_SCHEMAS[key].safeParse(rows.get(key));
  return parsed.success ? (parsed.data as SettingValue<K>) : null;
}

/**
 * Migrasi: jumlah di berkas jurnal aplikasi vs yang tercatat di tabel migrasi drizzle. Jurnal tidak
 * terbaca (mis. image tanpa folder migrasi) = pending null (UI memberi peringatan, bukan "belum").
 */
export async function readMigrationState(): Promise<GoLiveFacts["migrations"]> {
  let applied = 0;
  let lastAppliedAt = -1;
  try {
    const res = await db.execute(sql`select count(*)::int as n, coalesce(max(created_at), 0)::bigint as last from drizzle.__drizzle_migrations`);
    const row = res.rows[0] as { n: number; last: string | number } | undefined;
    applied = Number(row?.n ?? 0);
    lastAppliedAt = Number(row?.last ?? -1);
  } catch {
    // Tabel belum ada = belum ada migrasi yang dijalankan
  }
  try {
    const journal = JSON.parse(await readFile(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")) as { entries?: { when: number }[] };
    const entries = journal.entries ?? [];
    return { expected: entries.length, applied, pending: entries.filter((e) => e.when > lastAppliedAt).length };
  } catch {
    return { expected: null, applied, pending: null };
  }
}

export async function collectGoLiveFacts(now = new Date()): Promise<GoLiveFacts> {
  const [settingRows, routers, oltRows, isolationRows, staffRows, importRows, pkg, cash, targets, waSent, hotspotCount, backup, restoreTest, migrations, pppoe] = await Promise.all([
    db.select().from(settings),
    listRouters(),
    db.select().from(olts),
    db
      .select({ result: isolationEvents.result, at: sql<Date | null>`max(${isolationEvents.executedAt})` })
      .from(isolationEvents)
      .where(inArray(isolationEvents.result, ["ok", "failed", "dry_run"]))
      .groupBy(isolationEvents.result),
    db
      .select({ role: staffRoles.role, total: sql<number>`count(distinct ${staff.id})::int`, withLogin: sql<number>`count(distinct ${staff.id}) filter (where ${staff.userId} is not null)::int` })
      .from(staffRoles)
      .innerJoin(staff, eq(staff.id, staffRoles.staffId))
      .where(eq(staff.active, true))
      .groupBy(staffRoles.role),
    countImportsByAction(db),
    db
      .select({
        active: sql<number>`count(*)::int`,
        withoutProfile: sql<number>`count(*) filter (where btrim(${packages.mikrotikProfile}) = '')::int`,
      })
      .from(packages)
      .where(eq(packages.active, true)),
    db.select({ n: count() }).from(cashAccounts).where(eq(cashAccounts.active, true)),
    db.select({ key: waTargets.key, chatId: waTargets.chatId, active: waTargets.active }).from(waTargets),
    db
      .select({ at: sql<Date | null>`max(${messageOutbox.sentAt})` })
      .from(messageOutbox)
      .where(and(eq(messageOutbox.channel, "waha"), sql`${messageOutbox.sentAt} is not null`)),
    db.select({ n: count() }).from(hotspotProfiles),
    getBackupStatus(now),
    getRestoreTestStatus(now),
    readMigrationState(),
    collectPppoeSharedFacts(),
  ]);

  const byKey = new Map(settingRows.map((r) => [r.key, r.value]));
  const company = pick(byKey, "company");
  const instructions = pick(byKey, "payment_instructions");
  const commissions = pick(byKey, "commissions");
  const isolation = pick(byKey, "isolation");
  const mikrotik = pick(byKey, "mikrotik");
  const zte = pick(byKey, "zte");
  const noc = pick(byKey, "noc");
  const snmp = pick(byKey, "noc_snmp_profile") ?? {};
  const whatsapp = pick(byKey, "whatsapp");
  const gateway = pick(byKey, "payment_gateway");
  const portal = pick(byKey, "portal");
  const acs = pick(byKey, "genieacs");
  const hotspot = pick(byKey, "hotspot");
  const inbox = pick(byKey, "inbox");

  const isoAt = (result: "ok" | "failed" | "dry_run") => iso(isolationRows.find((r) => r.result === result)?.at);
  // Grup nonaktif tidak menerima pesan (messages.ts menolaknya), jadi dihitung belum siap walau chat ID-nya ada
  const chatIdFilled = (key: string) => {
    const t = targets.find((x) => x.key === key);
    return Boolean(t?.active && t.chatId?.trim());
  };
  const waha = wahaConfigured();

  const staffByRole = Object.fromEntries(READINESS_ROLES.map((r) => [r, { total: 0, withLogin: 0 }])) as GoLiveFacts["staff"];
  for (const row of staffRows) staffByRole[row.role as ReadinessRole] = { total: row.total, withLogin: row.withLogin };

  return {
    company: { name: company?.name ?? "", phone: company?.phone ?? "", adminWhatsapp: company?.adminWhatsapp ?? "", bankInfo: company?.bankInfo ?? "" },
    paymentInstructions: { bankAccounts: instructions?.bankAccounts.length ?? 0, ewallets: instructions?.ewallets.length ?? 0 },
    commissions: {
      psbFeePerInstall: commissions?.psbFeePerInstall ?? 0,
      aeFeePerClosing: commissions?.aeFeePerClosing ?? 0,
      defaultCashback: commissions?.defaultCashback ?? 0,
    },
    activeCashAccounts: cash[0]?.n ?? 0,
    packages: { active: pkg[0]?.active ?? 0, withoutProfile: pkg[0]?.withoutProfile ?? 0 },
    isolation: {
      mode: isolation?.mode ?? "manual",
      isolateProfile: isolation?.isolateProfile ?? "",
      lastOkAt: isoAt("ok"),
      lastFailedAt: isoAt("failed"),
      lastDryRunAt: isoAt("dry_run"),
    },
    mikrotik: { dryRun: mikrotik?.dryRun ?? true },
    pppoe,
    routers: routers.map((r) => ({
      name: r.name,
      role: r.role,
      active: r.active,
      apiTls: r.apiTls,
      hasUsername: Boolean(r.username?.trim()),
      hasPassword: isSet(r.passwordEnc),
      tlsPinned: Boolean(r.tlsFingerprint),
      liveMode: r.liveMode,
    })),
    zte: { dryRun: zte?.dryRun ?? true },
    olts: oltRows.map((o) => ({
      name: o.name,
      model: o.model.trim().toUpperCase(),
      hasMgmtHost: Boolean(o.mgmtHost?.trim()),
      hasSnmpCommunity: isSet(o.snmpCommunityEnc),
      hasCliCredentials: Boolean(o.cliUsername?.trim()) && isSet(o.cliPasswordEnc),
      liveMode: o.liveMode,
    })),
    snmpVerifiedModels: Object.entries(snmp)
      .filter(([, v]) => v?.verified === true)
      .map(([model]) => model.toUpperCase()),
    noc: { enabled: noc?.enabled ?? false },
    nocGroupChatId: chatIdFilled("noc_group"),
    technicianGroupChatId: chatIdFilled("technician_group"),
    whatsapp: {
      wahaConfigured: waha.configured,
      webhookConfigured: webhookHmacKey() !== null,
      autoEnabled: whatsapp?.autoEnabled ?? false,
      lastWahaSentAt: iso(waSent[0]?.at),
    },
    host: { statusDirConfigured: Boolean(env.HOST_STATUS_DIR), backup: jobFact(backup), restoreTest: jobFact(restoreTest) },
    migrations,
    staff: staffByRole,
    imports: countImports(importRows),
    optional: {
      paymentGateway: { provider: gateway?.provider ?? "none", environment: gateway?.environment ?? "sandbox" },
      portal: { enabled: portal?.enabled ?? false },
      genieacs: { enabled: acs?.enabled ?? false, liveWrites: acs?.liveWrites ?? false },
      hotspot: { routerConfigured: Boolean(hotspot?.routerId), profiles: hotspotCount[0]?.n ?? 0 },
      inbox: { autoReply: inbox?.autoReply ?? false },
    },
    environment: {
      nodeEnv: env.NODE_ENV,
      trustedProxiesSet: Boolean(env.API_TRUSTED_PROXIES),
      authUrlHttps: env.BETTER_AUTH_URL.startsWith("https://"),
      webOriginsHttps: env.WEB_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean).every((o) => o.startsWith("https://")),
      hostStatusDirSet: Boolean(env.HOST_STATUS_DIR),
      hostApprovalDirSet: Boolean(env.HOST_APPROVAL_DIR),
      isolirNetsSet: Boolean(env.PUBLIC_ISOLIR_TRUSTED_NETS),
    },
  };
}
