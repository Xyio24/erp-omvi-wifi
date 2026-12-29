import { ACS_HIDDEN_SETTING_KEYS, COMPANY_ADDRESS_MAX, COMPANY_LOGO_SETTING_KEY, alarmSettingsSchema, billingJobsSettingsSchema, DEFAULT_INVENTORY_SETTINGS, DEFAULT_MIKROTIK_SETTINGS, DEFAULT_NOC_SETTINGS, LIVE_CHART_LIMITS, DEFAULT_PAYMENT_GATEWAY_SETTINGS, DEFAULT_SSID_TEMPLATE, DEFAULT_WO_VALIDATOR_ROLES, genieacsSettingsSchema, hotspotSettingsSchema, DEFAULT_PPPOE_SETTINGS, PPPOE_HIDDEN_SETTING_KEYS, pppoeSettingsSchema, SHEET_IMPORT_HIDDEN_SETTING_KEYS, INBOX_INTENTS, INBOX_LIMITS, ISOLATION_MODES, listCustomerIdStrategies, MAX_APPROVAL_LIMIT, MIKROTIK_WRITE_RATE_LIMIT, NOC_SETTING_LIMITS, normalizeKeyword, normalizeMsisdn, PAYMENT_INSTRUCTIONS_LIMITS, paymentGatewaySettingsSchema, ssidTemplateIssues, WO_VALIDATOR_ROLES } from "@omvi/core";
import { cashAccounts, eq, inArray, networkDevices, settings, type DbOrTx } from "@omvi/db";
import { pppoeRotations } from "@omvi/db/schema";
import { parseSnmpProfileOverrides } from "@omvi/zte";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { audit } from "../lib/audit";
import { v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { cancelStaleHeldMessages, type StaleCancelResult } from "../services/stale-messages";
import type { AuthedEnv, CurrentUser } from "../types";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "format jam HH:MM");
const dbm = z.number().min(-50).max(10);
/** Jam SLA tiket: 1 jam sampai 30 hari. */
const slaHours = z.number().int().min(1).max(720);
const nocInt =(key: keyof typeof NOC_SETTING_LIMITS) =>
  z.number().int().min(NOC_SETTING_LIMITS[key][0]).max(NOC_SETTING_LIMITS[key][1]);

/** Nomor WhatsApp admin: kosong atau nomor valid (disimpan dinormalisasi, mis. 6281200000001). */
const adminWhatsapp = z
  .string()
  .trim()
  .max(40)
  .default("")
  .transform((s, ctx) => {
    if (s === "") return "";
    const msisdn = normalizeMsisdn(s);
    if (!msisdn) {
      ctx.addIssue({ code: "custom", message: "Nomor WhatsApp admin tidak valid (contoh: 0812-0000-0001)" });
      return z.NEVER;
    }
    return msisdn;
  });

/** Template SSID hotspot, mis. "OMVI-{{nomor_admin}}" (variabel: nomor_admin, id_pelanggan). */
const ssidTemplate = z
  .string()
  .trim()
  .default(DEFAULT_SSID_TEMPLATE)
  .superRefine((t, ctx) => {
    for (const message of ssidTemplateIssues(t)) ctx.addIssue({ code: "custom", message });
  });

const accountText = (max: number) => z.string().trim().min(1, "Wajib diisi").max(max);
/** Nomor rekening/e-wallet: angka (boleh spasi, titik, strip), tanpa huruf supaya tidak dipakai menyisipkan teks bebas. */
const accountNumber = z.string().trim().regex(/^[0-9][0-9 .\-]{2,39}$/, "Nomor tidak valid (angka, spasi, titik, atau strip)");

/** Cara pembayaran yang tampil di halaman publik (isolir & cek tagihan). */
const paymentInstructions = z.object({
  bankAccounts: z
    .array(z.object({ bank: accountText(60), number: accountNumber, holder: accountText(80) }))
    .max(PAYMENT_INSTRUCTIONS_LIMITS.maxAccounts),
  ewallets: z
    .array(z.object({ name: accountText(60), number: accountNumber, holder: accountText(80) }))
    .max(PAYMENT_INSTRUCTIONS_LIMITS.maxAccounts),
  note: z.string().trim().max(500).default(""),
});

