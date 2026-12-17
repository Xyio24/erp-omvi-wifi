/**
 * Seed data referensi. Idempoten: baris yang sudah ada TIDAK ditimpa,
 * jadi perubahan dari menu Pengaturan/Template Pesan aman saat seed dijalankan ulang.
 */
import {
  DEFAULT_ALARM_SETTINGS,
  DEFAULT_BILLING_JOBS_SETTINGS,
  DEFAULT_COMMISSION_SETTINGS,
  DEFAULT_COVERAGE_SETTINGS,
  DEFAULT_CUSTOMER_ID_STRATEGY,
  DEFAULT_GENIEACS_SETTINGS,
  DEFAULT_HELPDESK_SETTINGS,
  DEFAULT_INBOX_SETTINGS,
  DEFAULT_ISOLATION_MODE,
  DEFAULT_MESSAGE_TEMPLATES,
  DEFAULT_PORTAL_SETTINGS,
  DEFAULT_NOC_SETTINGS,
  DEFAULT_PAYMENT_GATEWAY_SETTINGS,
  DEFAULT_PAYMENT_INSTRUCTIONS,
  DEFAULT_PPPOE_SETTINGS,
  DEFAULT_HOTSPOT_SETTINGS,
  DEFAULT_SSID_TEMPLATE,
  DEFAULT_WORK_ORDER_SETTINGS,
  SYSTEM_CASH_CATEGORIES,
} from "@omvi/core";
import type { Db } from "./index";
import { cashAccounts, cashCategories, messageTemplates, ontModels, packages, settings, waTargets } from "./schema";

const PACKAGES = [
  { name: "7 Mbps", speedMbps: 7, price: 100_000 },
  { name: "15 Mbps", speedMbps: 15, price: 120_000 },
  { name: "30 Mbps", speedMbps: 30, price: 150_000 },
  { name: "50 Mbps", speedMbps: 50, price: 175_000 },
  { name: "100 Mbps", speedMbps: 100, price: 250_000 },
];

/** Dari sheet STOCK "Bank". Counter (lastNumber) diisi oleh skrip migrasi. */
const ONT_MODELS = [
  { name: "ZTE F609 - V1", prefix: "F609V1", brand: "ZTE", category: "ZTE Single-Band" },
  { name: "ZTE F609 - V2", prefix: "F609V2", brand: "ZTE", category: "ZTE Single-Band" },
  { name: "ZTE F609 - V3", prefix: "F609V3", brand: "ZTE", category: "ZTE Single-Band" },
  { name: "ZTE F670L - 5G", prefix: "F670L", brand: "ZTE", category: "ZTE Dual-Band" },
  { name: "ZTE F672Y", prefix: "F672Y", brand: "ZTE", category: "ZTE Single-Band" },
  { name: "HUAWEI HG8145V5", prefix: "HGV5", brand: "HUAWEI", category: "Huawei Dual-Band" },
  { name: "HUAWEI EG8145V5", prefix: "EGV5", brand: "HUAWEI", category: "Huawei Dual-Band" },
  { name: "HUAWEI HG8245H5", prefix: "HG45", brand: "HUAWEI", category: "Huawei Dual-Band" },
];

const CASH_ACCOUNTS = [
  { name: "Kas Tunai", type: "cash" as const },
  { name: "Rekening Transfer", type: "bank" as const },
];

/**
 * Kategori sistem (systemKey) + beberapa kategori bawaan yang bisa diubah/dihapus pengguna.
 * Database lama di-upgrade oleh migrasi 0006_finance_system_categories (ganti nama & tandai sistem).
 */
const CASH_CATEGORIES = [
  ...Object.entries(SYSTEM_CASH_CATEGORIES).map(([systemKey, c]) => ({
    name: c.name,
    direction: c.direction,
    system: true,
    systemKey,
    excludeFromPnl: c.excludeFromPnl,
  })),
  { name: "Biaya Pasang Baru", direction: "in" as const, system: false },
  { name: "Modal Pemilik", direction: "in" as const, system: false, excludeFromPnl: true },
  { name: "Prive Pemilik", direction: "out" as const, system: false, excludeFromPnl: true },
  { name: "Lainnya", direction: "both" as const, system: false },
];

