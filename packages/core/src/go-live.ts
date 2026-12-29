/**
 * Kesiapan go-live: aturan murni yang mengubah "fakta" konfigurasi (dikumpulkan API dari database,
 * pengaturan, berkas status host, dan environment) menjadi daftar pemeriksaan berstatus
 * ok / peringatan / belum, lengkap dengan tautan ke halaman tempat memperbaikinya.
 *
 * Tanpa I/O dan tanpa menyentuh perangkat: fakta hanya berisi angka, boolean, dan teks pendek.
 * Rahasia (password, community, kunci API, nilai env) TIDAK pernah menjadi bagian fakta;
 * hanya penanda "sudah diisi" yang boleh.
 */

import type { PppoeSharedFacts } from "./pppoe-shared";

export const READINESS_STATUSES = ["ok", "warning", "pending"] as const;
export type ReadinessStatus = (typeof READINESS_STATUSES)[number];

export const READINESS_STATUS_LABELS: Record<ReadinessStatus, string> = {
  ok: "Siap",
  warning: "Peringatan",
  pending: "Belum",
};

export const READINESS_GROUPS = ["perusahaan", "jaringan", "olt_noc", "whatsapp", "server", "akses", "migrasi", "opsional"] as const;
export type ReadinessGroup = (typeof READINESS_GROUPS)[number];

export const READINESS_GROUP_LABELS: Record<ReadinessGroup, string> = {
  perusahaan: "Data perusahaan & keuangan",
  jaringan: "Router MikroTik & isolir",
  olt_noc: "OLT & NOC",
  whatsapp: "WhatsApp",
  server: "Server & lingkungan",
  akses: "Akun pegawai",
  migrasi: "Migrasi data spreadsheet",
  opsional: "Fitur opsional",
};

/** Peran akun yang diperiksa (sama dengan enum staff_role). */
export const READINESS_ROLES = ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"] as const;
export type ReadinessRole = (typeof READINESS_ROLES)[number];

export const READINESS_ROLE_LABELS: Record<ReadinessRole, string> = {
  owner: "Owner",
  super_admin: "Super Admin",
  admin: "Admin / CS",
  kasir: "Kasir",
  noc: "NOC",
  teknisi: "Teknisi",
  sales: "Sales",
};

/** Perintah migrasi spreadsheet (scripts/migrate-sheets) yang diperiksa, berurutan. */
export const READINESS_IMPORTS = ["topology", "customers", "leads", "work-orders", "payments", "cash", "stock"] as const;
export type ReadinessImport = (typeof READINESS_IMPORTS)[number];

export const READINESS_IMPORT_LABELS: Record<ReadinessImport, string> = {
  topology: "Topologi (area, RK, ODP)",
  customers: "Pelanggan, layanan & ONT",
  leads: "Lead sales",
  "work-orders": "Work order RK/ODP terbuka",
  payments: "Riwayat pembayaran",
  cash: "Buku kas",
  stock: "Stok barang & ONT",
};

/** Pelaku audit log yang dipakai skrip migrasi (scripts/migrate-sheets). */
export const MIGRATION_AUDIT_ACTOR = "migrasi-spreadsheet";

/**
 * Aksi audit log yang ditulis tiap perintah migrasi. Dipakai untuk mengetahui impor mana yang sudah
 * diterapkan: skrip hanya menulis audit saat --apply (dry-run tidak menulis apa pun).
 */
export const IMPORT_AUDIT_ACTIONS: Record<ReadinessImport, readonly string[]> = {
  topology: ["area.create", "area.update", "rk.create", "rk.update", "odp.create", "odp.update"],
  customers: ["customer.create", "customer.update", "subscription.create", "subscription.update"],
  leads: ["lead.create", "lead.update"],
  "work-orders": ["work_order.create"],
  payments: ["payment.create", "payment.update"],
  cash: ["cash_transaction.create", "cash_transaction.update"],
  stock: ["item.create", "item.update", "stock_movement.create", "stock_movement.update", "ont_model.create", "ont_model.update"],
};

/** Jumlah catatan migrasi per perintah dari hitungan audit log per aksi. */
export function countImports(rows: readonly { action: string; n: number }[]): Record<ReadinessImport, number> {
  const out = Object.fromEntries(READINESS_IMPORTS.map((i) => [i, 0])) as Record<ReadinessImport, number>;
  for (const row of rows) {
    for (const name of READINESS_IMPORTS) {
      if (IMPORT_AUDIT_ACTIONS[name].includes(row.action)) out[name] += row.n;
    }
  }
  return out;
}

/**
 * Impor yang wajib sebelum go-live (lainnya disarankan; boleh kosong bila sheet tidak memuat barisnya).
 * Diekspor supaya menu Impor Data memakai daftar wajib yang sama untuk menandai langkah "selesai".
 */
export const READINESS_REQUIRED_IMPORTS: readonly ReadinessImport[] = ["topology", "customers", "payments", "cash", "stock"];