/** Skema setiap kunci pengaturan. Kunci di luar daftar ini ditolak. */
export const SETTING_SCHEMAS = {
  company: z.object({
    name: z.string().trim().min(1),
    bankInfo: z.string().trim(),
    phone: z.string().trim(),
    /** Nomor WhatsApp admin untuk SSID hotspot "OMVI-{{nomor_admin}}" (tidak pernah di-hardcode). */
    adminWhatsapp,
    /** Alamat perusahaan untuk kuitansi (keputusan #54); kosong = tidak dicetak. */
    address: z.string().trim().max(COMPANY_ADDRESS_MAX, `Alamat maksimal ${COMPANY_ADDRESS_MAX} karakter`).optional(),
  }),
  /** Rekening & e-wallet pembayaran untuk halaman publik /isolir dan /cek-tagihan (kosong bawaan). */
  payment_instructions: paymentInstructions,
  customer_id: z.object({
    strategy: z
      .string()
      .refine((k) => listCustomerIdStrategies().some((s) => s.key === k), "strategi ID tidak dikenal"),
  }),
  billing: z.object({ mode: z.literal("rolling"), cycleDays: z.number().int().min(1).max(90) }),
  isolation: z.object({
    /** manual (bawaan) = isolir lewat tombol di ERP; auto = job harian mengisolir yang lewat jatuh tempo. */
    mode: z.enum(ISOLATION_MODES).default("manual"),
    isolateProfile: z.string().trim().min(1),
    /** Toleransi hari setelah jatuh tempo: menggeser isolir otomatis DAN daftar kandidat isolir di mode manual (Penagihan). */
    graceDays: z.number().int().min(0).max(30).default(0),
    graceMonths: z.number().int().min(1).max(24),
    runAt: hhmm,
  }),
  reminders: z.object({ offsetsDays: z.array(z.number().int().min(0).max(30)).max(5), sendAt: hhmm }),
  /** Job harian penagihan di apps/worker: saklar, jam isolir jatuh tempo, batas kandidat cabut. */
  billing_jobs: billingJobsSettingsSchema,
  optical_thresholds: z
    .object({ rxWarnDbm: dbm, rxCritDbm: dbm, rxHighDbm: dbm, baselineDropDb: z.number().min(0.5).max(10) })
    .refine((t) => t.rxCritDbm < t.rxWarnDbm && t.rxWarnDbm < t.rxHighDbm, "urutan harus: kritis < peringatan < terlalu kuat"),
  provisioning: z.object({
    pppoeVlan: z.number().int().min(1).max(4094),
    hotspotVlan: z.number().int().min(1).max(4094),
    vlanProfile: z.string().trim().min(1),
    tcontProfile: z.string().trim().min(1),
    ssidTemplate,
  }),
  whatsapp: z
    .object({
      autoEnabled: z.boolean(),
      minDelaySec: z.number().int().min(0).max(600),
      maxDelaySec: z.number().int().min(0).max(600),
      dailyLimit: z.number().int().min(1).max(5000),
    })
    .refine((w) => w.minDelaySec <= w.maxDelaySec, "jeda minimum harus ≤ jeda maksimum"),
  /** Cek coverage lead: ODP aktif dengan port kosong dalam radius ini dianggap meng-cover. */
  coverage: z.object({
    maxDistanceM: z.number().int().min(10).max(5000),
    maxResults: z.number().int().min(1).max(20),
  }),
  /** Fee PSB (total per pemasangan, dibagi rata ke teknisi), fee AE per closing, cashback bawaan. */
  commissions: z.object({
    psbFeePerInstall: z.number().int().min(0).max(100_000_000),
    aeFeePerClosing: z.number().int().min(0).max(100_000_000),
    defaultCashback: z.number().int().min(0).max(100_000_000),
  }),
  /**
   * Aksi MikroTik lewat antrean jaringan. dryRun true (bawaan) = perintah tulis hanya dicatat.
   * defaultRouterId null = satu-satunya router PPPoE aktif.
   */
  mikrotik: z.object({
    dryRun: z.boolean(),
    defaultRouterId: z.uuid("Router tidak valid").nullable().default(null),
    /** Batas perintah tulis per router per menit (#56); worker membacanya ulang tiap job, tanpa restart. */
    writeRateLimitPerMinute: z
      .number()
      .int("harus bilangan bulat")
      .min(MIKROTIK_WRITE_RATE_LIMIT.min, `minimal ${MIKROTIK_WRITE_RATE_LIMIT.min} per menit`)
      .max(MIKROTIK_WRITE_RATE_LIMIT.max, `maksimal ${MIKROTIK_WRITE_RATE_LIMIT.max} per menit`)
      .default(MIKROTIK_WRITE_RATE_LIMIT.default),
  }),
  /**
   * Kill switch aksi tulis ke OLT ZTE. dryRun true (bawaan) = perintah hanya dicatat, OLT tidak diubah
   * (scan/baca tetap jalan). Live juga butuh olts.live_mode; hanya owner/super admin yang boleh mengubahnya.
   */
  zte: z.object({ dryRun: z.boolean() }),
  /** Work order: grup WA teknisi (kunci di menu Pesan WhatsApp › Grup tujuan) & kirim otomatis saat ditugaskan. */
  work_orders: z.object({
    technicianGroupKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "kunci grup: huruf kecil, angka, _ (2–40 karakter)"),
    dispatchOnAssign: z.boolean(),
    /** Role (selain owner, yang selalu boleh) yang boleh memvalidasi WO; bawaan super admin + admin (keputusan #73). */
    validatorRoles: z.array(z.enum(WO_VALIDATOR_ROLES)).max(WO_VALIDATOR_ROLES.length).default([...DEFAULT_WO_VALIDATOR_ROLES]),
  }),
  /** Helpdesk: target penyelesaian tiket (jam, 24/7) per prioritas. */
  helpdesk: z.object({
    slaHours: z
      .object({
        urgent: slaHours,
        high: slaHours,
        normal: slaHours,
        low: slaHours,
      })
      .refine((s) => s.urgent <= s.high && s.high <= s.normal && s.normal <= s.low, "jam SLA harus makin longgar: mendesak ≤ tinggi ≤ normal ≤ rendah"),
  }),
  /** Voucher hotspot: router bawaan, URL login/DNS untuk kartu, izin jual sebelum tersinkron, komisi reseller. */
  hotspot: hotspotSettingsSchema,
  /** Kotak masuk WhatsApp: balasan otomatis (bawaan mati), jam kerja, kata kunci, batas per pengirim, retensi. */
  inbox: z.object({
    autoReply: z.boolean(),
    officeHours: z.object({
      enabled: z.boolean(),
      days: z.array(z.number().int().min(1).max(7)).max(7),
      start: hhmm,
      end: hhmm,
    }),
    keywords: z.object(
      Object.fromEntries(
        INBOX_INTENTS.map((intent) => [
          intent,
          z
            .array(
              z
                .string()
                .trim()
                .max(INBOX_LIMITS.maxKeywordLength)
                .refine((k) => /^[\p{L}\p{N}]+$/u.test(normalizeKeyword(k)) && !/\s/.test(k.trim()), "kata kunci: satu kata tanpa spasi"),
            )
            .min(1, "isi minimal satu kata kunci")
            .max(INBOX_LIMITS.maxKeywordsPerIntent),
        ]),
      ) as Record<(typeof INBOX_INTENTS)[number], z.ZodArray<z.ZodString>>,
    ),
    perSenderLimitPerHour: z.number().int().min(INBOX_LIMITS.perSenderLimitPerHour[0]).max(INBOX_LIMITS.perSenderLimitPerHour[1]),
    retentionMonths: z.number().int().min(INBOX_LIMITS.retentionMonths[0]).max(INBOX_LIMITS.retentionMonths[1]),
  }).refine((s) => new Set(INBOX_INTENTS.flatMap((i) => s.keywords[i].map(normalizeKeyword))).size === INBOX_INTENTS.flatMap((i) => s.keywords[i]).length, "kata kunci tidak boleh dipakai dua aksi sekaligus"),
  /** Payment gateway QRIS / virtual account. Bawaan "none" (mati); kunci API disimpan terpisah (terenkripsi, write-only). */
  payment_gateway: paymentGatewaySettingsSchema,
  /** Portal pelanggan (/portal): nonaktif bawaan; nonaktif = /portal dan /api/portal/* menjawab 404. */
  portal: z.object({
    enabled: z.boolean().default(false),
    /** Kirim OTP login lewat WhatsApp (tautan login dari staf tetap bisa dipakai). */
    otpViaWhatsapp: z.boolean().default(true),
    allowWifiChange: z.boolean().default(true),
    allowTicket: z.boolean().default(true),
  }),
  /** Inventaris: batas total RAB (rupiah) yang boleh disetujui admin; 0 = hanya owner/super admin (keputusan owner #64). */
  inventory: z.object({ approvalLimit: z.number().int().min(0).max(MAX_APPROVAL_LIMIT).default(DEFAULT_INVENTORY_SETTINGS.approvalLimit) }),
  /** Poller NOC (apps/poller). Bawaan nonaktif: tidak ada OLT/router yang dihubungi. */
  noc: z.object({
    enabled: z.boolean(),
    onuStateIntervalSec: nocInt("onuStateIntervalSec"),
    opticalIntervalSec: nocInt("opticalIntervalSec"),
    trafficIntervalSec: nocInt("trafficIntervalSec"),
    snmpTimeoutMs: nocInt("snmpTimeoutMs"),
    maxConcurrentDevices: nocInt("maxConcurrentDevices"),
    /** Batas grafik traffic live (#103): per pengguna, total server, dan lama grafik (menit). */
    liveCharts: z
    .object({
      perUser: z.number().int().min(LIVE_CHART_LIMITS.perUser[0]).max(LIVE_CHART_LIMITS.perUser[1]),
      total: z.number().int().min(LIVE_CHART_LIMITS.total[0]).max(LIVE_CHART_LIMITS.total[1]),
      durationMinutes: z.number().int().min(LIVE_CHART_LIMITS.durationMinutes[0]).max(LIVE_CHART_LIMITS.durationMinutes[1]),
    })
    .default({ ...DEFAULT_NOC_SETTINGS.liveCharts }),
  }),
  /** GenieACS (TR-069 ACS) untuk ONT. Bawaan mati & hanya-baca; kredensial NBI di baris terpisah (routes/acs.ts). */
  genieacs: genieacsSettingsSchema,
  /** Mode password PPPoE (keputusan #40a): "shared" = satu password bersama, "unique" = unik per layanan. Password bersamanya disimpan terpisah (routes/pppoe.ts). */
  pppoe: pppoeSettingsSchema,
  /** Alarm NOC (mesin apps/worker): debounce, korelasi root cause, tiket otomatis & notifikasi grup NOC. docs/alarm-noc.md */
  alarms: alarmSettingsSchema,
  /** Laporan harian kestabilan koneksi ke grup NOC (worker, tiap 16.00 WIB). Bawaan menyala; tetap tertahan selama kirim otomatis WhatsApp mati. */
  noc_report: z.object({ enabled: z.boolean() }),
  /**
   * Koreksi profil OID SNMP ZTE hasil verifikasi NOC (docs/noc-verifikasi-snmp.md), per model OLT:
   * { "C320": { "onuRxPower": { "scale": 0.002 }, "verified": true } }. Kosong = profil bawaan.
   */
  noc_snmp_profile: z.record(z.string(), z.unknown()).transform((value, ctx) => {
    try {
      return parseSnmpProfileOverrides(value);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : "profil SNMP tidak valid" });
      return z.NEVER;
    }
  }),
} as const;