const WA_TARGETS = [
  { key: "technician_group", name: "Grup Teknisi" },
  { key: "noc_group", name: "Grup NOC" },
];

const SETTINGS: Record<string, unknown> = {
  company: {
    name: process.env.COMPANY_NAME ?? "OMVI NET",
    /** Isi variabel {{info_rekening}}. Sengaja tidak di-hardcode: diisi dari env atau menu Pengaturan. */
    bankInfo: process.env.COMPANY_BANK_INFO ?? "",
    phone: process.env.COMPANY_PHONE ?? "",
    /** Nomor WhatsApp admin (62812…) untuk SSID hotspot "OMVI-{{nomor_admin}}". Kosong sampai diisi di Pengaturan. */
    adminWhatsapp: "",
    /** Alamat perusahaan di kuitansi (keputusan #54); diisi owner di Pengaturan. */
    address: process.env.COMPANY_ADDRESS ?? "",
  },
  /** Rekening/e-wallet halaman publik: kosong sampai diisi di Pengaturan (tidak pernah di-hardcode). */
  payment_instructions: { ...DEFAULT_PAYMENT_INSTRUCTIONS },
  customer_id: { strategy: DEFAULT_CUSTOMER_ID_STRATEGY },
  billing: { mode: "rolling", cycleDays: 30 },
  isolation: {
    /** Manual (keputusan owner 14 Des 2026): isolir lewat tombol di ERP; "auto" hanya bila owner mengaktifkan. */
    mode: DEFAULT_ISOLATION_MODE,
    isolateProfile: "ISOLIR",
    /** Toleransi hari setelah jatuh tempo: menggeser isolir otomatis DAN daftar kandidat isolir di mode manual (Penagihan). */
    graceDays: 0,
    graceMonths: 3,
    runAt: "00:05",
  },
  reminders: { offsetsDays: [2, 1], sendAt: "09:00" },
  /** Job harian penagihan di apps/worker (isolir jatuh tempo, reminder H-n, batas masa isolir). */
  billing_jobs: { ...DEFAULT_BILLING_JOBS_SETTINGS },
  optical_thresholds: { rxWarnDbm: -25, rxCritDbm: -27, rxHighDbm: -8, baselineDropDb: 2 },
  provisioning: {
    pppoeVlan: 666,
    hotspotVlan: 999,
    vlanProfile: "omvinet666",
    tcontProfile: "100M",
    /** SSID hotspot; {{nomor_admin}} = nomor WhatsApp admin dari pengaturan perusahaan. */
    ssidTemplate: DEFAULT_SSID_TEMPLATE,
  },
  whatsapp: { autoEnabled: false, minDelaySec: 5, maxDelaySec: 20, dailyLimit: 200 },
  /**
   * Aksi MikroTik (isolir, buka isolir, sinkron secret): dry-run sampai pemilik mematikannya.
   * defaultRouterId null = satu-satunya router PPPoE aktif.
   */
  mikrotik: { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60 },
  /**
   * Aksi tulis ke OLT ZTE (provisioning ONU, reboot, WiFi, rotasi password): dry-run sampai pemilik mematikannya.
   * Live butuh DUA saklar: pengaturan ini dimatikan DAN OLT yang bersangkutan diaktifkan live (dry-run menang).
   */
  zte: { dryRun: true },
  /** Cek coverage lead: radius maksimum ke ODP (meter) & jumlah kandidat ODP. */
  coverage: { ...DEFAULT_COVERAGE_SETTINGS },
  /** Fee PSB/AE & cashback: 0 sampai owner mengisinya (fee 0 tidak dicatat). */
  commissions: { ...DEFAULT_COMMISSION_SETTINGS },
  /** Work order: grup WA teknisi tujuan dispatch & kirim otomatis saat WO ditugaskan. */
  work_orders: { ...DEFAULT_WORK_ORDER_SETTINGS },
  /** Voucher hotspot: tanpa router/URL login; voucher hanya dijual setelah terbukti ada di router; komisi 0. */
  hotspot: { ...DEFAULT_HOTSPOT_SETTINGS },
  /** Inventaris: admin belum boleh menyetujui RAB (batas 0) sampai owner mengisi batas nominal. */
  inventory: { approvalLimit: 0 },
  /** Poller NOC: mati sampai OID SNMP ZTE diverifikasi & perangkat siap dipantau. */
  noc: { ...DEFAULT_NOC_SETTINGS, liveCharts: { ...DEFAULT_NOC_SETTINGS.liveCharts } },
  /** Koreksi OID SNMP ZTE hasil verifikasi NOC per model OLT; kosong = profil bawaan. */
  noc_snmp_profile: {},
  /** Payment gateway QRIS/VA: mati (provider "none") sampai owner memilih provider & menyimpan kunci. */
  payment_gateway: { ...DEFAULT_PAYMENT_GATEWAY_SETTINGS },
  /** Portal pelanggan: mati sampai pemilik menyalakannya (404 untuk /portal dan /api/portal/*). */
  portal: { ...DEFAULT_PORTAL_SETTINGS },
  /** Helpdesk: jam SLA per prioritas (24/7). */
  helpdesk: { slaHours: { ...DEFAULT_HELPDESK_SETTINGS.slaHours } },
  /** GenieACS (TR-069): mati, hanya-baca, WiFi lewat OLT sampai pemilik mengaktifkannya. */
  genieacs: { ...DEFAULT_GENIEACS_SETTINGS },
  /** Password PPPoE: satu password bersama untuk semua pelanggan (keputusan #40a); passwordnya diisi owner di Pengaturan. */
  pppoe: { ...DEFAULT_PPPOE_SETTINGS },
  /** Alarm NOC: debounce, korelasi root cause, tiket otomatis & notifikasi grup NOC (aktif bila poller NOC aktif). */
  alarms: { ...DEFAULT_ALARM_SETTINGS },
  /** Kotak masuk WhatsApp: balasan otomatis MATI, retensi pesan 12 bulan. */
  inbox: {
    ...DEFAULT_INBOX_SETTINGS,
    officeHours: { ...DEFAULT_INBOX_SETTINGS.officeHours, days: [...DEFAULT_INBOX_SETTINGS.officeHours.days] },
    keywords: { bill: [...DEFAULT_INBOX_SETTINGS.keywords.bill], ticket: [...DEFAULT_INBOX_SETTINGS.keywords.ticket], menu: [...DEFAULT_INBOX_SETTINGS.keywords.menu] },
  },
};