/** Peran yang wajib punya minimal satu akun login aktif; sisanya hanya peringatan. */
const REQUIRED_ROLES: readonly ReadinessRole[] = ["owner", "admin", "kasir", "teknisi"];

export interface ReadinessLink {
  /** Path halaman web (mis. "/settings"). */
  to: string;
  label: string;
}

export interface ReadinessCheck {
  key: string;
  group: ReadinessGroup;
  label: string;
  status: ReadinessStatus;
  /** Penjelasan singkat hasil pemeriksaan (Indonesia, tanpa rahasia). */
  detail: string;
  /** Waktu terkait (ISO) bila ada, mis. backup terakhir; ditampilkan UI dengan format tanggal. */
  at: string | null;
  link: ReadinessLink | null;
  /** true = fitur opsional; tidak ikut menentukan kesiapan. */
  optional: boolean;
  /** Wajib ok sebelum go-live. Pemeriksaan tidak wajib hanya memberi peringatan. */
  required: boolean;
}

export interface JobFact {
  available: boolean;
  state: "running" | "ok" | "failed" | null;
  lastSuccessAt: string | null;
  warning: "overdue" | "stuck" | null;
}

export interface RouterFact {
  name: string;
  role: "pppoe_server" | "core" | "other";
  active: boolean;
  apiTls: boolean;
  hasUsername: boolean;
  hasPassword: boolean;
  /** Sidik jari sertifikat sudah dipin. */
  tlsPinned: boolean;
  liveMode: boolean;
}

export interface OltFact {
  name: string;
  model: string;
  hasMgmtHost: boolean;
  hasSnmpCommunity: boolean;
  hasCliCredentials: boolean;
  liveMode: boolean;
}

export interface GoLiveFacts {
  company: { name: string; phone: string; adminWhatsapp: string; bankInfo: string };
  paymentInstructions: { bankAccounts: number; ewallets: number };
  commissions: { psbFeePerInstall: number; aeFeePerClosing: number; defaultCashback: number };
  activeCashAccounts: number;
  packages: { active: number; withoutProfile: number };
  isolation: {
    mode: "manual" | "auto";
    isolateProfile: string;
    /** Waktu eksekusi terakhir isolir/buka isolir per hasil (dari isolation_events). */
    lastOkAt: string | null;
    lastFailedAt: string | null;
    lastDryRunAt: string | null;
  };
  mikrotik: { dryRun: boolean };
  /** Mode password PPPoE (#40a) dan keadaan password bersama; tanpa nilai password. */
  pppoe: PppoeSharedFacts;
  routers: RouterFact[];
  zte: { dryRun: boolean };
  olts: OltFact[];
  /** Model OLT yang profil SNMP-nya sudah ditandai verified (setting noc_snmp_profile). */
  snmpVerifiedModels: string[];
  noc: { enabled: boolean };
  nocGroupChatId: boolean;
  technicianGroupChatId: boolean;
  whatsapp: {
    wahaConfigured: boolean;
    webhookConfigured: boolean;
    autoEnabled: boolean;
    /** Pesan WAHA terakhir yang terkirim (ISO) atau null bila belum pernah. */
    lastWahaSentAt: string | null;
  };
  host: { statusDirConfigured: boolean; backup: JobFact; restoreTest: JobFact };
  migrations: { expected: number | null; applied: number; pending: number | null };
  /** Jumlah akun pegawai aktif per peran; withLogin = punya akun login. */
  staff: Record<ReadinessRole, { total: number; withLogin: number }>;
  /** Jumlah baris yang ditulis skrip migrasi per perintah (dari audit log). */
  imports: Record<ReadinessImport, number>;
  optional: {
    paymentGateway: { provider: "none" | string; environment: "sandbox" | "production" | string };
    portal: { enabled: boolean };
    genieacs: { enabled: boolean; liveWrites: boolean };
    hotspot: { routerConfigured: boolean; profiles: number };
    inbox: { autoReply: boolean };
  };
  environment: {
    nodeEnv: "development" | "production" | "test";
    trustedProxiesSet: boolean;
    authUrlHttps: boolean;
    webOriginsHttps: boolean;
    hostStatusDirSet: boolean;
    hostApprovalDirSet: boolean;
    isolirNetsSet: boolean;
  };
}

export interface GoLiveReport {
  checks: ReadinessCheck[];
  /** Hitungan semua pemeriksaan wajib (opsional tidak dihitung). */
  summary: {
    required: number;
    ok: number;
    warning: number;
    pending: number;
    /** Pemeriksaan wajib yang belum siap (status "belum"). */
    blockers: number;
    /** true bila tidak ada pemeriksaan wajib yang berstatus "belum". */
    ready: boolean;
  };
}

type Draft = Omit<ReadinessCheck, "optional" | "required" | "at" | "link"> & {
  at?: string | null;
  link?: ReadinessLink | null;
  optional?: boolean;
  required?: boolean;
};

const link = (to: string, label: string): ReadinessLink => ({ to, label });

function finish(d: Draft): ReadinessCheck {
  const optional = d.optional ?? false;
  return { ...d, at: d.at ?? null, link: d.link ?? null, optional, required: optional ? false : (d.required ?? true) };
}