/** Kunci yang boleh diubah role selain owner/super admin (selebihnya khusus owner/super admin). */
const ADMIN_WRITABLE_KEYS: readonly SettingKey[] = ["payment_instructions"];

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  if (!row) throw new HTTPException(500, { message: `Pengaturan '${key}' belum di-seed` });
  return SETTING_SCHEMAS[key].parse(row.value) as SettingValue<K>;
}

/** Seperti getSetting, tetapi memakai nilai bawaan bila kunci belum di-seed (mis. pengaturan baru setelah update). */
export async function getSettingOrDefault<K extends SettingKey>(key: K, fallback: SettingValue<K>): Promise<SettingValue<K>> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return row ? (SETTING_SCHEMAS[key].parse(row.value) as SettingValue<K>) : fallback;
}

const keyParam = z.object({ key: z.enum(Object.keys(SETTING_SCHEMAS) as [SettingKey, ...SettingKey[]]) });

/**
 * Keputusan owner #130/#153: membaca pengaturan hanya untuk owner, super admin, admin dan NOC. Kasir, sales dan
 * teknisi mendapat 403; yang mereka butuhkan tersedia di endpoint khusus yang lebih sempit (mis. data kasir,
 * /api/payment-gateway/public-settings).
 */
const canReadSettings = requireRole("admin", "noc");