/** Isi data referensi. Idempoten (ON CONFLICT DO NOTHING). */
export async function seedDatabase(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(packages)
      .values(PACKAGES.map((p, i) => ({ ...p, mikrotikProfile: p.name, sortOrder: i + 1 })))
      .onConflictDoNothing({ target: packages.name });

    await tx.insert(ontModels).values(ONT_MODELS).onConflictDoNothing();
    await tx.insert(cashAccounts).values(CASH_ACCOUNTS).onConflictDoNothing({ target: cashAccounts.name });
    await tx.insert(cashCategories).values(CASH_CATEGORIES).onConflictDoNothing({ target: cashCategories.name });
    await tx.insert(waTargets).values(WA_TARGETS).onConflictDoNothing({ target: waTargets.key });

    await tx
      .insert(messageTemplates)
      .values(
        DEFAULT_MESSAGE_TEMPLATES.map((t) => ({
          key: t.key,
          name: t.name,
          description: t.description,
          audience: t.audience,
          sendMode: t.defaultMode,
          body: t.body,
        })),
      )
      .onConflictDoNothing({ target: messageTemplates.key });

    await tx
      .insert(settings)
      .values(Object.entries(SETTINGS).map(([key, value]) => ({ key, value })))
      .onConflictDoNothing({ target: settings.key });
  });
}