const filled = (s: string) => s.trim().length > 0;
const plural = (n: number, one: string) => `${n} ${one}`;

/** Waktu ISO terbaru dari beberapa nilai (null diabaikan). */
function latest(...values: (string | null)[]): string | null {
  const present = values.filter((v): v is string => Boolean(v));
  return present.length === 0 ? null : present.reduce((a, b) => (new Date(a).getTime() >= new Date(b).getTime() ? a : b));
}

function isAfterOrEqual(a: string | null, b: string | null): boolean {
  if (!a) return false;
  if (!b) return true;
  return new Date(a).getTime() >= new Date(b).getTime();
}

// ---------------------------------------------------------------------------
// Pemeriksaan per kelompok
// ---------------------------------------------------------------------------

function companyChecks(f: GoLiveFacts): Draft[] {
  const out: Draft[] = [];
  const missing = [!filled(f.company.name) && "nama perusahaan", !filled(f.company.phone) && "telepon", !filled(f.company.bankInfo) && "info rekening"].filter(Boolean);
  out.push({
    key: "company_data",
    group: "perusahaan",
    label: "Data perusahaan",
    status: missing.length === 0 ? "ok" : "pending",
    detail: missing.length === 0 ? "Nama, telepon, dan info rekening sudah diisi." : `Belum diisi: ${missing.join(", ")}.`,
    link: link("/settings", "Pengaturan > Perusahaan"),
  });
  out.push({
    key: "admin_whatsapp",
    group: "perusahaan",
    label: "Nomor WhatsApp admin",
    status: filled(f.company.adminWhatsapp) ? "ok" : "pending",
    detail: filled(f.company.adminWhatsapp)
      ? "Terisi (dipakai untuk SSID hotspot OMVI-<nomor> dan tautan bantuan)."
      : "Belum diisi; SSID hotspot dan tautan WhatsApp admin di halaman publik membutuhkannya.",
    link: link("/settings", "Pengaturan > Perusahaan"),
  });
  const accounts = f.paymentInstructions.bankAccounts + f.paymentInstructions.ewallets;
  out.push({
    key: "payment_instructions",
    group: "perusahaan",
    label: "Cara pembayaran (halaman isolir & cek tagihan)",
    status: accounts > 0 ? "ok" : "pending",
    detail:
      accounts > 0
        ? `${plural(f.paymentInstructions.bankAccounts, "rekening bank")} dan ${plural(f.paymentInstructions.ewallets, "e-wallet")} tampil di halaman publik.`
        : "Belum ada rekening/e-wallet; pelanggan isolir tidak tahu ke mana harus membayar.",
    link: link("/settings", "Pengaturan > Cara pembayaran (halaman publik)"),
  });
  const { psbFeePerInstall: psb, aeFeePerClosing: ae, defaultCashback: cb } = f.commissions;
  const feeSet = psb > 0 || ae > 0 || cb > 0;
  out.push({
    key: "fees",
    group: "perusahaan",
    label: "Nominal fee PSB / AE & cashback",
    status: feeSet ? "ok" : "warning",
    detail: feeSet
      ? "Nominal fee/cashback sudah diisi."
      : "Semua nominal masih 0: fee tidak akan tercatat saat WO divalidasi. Isi bila memang ada fee, atau abaikan bila sengaja 0.",
    link: link("/settings", "Pengaturan > Fee & cashback"),
    required: false,
  });
  out.push({
    key: "cash_accounts",
    group: "perusahaan",
    label: "Akun kas aktif",
    status: f.activeCashAccounts > 0 ? "ok" : "pending",
    detail: f.activeCashAccounts > 0 ? `${plural(f.activeCashAccounts, "akun kas aktif")}.` : "Belum ada akun kas aktif; kasir tidak bisa mencatat pembayaran.",
    link: link("/finance", "Keuangan"),
  });
  const pk = f.packages;
  out.push({
    key: "packages",
    group: "perusahaan",
    label: "Paket dengan profil MikroTik",
    status: pk.active === 0 ? "pending" : pk.withoutProfile > 0 ? "warning" : "ok",
    detail:
      pk.active === 0
        ? "Belum ada paket aktif. Paket belum punya halaman web: dibuat lewat POST /api/packages atau migrasi pelanggan (docs/cutover.md)."
        : pk.withoutProfile > 0
          ? `${plural(pk.withoutProfile, "paket aktif")} belum punya nama profil MikroTik; aksi router akan gagal untuk paket itu. Ubah lewat PATCH /api/packages/<id> (belum ada halaman web).`
          : `${plural(pk.active, "paket aktif")}, semuanya punya profil MikroTik.`,
    link: null,
  });
  return out;
}