export const settingsRoutes = new Hono<AuthedEnv>()
  .get("/", canReadSettings, async (c) => {
    const rows = await db.select().from(settings);
    // Baris rahasia/internal (kredensial NBI terenkripsi, status sinkron ACS, kunci penyimpanan impor) tidak pernah dikirim ke browser
    const hidden = (key: string) =>
      ACS_HIDDEN_SETTING_KEYS.includes(key) || PPPOE_HIDDEN_SETTING_KEYS.includes(key) || SHEET_IMPORT_HIDDEN_SETTING_KEYS.includes(key) || key === COMPANY_LOGO_SETTING_KEY;
    return c.json(Object.fromEntries(rows.filter((r) => !hidden(r.key)).map((r) => [r.key, r.value])));
  })
  .get("/customer-id-strategies", canReadSettings, (c) =>
    c.json(listCustomerIdStrategies().map((s) => ({ key: s.key, label: s.label, description: s.description }))),
  )
  .put("/:key", v("param", keyParam), v("json", z.unknown()), async (c) => {
    const { key } = c.req.valid("param");
    const user = c.get("user");
    if (!hasRole(user, ADMIN_WRITABLE_KEYS.includes(key) ? ["admin"] : [])) {
      throw new HTTPException(403, { message: "Anda tidak punya akses untuk aksi ini" });
    }
    const value = SETTING_SCHEMAS[key].parse(c.req.valid("json"));
    const extra: { staleCancelled?: StaleCancelResult } = {};
    const saved = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(settings).where(eq(settings.key, key)).for("update");
      if (key === "mikrotik") await checkMikrotikSetting(tx, user, before?.value, value as SettingValue<"mikrotik">);
      if (key === "payment_gateway") await checkPaymentGatewaySetting(tx, value as SettingValue<"payment_gateway">);
      const [row] = await tx
        .insert(settings)
        .values({ key, value, updatedBy: user.id })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: user.id, updatedAt: new Date() } })
        .returning();
      await audit(c, tx, { action: "settings.update", entityType: "settings", entityId: key, before: before?.value, after: value });
      if (key === "mikrotik") {
        const prevDryRun = SETTING_SCHEMAS.mikrotik.safeParse(before?.value).data?.dryRun ?? DEFAULT_MIKROTIK_SETTINGS.dryRun;
        const nextDryRun = (value as SettingValue<"mikrotik">).dryRun;
        if (prevDryRun !== nextDryRun) {
          // Catatan audit tersendiri: mematikan dry-run berarti aksi isolir dsb. benar-benar mengubah router
          await audit(c, tx, {
            action: nextDryRun ? "mikrotik.dry_run_enabled" : "mikrotik.dry_run_disabled",
            entityType: "settings",
            entityId: key,
            before: { dryRun: prevDryRun },
            after: { dryRun: nextDryRun },
          });
        }
      }
      if (key === "whatsapp") {
        const wasOn = SETTING_SCHEMAS.whatsapp.safeParse(before?.value).data?.autoEnabled ?? false;
        // Kirim otomatis baru dinyalakan: pesan "Ditahan" yang basi dibatalkan, bukan terkirim (keputusan owner #78/#85/#148)
        if (!wasOn && (value as SettingValue<"whatsapp">).autoEnabled) extra.staleCancelled = await cancelStaleHeldMessages(c, tx);
      }
      if (key === "zte") {
        const prevDryRun = SETTING_SCHEMAS.zte.safeParse(before?.value).data?.dryRun ?? true;
        const nextDryRun = (value as SettingValue<"zte">).dryRun;
        if (prevDryRun !== nextDryRun) {
          // Catatan audit tersendiri: mematikan dry-run mengizinkan OLT yang diaktifkan live benar-benar diubah
          await audit(c, tx, {
            action: nextDryRun ? "zte.dry_run_enabled" : "zte.dry_run_disabled",
            entityType: "settings",
            entityId: key,
            before: { dryRun: prevDryRun },
            after: { dryRun: nextDryRun },
          });
        }
      }
      if (key === "pppoe") {
        const prev = SETTING_SCHEMAS.pppoe.safeParse(before?.value).data ?? DEFAULT_PPPOE_SETTINGS;
        const next = value as SettingValue<"pppoe">;
        if (prev.mode !== next.mode) {
          // Catatan audit tersendiri: mode menentukan apakah layanan baru memakai password bersama atau unik
          await audit(c, tx, { action: "pppoe.mode_changed", entityType: "settings", entityId: key, before: { mode: prev.mode }, after: { mode: next.mode } });
          if (next.mode === "shared") {
            // Rotasi yang ONU-nya belum tersentuh (pending/gagal) dibatalkan: worker tidak boleh menulis password acak
            // ke ONU setelah keputusan password bersama. Yang sudah/mungkin menyentuh ONU dibiarkan terbuka agar bisa diselesaikan.
            const cancelled = await tx
              .update(pppoeRotations)
              .set({ status: "cancelled", newPasswordEnc: null, completedAt: new Date(), error: "Dibatalkan otomatis: mode password PPPoE bersama diaktifkan" })
              .where(inArray(pppoeRotations.status, ["pending", "failed"]))
              .returning({ id: pppoeRotations.id });
            if (cancelled.length > 0) {
              await audit(c, tx, { action: "pppoe.rotations_cancelled", entityType: "settings", entityId: key, after: { count: cancelled.length, reason: "mode_shared" } });
            }
          }
        }
      }
      if (key === "genieacs") {
        const prev = SETTING_SCHEMAS.genieacs.safeParse(before?.value).data ?? { enabled: false, liveWrites: false };
        const next = value as SettingValue<"genieacs">;
        if (prev.liveWrites !== next.liveWrites) {
          // Catatan audit tersendiri: liveWrites menyala = reboot/ganti WiFi benar-benar dikirim ke ONT
          await audit(c, tx, {
            action: next.liveWrites ? "genieacs.live_writes_enabled" : "genieacs.live_writes_disabled",
            entityType: "settings",
            entityId: key,
            before: { liveWrites: prev.liveWrites },
            after: { liveWrites: next.liveWrites },
          });
        }
      }
      return row!;
    });
    // Kunci "whatsapp": sertakan jumlah pesan basi yang dibatalkan agar web bisa menampilkannya (toast)
    return c.json(key === "whatsapp" && extra.staleCancelled ? { ...(saved.value as object), staleCancelled: extra.staleCancelled.total } : saved.value);
  });