function networkChecks(f: GoLiveFacts): Draft[] {
  const out: Draft[] = [];
  const pppoe = f.routers.filter((r) => r.role === "pppoe_server" && r.active);
  const routersLink = link("/network/routers", "Router MikroTik");
  const noCreds = pppoe.filter((r) => !r.hasUsername || !r.hasPassword);
  out.push({
    key: "routers_configured",
    group: "jaringan",
    label: "Router PPPoE terdaftar & kredensial API",
    status: pppoe.length === 0 ? "pending" : noCreds.length > 0 ? "warning" : "ok",
    detail:
      pppoe.length === 0
        ? "Belum ada router PPPoE aktif."
        : noCreds.length > 0
          ? `Username/password API belum lengkap: ${noCreds.map((r) => r.name).join(", ")}.`
          : `${plural(pppoe.length, "router PPPoE aktif")} dengan kredensial API terisi.`,
    link: routersLink,
  });
  const notTls = pppoe.filter((r) => !r.apiTls);
  const notPinned = pppoe.filter((r) => r.apiTls && !r.tlsPinned);
  out.push({
    key: "routers_tls",
    group: "jaringan",
    label: "Koneksi TLS & sidik jari sertifikat dipin",
    status: pppoe.length === 0 ? "pending" : notTls.length > 0 ? "warning" : notPinned.length > 0 ? "warning" : "ok",
    detail:
      pppoe.length === 0
        ? "Menunggu router terdaftar."
        : notTls.length > 0
          ? `Tanpa TLS (api-ssl): ${notTls.map((r) => r.name).join(", ")}. Mode live mewajibkan TLS.`
          : notPinned.length > 0
            ? `Sidik jari sertifikat belum dipin: ${notPinned.map((r) => r.name).join(", ")}.`
            : "Semua router memakai TLS dengan sidik jari sertifikat yang dipin.",
    link: routersLink,
  });
  const liveRouters = pppoe.filter((r) => r.liveMode);
  out.push({
    key: "routers_live",
    group: "jaringan",
    label: "Mode live router",
    status: liveRouters.length === 0 ? "pending" : f.mikrotik.dryRun ? "warning" : "ok",
    detail:
      liveRouters.length === 0
        ? "Belum ada router yang diizinkan live (aman: semua aksi masih dry-run). Dinyalakan owner satu per satu saat cutover."
        : f.mikrotik.dryRun
          ? `${plural(liveRouters.length, "router")} diizinkan live, tetapi saklar global dry-run MikroTik masih menyala sehingga perintah belum dikirim.`
          : `${plural(liveRouters.length, "router")} live dan dry-run global mati: aksi isolir/buka isolir benar-benar mengubah router.`,
    link: link("/settings", "Pengaturan > MikroTik (aksi jaringan)"),
  });
  const iso = f.isolation;
  const okNewer = isAfterOrEqual(iso.lastOkAt, iso.lastFailedAt);
  const profileLabel = filled(iso.isolateProfile) ? iso.isolateProfile : "(kosong)";
  const lastTry = latest(iso.lastFailedAt, iso.lastDryRunAt);
  let isoStatus: ReadinessStatus;
  let isoDetail: string;
  if (iso.lastOkAt && okNewer) {
    isoStatus = "ok";
    isoDetail = `Profil "${profileLabel}": isolir/buka isolir terakhir berhasil dan terbaca ulang dari router.`;
  } else if (iso.lastFailedAt) {
    isoStatus = "warning";
    isoDetail = `Profil "${profileLabel}": percobaan terakhir GAGAL. Periksa riwayat isolir pelanggan percobaan.`;
  } else if (iso.lastDryRunAt) {
    isoStatus = "warning";
    isoDetail = `Profil "${profileLabel}": baru diuji dry-run; belum ada hasil baca-ulang dari router sungguhan.`;
  } else {
    isoStatus = "pending";
    isoDetail = `Profil "${profileLabel}": belum pernah diuji. Uji dengan satu pelanggan percobaan.`;
  }
  out.push({
    key: "isolate_profile",
    group: "jaringan",
    label: "Profil isolir terverifikasi di router",
    status: isoStatus,
    detail: isoDetail,
    at: iso.lastOkAt && okNewer ? iso.lastOkAt : lastTry,
    link: link("/network/reconciliation", "Rekonsiliasi MikroTik"),
  });
  out.push({
    key: "isolation_mode",
    group: "jaringan",
    label: "Mode isolir",
    status: "ok",
    detail:
      iso.mode === "manual"
        ? "Manual (keputusan pemilik): isolir lewat tombol di profil pelanggan atau halaman Penagihan."
        : "Otomatis: job harian mengisolir pelanggan yang lewat jatuh tempo. Pastikan sudah diuji.",
    link: link("/settings", "Pengaturan > Isolir"),
  });
  out.push(pppoePasswordCheck(f));
  return out;
}

/**
 * Password PPPoE bersama (keputusan #40a). Mode bersama: wajib diisi (tanpa itu layanan baru tidak bisa diaktifkan);
 * peringatan bila ada layanan aktif yang password tersimpannya berbeda (mis. password lama migrasi belum disamakan).
 */
function pppoePasswordCheck(f: GoLiveFacts): Draft {
  const p = f.pppoe;
  const base = { key: "pppoe_shared_password", group: "jaringan" as const, label: "Password PPPoE bersama", link: link("/settings", "Pengaturan > Password PPPoE") };
  if (p.mode === "unique") {
    return { ...base, status: "ok", detail: "Mode password unik per layanan (dibuat sistem): password bersama tidak dipakai.", required: false };
  }
  if (!p.hasSharedPassword) {
    return {
      ...base,
      status: "pending",
      detail: "Belum diisi. Mode password bersama aktif: tanpa password ini layanan baru tidak bisa diaktifkan/diprovisioning. Isi dengan password yang sama dengan password lama pelanggan hasil migrasi.",
    };
  }
  const notes = [
    p.mismatchCount > 0 && `${plural(p.mismatchCount, "layanan aktif")} punya password tersimpan yang berbeda dari password bersama (samakan lewat Pengaturan atau setel per layanan)`,
    p.withoutPasswordCount > 0 && `${plural(p.withoutPasswordCount, "layanan aktif")} tanpa password tersimpan di ERP`,
  ].filter(Boolean);
  return notes.length === 0
    ? { ...base, status: "ok", detail: "Password bersama sudah diisi dan sama dengan password semua layanan aktif." }
    : { ...base, status: "warning", detail: `Password bersama sudah diisi, tetapi ${notes.join("; ")}.` };
}

function oltChecks(f: GoLiveFacts): Draft[] {
  const out: Draft[] = [];
  const oltsLink = link("/topology", "Topologi FTTH");
  const withHost = f.olts.filter((o) => o.hasMgmtHost);
  out.push({
    key: "olts_registered",
    group: "olt_noc",
    label: "OLT terdaftar (alamat manajemen & akses CLI)",
    status: withHost.length === 0 ? "pending" : withHost.some((o) => !o.hasCliCredentials) ? "warning" : "ok",
    detail:
      withHost.length === 0
        ? "Belum ada OLT dengan alamat manajemen."
        : withHost.some((o) => !o.hasCliCredentials)
          ? `Username/password CLI belum diisi: ${withHost.filter((o) => !o.hasCliCredentials).map((o) => o.name).join(", ")} (dibutuhkan untuk provisioning).`
          : `${plural(withHost.length, "OLT")} terdaftar dengan akses CLI.`,
    link: oltsLink,
  });
  const noCommunity = withHost.filter((o) => !o.hasSnmpCommunity);
  const unverified = withHost.filter((o) => o.hasSnmpCommunity && !f.snmpVerifiedModels.includes(o.model));
  out.push({
    key: "olts_snmp",
    group: "olt_noc",
    label: "SNMP OLT & verifikasi OID",
    status: withHost.length === 0 ? "pending" : noCommunity.length > 0 ? "pending" : unverified.length > 0 ? "warning" : "ok",
    detail:
      withHost.length === 0
        ? "Menunggu OLT terdaftar."
        : noCommunity.length > 0
          ? `SNMP community belum diisi: ${noCommunity.map((o) => o.name).join(", ")}.`
          : unverified.length > 0
            ? `Profil SNMP model ${[...new Set(unverified.map((o) => o.model))].join(", ")} belum ditandai verified oleh NOC (docs/noc-verifikasi-snmp.md; ditandai lewat PUT /api/settings/noc_snmp_profile). Poller jangan diaktifkan dulu.`
            : "Community terisi dan profil SNMP sudah diverifikasi NOC.",
    link: link("/topology", "Topologi FTTH (SNMP community OLT)"),
  });
  const liveOlts = withHost.filter((o) => o.liveMode);
  out.push({
    key: "olts_live",
    group: "olt_noc",
    label: "Mode live OLT",
    status: liveOlts.length === 0 ? "pending" : f.zte.dryRun ? "warning" : "ok",
    detail:
      liveOlts.length === 0
        ? "Belum ada OLT yang diizinkan live (aman: provisioning masih dry-run). Dinyalakan owner per OLT dengan satu ONU percobaan."
        : f.zte.dryRun
          ? `${plural(liveOlts.length, "OLT")} diizinkan live, tetapi saklar global dry-run ZTE masih menyala.`
          : `${plural(liveOlts.length, "OLT")} live dan dry-run global mati: provisioning benar-benar menulis ke OLT.`,
    link: link("/noc/provisioning", "Provisioning ONU"),
  });
  const verifiedAll = withHost.length > 0 && unverified.length === 0 && noCommunity.length === 0;
  out.push({
    key: "noc_poller",
    group: "olt_noc",
    label: "Poller NOC",
    status: f.noc.enabled ? (verifiedAll ? "ok" : "warning") : "pending",
    detail: f.noc.enabled
      ? verifiedAll
        ? "Aktif dan profil SNMP sudah diverifikasi."
        : "Aktif padahal profil SNMP belum terverifikasi: grafik redaman/status bisa salah."
      : "Nonaktif (bawaan). Aktifkan setelah OID SNMP diverifikasi NOC.",
    link: link("/settings", "Pengaturan > Poller NOC"),
    required: false,
  });
  out.push({
    key: "noc_group",
    group: "olt_noc",
    label: "Chat ID grup WhatsApp NOC",
    status: f.nocGroupChatId ? "ok" : "pending",
    detail: f.nocGroupChatId ? "Terisi (tujuan pesan ALARM_NOC)." : "Belum diisi atau grup nonaktif; alarm NOC tidak punya tujuan notifikasi.",
    link: link("/settings", "Pengaturan > Grup WhatsApp NOC"),
  });
  out.push({
    key: "technician_group",
    group: "olt_noc",
    label: "Chat ID grup WhatsApp teknisi",
    status: f.technicianGroupChatId ? "ok" : "warning",
    detail: f.technicianGroupChatId ? "Terisi (tujuan dispatch work order)." : "Belum diisi atau grup nonaktif; dispatch WO ke grup teknisi harus dikirim manual.",
    link: link("/settings", "Pengaturan > Grup WhatsApp teknisi"),
    required: false,
  });
  return out;
}