/**
 * Pengaman pengaturan "mikrotik": dry-run hanya boleh diubah owner/super admin (dicek ulang di sini
 * walau route sudah dibatasi, supaya tetap aman bila hak akses route lain dilonggarkan), dan router
 * bawaan harus router PPPoE yang terdaftar & aktif.
 */
async function checkMikrotikSetting(tx: DbOrTx, user: CurrentUser, before: unknown, next: SettingValue<"mikrotik">) {
  const prev = SETTING_SCHEMAS.mikrotik.safeParse(before).data ?? DEFAULT_MIKROTIK_SETTINGS;
  if (prev.dryRun !== next.dryRun && !user.roles.some((r) => r === "owner" || r === "super_admin")) {
    throw new HTTPException(403, { message: "Hanya owner/super admin yang boleh mengubah mode dry-run MikroTik" });
  }
  if (next.defaultRouterId) {
    const [router] = await tx
      .select({ role: networkDevices.role, active: networkDevices.active })
      .from(networkDevices)
      .where(eq(networkDevices.id, next.defaultRouterId));
    if (!router) throw new HTTPException(400, { message: "Router bawaan tidak ditemukan" });
    if (router.role !== "pppoe_server") throw new HTTPException(400, { message: "Router bawaan harus berperan PPPoE server" });
    if (!router.active) throw new HTTPException(400, { message: "Router bawaan sedang nonaktif" });
  }
}