function whatsappChecks(f: GoLiveFacts): Draft[] {
  const wa = f.whatsapp;
  const out: Draft[] = [];
  out.push({
    key: "waha_configured",
    group: "whatsapp",
    label: "WAHA & webhook terkonfigurasi",
    status: wa.wahaConfigured && wa.webhookConfigured ? "ok" : wa.wahaConfigured ? "warning" : "pending",
    detail: !wa.wahaConfigured
      ? "WAHA belum dikonfigurasi di server (WAHA_API_KEY / alamat). Pesan tetap bisa dikirim manual lewat wa.me."
      : wa.webhookConfigured
        ? "Alamat & kunci API WAHA terisi, kunci webhook terisi."
        : "Kunci webhook WAHA (WAHA_WEBHOOK_HMAC_KEY) belum diisi: status terkirim/dibaca dan pesan masuk ditolak.",
    link: link("/messages", "Pesan WhatsApp"),
    required: false,
  });
  out.push({
    key: "waha_session",
    group: "whatsapp",
    label: "Sesi WAHA pernah mengirim pesan",
    status: wa.lastWahaSentAt ? "ok" : "warning",
    detail: wa.lastWahaSentAt
      ? "Ada pesan yang terkirim lewat WAHA (sesi pernah tersambung). Status sesi saat ini: lihat halaman Pesan WhatsApp."
      : "Belum ada pesan terkirim lewat WAHA. Pindai QR dan kirim satu pesan percobaan ke nomor sendiri; status sesi terkini ada di halaman Pesan WhatsApp.",
    at: wa.lastWahaSentAt,
    link: link("/messages", "Pesan WhatsApp"),
    required: false,
  });
  out.push({
    key: "whatsapp_mode",
    group: "whatsapp",
    label: "Mode kirim WhatsApp",
    status: wa.autoEnabled && !(wa.wahaConfigured && wa.webhookConfigured) ? "warning" : "ok",
    detail: wa.autoEnabled
      ? wa.wahaConfigured && wa.webhookConfigured
        ? "Kirim otomatis menyala (batas harian & jeda acak berlaku)."
        : "Kirim otomatis menyala tetapi WAHA/webhook belum lengkap: pesan akan tertahan atau gagal."
      : "Manual (keputusan pemilik): pesan menunggu di antrean untuk dikirim lewat wa.me/salin.",
    link: link("/settings", "Pengaturan > WhatsApp (WAHA)"),
  });
  return out;
}

function jobDraft(key: string, label: string, job: JobFact, hint: string, to: string): Draft {
  const base = { key, group: "server" as const, label, at: job.lastSuccessAt, link: link(to, "Status Server") };
  if (!job.available) return { ...base, status: "pending", detail: `Belum ada data dari server. ${hint}` };
  if (job.state === "failed") return { ...base, status: "warning", detail: "Percobaan terakhir GAGAL; lihat Status Server untuk pesan kesalahannya." };
  if (job.warning === "stuck") return { ...base, status: "warning", detail: "Berjalan terlalu lama (macet)." };
  if (job.warning === "overdue") return { ...base, status: "warning", detail: `Terlambat: belum ada yang berhasil dalam waktu wajar. ${hint}` };
  if (!job.lastSuccessAt) return { ...base, status: "warning", detail: "Belum pernah berhasil." };
  return { ...base, status: "ok", detail: "Berhasil sesuai jadwal." };
}

function serverChecks(f: GoLiveFacts): Draft[] {
  const out: Draft[] = [];
  out.push(
    jobDraft("backup", "Backup malam ke NAS", f.host.backup, "Periksa timer backup dan koneksi NAS (docs/deploy.md).", "/system"),
    jobDraft("restore_test", "Uji restore backup", f.host.restoreTest, "Jalankan uji restore (infra/backup/restore-test.sh).", "/system"),
  );
  const m = f.migrations;
  out.push({
    key: "migrations",
    group: "server",
    label: "Migrasi database",
    status: m.pending === null ? "warning" : m.pending === 0 ? "ok" : "pending",
    detail:
      m.pending === null
        ? `${plural(m.applied, "migrasi")} terpasang; daftar migrasi aplikasi tidak terbaca sehingga tidak bisa dibandingkan.`
        : m.pending === 0
          ? `Semua ${m.applied} migrasi sudah diterapkan.`
          : `${plural(m.pending, "migrasi")} belum diterapkan. Jalankan migrasi sebelum memakai aplikasi (docs/deploy.md).`,
    link: link("/system", "Status Server"),
  });
  const e = f.environment;
  out.push({
    key: "env_mode",
    group: "server",
    label: "Mode produksi",
    status: e.nodeEnv === "production" ? "ok" : "warning",
    detail: e.nodeEnv === "production" ? "NODE_ENV=production." : `NODE_ENV=${e.nodeEnv}: ini bukan server produksi (cookie aman, pembatasan, dan simulator gateway berbeda).`,
    link: link("/system", "Status Server"),
  });
  out.push({
    key: "env_proxy",
    group: "server",
    label: "Proxy tepercaya (NPM) & IP klien",
    status: e.trustedProxiesSet ? "ok" : e.nodeEnv === "production" ? "pending" : "warning",
    detail: e.trustedProxiesSet
      ? "API_TRUSTED_PROXIES terisi: IP klien asli dibaca dari header proxy tepercaya."
      : "API_TRUSTED_PROXIES kosong: di belakang NPM semua klien tampak berasal dari satu IP (audit log dan pembatas laju keliru; portal menolak permintaan tanpa IP).",
    link: link("/system", "Status Server"),
  });
  out.push({
    key: "env_https",
    group: "server",
    label: "Alamat publik memakai HTTPS",
    status: e.authUrlHttps && e.webOriginsHttps ? "ok" : e.nodeEnv === "production" ? "pending" : "warning",
    detail:
      e.authUrlHttps && e.webOriginsHttps
        ? "BETTER_AUTH_URL dan WEB_ORIGIN memakai https."
        : "BETTER_AUTH_URL atau WEB_ORIGIN belum https: cookie sesi ber-atribut Secure tidak akan tersimpan di browser.",
    link: link("/system", "Status Server"),
  });
  out.push({
    key: "env_host_dirs",
    group: "server",
    label: "Folder status & persetujuan reboot dari host",
    status: e.hostStatusDirSet && e.hostApprovalDirSet ? "ok" : e.hostStatusDirSet ? "warning" : "pending",
    detail:
      e.hostStatusDirSet && e.hostApprovalDirSet
        ? "HOST_STATUS_DIR dan HOST_APPROVAL_DIR terisi."
        : e.hostStatusDirSet
          ? "HOST_APPROVAL_DIR kosong: NOC tidak bisa menyetujui reboot dari aplikasi."
          : "HOST_STATUS_DIR kosong: status backup dan reboot tidak bisa dibaca aplikasi.",
    link: link("/system", "Status Server"),
  });
  out.push({
    key: "env_isolir_nets",
    group: "server",
    label: "Rentang PPPoE untuk halaman isolir",
    status: e.isolirNetsSet ? "ok" : "warning",
    detail: e.isolirNetsSet
      ? "PUBLIC_ISOLIR_TRUSTED_NETS terisi: pelanggan isolir dikenali dari IP sesinya."
      : "Kosong: halaman isolir selalu menampilkan data generik (aman, tetapi pelanggan harus mencari sendiri ID-nya).",
    link: link("/system", "Status Server"),
    required: false,
  });
  return out;
}

function staffChecks(f: GoLiveFacts): Draft[] {
  return READINESS_ROLES.map((role): Draft => {
    const s = f.staff[role];
    const required = REQUIRED_ROLES.includes(role);
    const label = READINESS_ROLE_LABELS[role];
    let status: ReadinessStatus;
    let detail: string;
    if (s.withLogin > 0) {
      status = "ok";
      detail = `${plural(s.withLogin, "akun login aktif")}${s.total > s.withLogin ? ` (${s.total - s.withLogin} pegawai lain belum punya akun login)` : ""}.`;
    } else if (s.total > 0) {
      status = required ? "pending" : "warning";
      detail = `${plural(s.total, "pegawai aktif")} tetapi belum ada yang punya akun login.`;
    } else {
      status = required ? "pending" : "warning";
      detail = "Belum ada pegawai aktif dengan peran ini.";
    }
    return { key: `role_${role}`, group: "akses", label: `Akun ${label}`, status, detail, link: link("/staff", "Pegawai & Akses"), required };
  });
}