/** Pengaman pengaturan "payment_gateway": akun kas tujuan harus rekening bank/e-wallet yang aktif (bukan kas tunai). */
async function checkPaymentGatewaySetting(tx: DbOrTx, next: SettingValue<"payment_gateway">) {
  // Simulator hanya untuk sandbox: di production ia akan menampilkan QR/VA palsu dan mengizinkan pembayaran tanpa uang.
  // Pemeriksaan ada di sini (bukan di skema) agar nilai lama yang sudah tersimpan tetap terbaca dan dinonaktifkan oleh layanan.
  if (next.provider === "simulator" && next.environment === "production") {
    throw new HTTPException(400, { message: "Simulator hanya untuk lingkungan sandbox; pilih provider sungguhan untuk production" });
  }
  if (!next.cashAccountId) return;
  const [acc] = await tx.select({ type: cashAccounts.type, active: cashAccounts.active }).from(cashAccounts).where(eq(cashAccounts.id, next.cashAccountId));
  if (!acc) throw new HTTPException(400, { message: "Akun kas tujuan tidak ditemukan" });
  if (!acc.active) throw new HTTPException(400, { message: "Akun kas tujuan sedang nonaktif" });
  if (acc.type === "cash") throw new HTTPException(400, { message: "Akun kas tujuan harus rekening bank / e-wallet, bukan kas tunai" });
}