function importChecks(f: GoLiveFacts): Draft[] {
  return READINESS_IMPORTS.map((name): Draft => {
    const n = f.imports[name];
    const required = READINESS_REQUIRED_IMPORTS.includes(name);
    return {
      key: `import_${name}`,
      group: "migrasi",
      label: READINESS_IMPORT_LABELS[name],
      status: n > 0 ? "ok" : required ? "pending" : "warning",
      detail:
        n > 0
          ? `Sudah diterapkan (${n} catatan migrasi di audit log).`
          : required
            ? `Belum diterapkan. Jalankan "migrate:sheets ${name}" (dry-run dulu) sesuai docs/cutover.md, atau pakai menu Impor Data (minta owner atau super admin).`
            : `Belum diterapkan (boleh kosong bila spreadsheet tidak memuat barisnya). Perintah: "migrate:sheets ${name}", atau menu Impor Data (minta owner atau super admin).`,
      link: null,
      required,
    };
  });
}

function optionalChecks(f: GoLiveFacts): Draft[] {
  const o = f.optional;
  const out: Draft[] = [];
  const pg = o.paymentGateway;
  out.push({
    key: "opt_payment_gateway",
    group: "opsional",
    label: "Pembayaran online (QRIS / VA)",
    status: pg.provider === "none" ? "pending" : pg.environment === "production" ? "ok" : "warning",
    detail:
      pg.provider === "none"
        ? "Nonaktif. Pelanggan membayar lewat kasir/transfer."
        : pg.environment === "production"
          ? `Aktif (${pg.provider}, production).`
          : `Aktif di sandbox (${pg.provider}); belum menerima uang sungguhan.`,
    link: link("/finance", "Keuangan > Pembayaran Online"),
    optional: true,
  });
  out.push({
    key: "opt_portal",
    group: "opsional",
    label: "Portal pelanggan",
    status: o.portal.enabled ? "ok" : "pending",
    detail: o.portal.enabled ? "Aktif (/portal)." : "Nonaktif (bawaan); /portal menjawab 404.",
    link: link("/settings", "Pengaturan > Portal pelanggan"),
    optional: true,
  });
  out.push({
    key: "opt_genieacs",
    group: "opsional",
    label: "GenieACS (TR-069)",
    status: o.genieacs.enabled ? (o.genieacs.liveWrites ? "ok" : "warning") : "pending",
    detail: o.genieacs.enabled
      ? o.genieacs.liveWrites
        ? "Aktif dengan tulis ke ONT (live)."
        : "Aktif, hanya-baca (tulis ke ONT masih dry-run)."
      : "Nonaktif (bawaan).",
    link: link("/noc/acs", "Perangkat ACS"),
    optional: true,
  });
  out.push({
    key: "opt_hotspot",
    group: "opsional",
    label: "Voucher hotspot",
    status: o.hotspot.profiles > 0 && o.hotspot.routerConfigured ? "ok" : o.hotspot.profiles > 0 || o.hotspot.routerConfigured ? "warning" : "pending",
    detail:
      o.hotspot.profiles > 0 && o.hotspot.routerConfigured
        ? `${plural(o.hotspot.profiles, "profil hotspot")} dan router bawaan terisi.`
        : o.hotspot.profiles > 0 || o.hotspot.routerConfigured
          ? "Setengah terisi: butuh profil hotspot dan router bawaan."
          : "Belum dipakai (tidak ada profil hotspot).",
    link: link("/voucher-hotspot", "Voucher Hotspot"),
    optional: true,
  });
  out.push({
    key: "opt_inbox_auto",
    group: "opsional",
    label: "Balasan otomatis Inbox WhatsApp",
    status: o.inbox.autoReply ? (f.whatsapp.wahaConfigured && f.whatsapp.webhookConfigured ? "ok" : "warning") : "pending",
    detail: o.inbox.autoReply
      ? f.whatsapp.wahaConfigured && f.whatsapp.webhookConfigured
        ? "Aktif."
        : "Aktif tetapi WAHA/webhook belum lengkap."
      : "Nonaktif (bawaan); semua pesan masuk dibalas manual.",
    link: link("/inbox", "Inbox WhatsApp"),
    optional: true,
  });
  return out;
}

/** Evaluasi seluruh pemeriksaan kesiapan go-live dari fakta konfigurasi. */
export function evaluateGoLive(facts: GoLiveFacts): GoLiveReport {
  const checks = [
    ...companyChecks(facts),
    ...networkChecks(facts),
    ...oltChecks(facts),
    ...whatsappChecks(facts),
    ...serverChecks(facts),
    ...staffChecks(facts),
    ...importChecks(facts),
    ...optionalChecks(facts),
  ].map(finish);
  const required = checks.filter((c) => c.required);
  const count = (s: ReadinessStatus) => required.filter((c) => c.status === s).length;
  const pending = count("pending");
  return {
    checks,
    summary: { required: required.length, ok: count("ok"), warning: count("warning"), pending, blockers: pending, ready: pending === 0 },
  };
}

/** Kelompokkan pemeriksaan sesuai urutan READINESS_GROUPS (kelompok kosong dilewati). */
export function groupChecks(checks: readonly ReadinessCheck[]): { group: ReadinessGroup; label: string; checks: ReadinessCheck[] }[] {
  return READINESS_GROUPS.map((group) => ({ group, label: READINESS_GROUP_LABELS[group], checks: checks.filter((c) => c.group === group) })).filter(
    (g) => g.checks.length > 0,
  );
}
