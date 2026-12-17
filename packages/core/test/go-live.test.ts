import { describe, expect, it } from "vitest";
import {
  READINESS_GROUPS,
  READINESS_IMPORTS,
  READINESS_ROLES,
  countImports,
  evaluateGoLive,
  groupChecks,
  type GoLiveFacts,
  type JobFact,
  type ReadinessCheck,
} from "../src";

const GOOD_JOB: JobFact = { available: true, state: "ok", lastSuccessAt: "2026-12-14T20:00:00.000Z", warning: null };

/** Fakta lengkap & sehat (semua fiktif); tiap tes mengubah satu bagian saja. */
function readyFacts(): GoLiveFacts {
  return {
    company: { name: "OMVI Contoh", phone: "0812-0000-0001", adminWhatsapp: "62812000000001", bankInfo: "Bank Contoh 000-000" },
    paymentInstructions: { bankAccounts: 1, ewallets: 1 },
    commissions: { psbFeePerInstall: 50_000, aeFeePerClosing: 20_000, defaultCashback: 0 },
    activeCashAccounts: 2,
    packages: { active: 3, withoutProfile: 0 },
    isolation: { mode: "manual", isolateProfile: "ISOLIR", lastOkAt: "2026-12-14T03:00:00.000Z", lastFailedAt: null, lastDryRunAt: null },
    mikrotik: { dryRun: false },
    pppoe: { mode: "shared", hasSharedPassword: true, mismatchCount: 0, withoutPasswordCount: 0 },
    routers: [{ name: "RB-CONTOH", role: "pppoe_server", active: true, apiTls: true, hasUsername: true, hasPassword: true, tlsPinned: true, liveMode: true }],
    zte: { dryRun: false },
    olts: [{ name: "OLT-CONTOH", model: "C320", hasMgmtHost: true, hasSnmpCommunity: true, hasCliCredentials: true, liveMode: true }],
    snmpVerifiedModels: ["C320"],
    noc: { enabled: true },
    nocGroupChatId: true,
    technicianGroupChatId: true,
    whatsapp: { wahaConfigured: true, webhookConfigured: true, autoEnabled: false, lastWahaSentAt: "2026-12-14T02:00:00.000Z" },
    host: { statusDirConfigured: true, backup: GOOD_JOB, restoreTest: GOOD_JOB },
    migrations: { expected: 24, applied: 24, pending: 0 },
    staff: Object.fromEntries(READINESS_ROLES.map((r) => [r, { total: 1, withLogin: 1 }])) as GoLiveFacts["staff"],
    imports: Object.fromEntries(READINESS_IMPORTS.map((i) => [i, 10])) as GoLiveFacts["imports"],
    optional: {
      paymentGateway: { provider: "none", environment: "sandbox" },
      portal: { enabled: false },
      genieacs: { enabled: false, liveWrites: false },
      hotspot: { routerConfigured: false, profiles: 0 },
      inbox: { autoReply: false },
    },
    environment: {
      nodeEnv: "production",
      trustedProxiesSet: true,
      authUrlHttps: true,
      webOriginsHttps: true,
      hostStatusDirSet: true,
      hostApprovalDirSet: true,
      isolirNetsSet: true,
    },
  };
}

function check(facts: GoLiveFacts, key: string): ReadinessCheck {
  const c = evaluateGoLive(facts).checks.find((x) => x.key === key);
  if (!c) throw new Error(`pemeriksaan ${key} tidak ada`);
  return c;
}

describe("evaluateGoLive: konfigurasi lengkap", () => {
  it("semua pemeriksaan wajib siap dan tidak ada yang memblokir", () => {
    const report = evaluateGoLive(readyFacts());
    const notOk = report.checks.filter((c) => c.required && c.status !== "ok").map((c) => `${c.key}:${c.status}`);
    expect(notOk).toEqual([]);
    expect(report.summary.ready).toBe(true);
    expect(report.summary.blockers).toBe(0);
    expect(report.summary.ok).toBe(report.summary.required);
  });

  it("kunci pemeriksaan unik, tiap kelompok terpakai, dan fitur opsional tidak wajib", () => {
    const { checks } = evaluateGoLive(readyFacts());
    expect(new Set(checks.map((c) => c.key)).size).toBe(checks.length);
    for (const g of READINESS_GROUPS) expect(checks.some((c) => c.group === g)).toBe(true);
    const optional = checks.filter((c) => c.group === "opsional");
    expect(optional).toHaveLength(5);
    expect(optional.every((c) => c.optional && !c.required)).toBe(true);
    expect(checks.filter((c) => c.group !== "opsional").every((c) => !c.optional)).toBe(true);
  });

  it("pemeriksaan yang bisa diperbaiki di aplikasi punya tautan ke halaman yang ada", () => {
    const { checks } = evaluateGoLive(readyFacts());
    for (const c of checks.filter((x) => x.group !== "migrasi" && x.key !== "packages")) {
      expect(c.link, c.key).not.toBeNull();
      expect(c.link!.to.startsWith("/"), c.key).toBe(true);
    }
  });

  it("paket tanpa halaman web: tidak ada tautan, petunjuk memakai API", () => {
    const c = check(readyFacts(), "packages");
    expect(c.link).toBeNull();
    const f = readyFacts();
    f.packages = { active: 2, withoutProfile: 1 };
    expect(check(f, "packages").detail).toContain("/api/packages");
  });

  it("kelompok diurutkan sesuai READINESS_GROUPS", () => {
    const grouped = groupChecks(evaluateGoLive(readyFacts()).checks);
    expect(grouped.map((g) => g.group)).toEqual([...READINESS_GROUPS]);
    expect(grouped.every((g) => g.label.length > 0 && g.checks.length > 0)).toBe(true);
  });
});

describe("evaluateGoLive: keadaan baru (belum disiapkan)", () => {
  it("dasar baru: banyak yang belum, tidak siap go-live", () => {
    const f = readyFacts();
    f.company = { name: "OMVI NET", phone: "", adminWhatsapp: "", bankInfo: "" };
    f.paymentInstructions = { bankAccounts: 0, ewallets: 0 };
    f.commissions = { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 };
    f.routers = [];
    f.olts = [];
    f.mikrotik.dryRun = true;
    f.zte.dryRun = true;
    f.isolation.lastOkAt = null;
    f.imports = Object.fromEntries(READINESS_IMPORTS.map((i) => [i, 0])) as GoLiveFacts["imports"];
    const report = evaluateGoLive(f);
    expect(report.summary.ready).toBe(false);
    expect(report.summary.blockers).toBeGreaterThan(8);
    expect(check(f, "admin_whatsapp").status).toBe("pending");
    expect(check(f, "fees").status).toBe("warning");
    expect(check(f, "fees").required).toBe(false);
    expect(check(f, "routers_configured").status).toBe("pending");
    expect(check(f, "isolate_profile").status).toBe("pending");
  });
});

describe("pemeriksaan data perusahaan", () => {
  it("menyebut isian yang kurang", () => {
    const f = readyFacts();
    f.company.phone = "  ";
    f.company.bankInfo = "";
    const c = check(f, "company_data");
    expect(c.status).toBe("pending");
    expect(c.detail).toContain("telepon");
    expect(c.detail).toContain("info rekening");
  });

  it("paket tanpa profil MikroTik = peringatan; tanpa paket = belum", () => {
    const f = readyFacts();
    f.packages = { active: 3, withoutProfile: 1 };
    expect(check(f, "packages").status).toBe("warning");
    f.packages = { active: 0, withoutProfile: 0 };
    expect(check(f, "packages").status).toBe("pending");
  });

  it("fee 0 hanya peringatan dan tidak memblokir", () => {
    const f = readyFacts();
    f.commissions = { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 };
    expect(check(f, "fees").status).toBe("warning");
    expect(evaluateGoLive(f).summary.ready).toBe(true);
  });
});

describe("pemeriksaan router & isolir", () => {
  it("router tanpa TLS atau tanpa pin sidik jari = peringatan", () => {
    const f = readyFacts();
    f.routers[0]!.tlsPinned = false;
    expect(check(f, "routers_tls").status).toBe("warning");
    expect(check(f, "routers_tls").detail).toContain("RB-CONTOH");
    f.routers[0]!.apiTls = false;
    expect(check(f, "routers_tls").detail).toContain("Tanpa TLS");
  });

  it("kredensial API belum lengkap = peringatan", () => {
    const f = readyFacts();
    f.routers[0]!.hasPassword = false;
    expect(check(f, "routers_configured").status).toBe("warning");
  });

  it("router nonaktif atau bukan PPPoE tidak dihitung", () => {
    const f = readyFacts();
    f.routers[0]!.active = false;
    expect(check(f, "routers_configured").status).toBe("pending");
    f.routers[0]!.active = true;
    f.routers[0]!.role = "core";
    expect(check(f, "routers_configured").status).toBe("pending");
  });

  it("live: dry-run global menahan perintah walau router diizinkan live", () => {
    const f = readyFacts();
    f.mikrotik.dryRun = true;
    expect(check(f, "routers_live").status).toBe("warning");
    f.routers[0]!.liveMode = false;
    expect(check(f, "routers_live").status).toBe("pending");
    expect(check(f, "routers_live").detail).toContain("dry-run");
  });

  it("profil isolir: ok bila hasil terakhir berhasil, peringatan bila gagal lebih baru atau baru dry-run", () => {
    const f = readyFacts();
    expect(check(f, "isolate_profile").status).toBe("ok");
    expect(check(f, "isolate_profile").at).toBe("2026-12-14T03:00:00.000Z");

    f.isolation.lastFailedAt = "2026-12-14T05:00:00.000Z";
    const failed = check(f, "isolate_profile");
    expect(failed.status).toBe("warning");
    expect(failed.detail).toContain("GAGAL");

    f.isolation.lastFailedAt = "2026-12-13T05:00:00.000Z"; // lebih lama dari sukses: sukses menang
    expect(check(f, "isolate_profile").status).toBe("ok");

    f.isolation.lastOkAt = null;
    f.isolation.lastFailedAt = null;
    f.isolation.lastDryRunAt = "2026-12-12T00:00:00.000Z";
    expect(check(f, "isolate_profile").status).toBe("warning");
    expect(check(f, "isolate_profile").detail).toContain("dry-run");

    f.isolation.lastDryRunAt = null;
    expect(check(f, "isolate_profile").status).toBe("pending");
  });

  it("mode isolir manual dan otomatis sama-sama valid", () => {
    const f = readyFacts();
    expect(check(f, "isolation_mode").detail).toContain("Manual");
    f.isolation.mode = "auto";
    expect(check(f, "isolation_mode").status).toBe("ok");
    expect(check(f, "isolation_mode").detail).toContain("Otomatis");
  });
});

describe("pemeriksaan password PPPoE bersama (keputusan #40a)", () => {
  it("mode bersama: wajib diisi; belum diisi = belum siap", () => {
    const f = readyFacts();
    expect(check(f, "pppoe_shared_password").status).toBe("ok");
    expect(check(f, "pppoe_shared_password").required).toBe(true);
    f.pppoe.hasSharedPassword = false;
    const c = check(f, "pppoe_shared_password");
    expect(c.status).toBe("pending");
    expect(c.detail).toContain("Belum diisi");
    expect(evaluateGoLive(f).summary.ready).toBe(false);
  });

  it("layanan aktif dengan password berbeda atau tanpa password = peringatan berisi jumlah, bukan penghalang", () => {
    const f = readyFacts();
    f.pppoe.mismatchCount = 3;
    f.pppoe.withoutPasswordCount = 1;
    const c = check(f, "pppoe_shared_password");
    expect(c.status).toBe("warning");
    expect(c.detail).toContain("3 layanan aktif");
    expect(c.detail).toContain("1 layanan aktif");
    expect(evaluateGoLive(f).summary.ready).toBe(true);
  });

  it("mode unik: tidak wajib", () => {
    const f = readyFacts();
    f.pppoe = { mode: "unique", hasSharedPassword: false, mismatchCount: 0, withoutPasswordCount: 0 };
    const c = check(f, "pppoe_shared_password");
    expect(c.status).toBe("ok");
    expect(c.required).toBe(false);
  });
});

describe("pemeriksaan OLT & NOC", () => {
  it("profil SNMP belum verified = peringatan; community kosong = belum", () => {
    const f = readyFacts();
    f.snmpVerifiedModels = [];
    expect(check(f, "olts_snmp").status).toBe("warning");
    expect(check(f, "noc_poller").status).toBe("warning"); // aktif tanpa verifikasi
    f.olts[0]!.hasSnmpCommunity = false;
    expect(check(f, "olts_snmp").status).toBe("pending");
  });

  it("OLT tanpa CLI = peringatan; tanpa OLT = belum", () => {
    const f = readyFacts();
    f.olts[0]!.hasCliCredentials = false;
    expect(check(f, "olts_registered").status).toBe("warning");
    f.olts = [];
    expect(check(f, "olts_registered").status).toBe("pending");
    expect(check(f, "olts_snmp").status).toBe("pending");
  });

  it("live OLT: dry-run ZTE global menahan", () => {
    const f = readyFacts();
    f.zte.dryRun = true;
    expect(check(f, "olts_live").status).toBe("warning");
    f.olts[0]!.liveMode = false;
    expect(check(f, "olts_live").status).toBe("pending");
  });

  it("poller nonaktif tidak memblokir; grup NOC wajib, grup teknisi tidak", () => {
    const f = readyFacts();
    f.noc.enabled = false;
    expect(check(f, "noc_poller").status).toBe("pending");
    expect(check(f, "noc_poller").required).toBe(false);
    f.nocGroupChatId = false;
    expect(check(f, "noc_group").status).toBe("pending");
    expect(check(f, "noc_group").required).toBe(true);
    f.technicianGroupChatId = false;
    expect(check(f, "technician_group").status).toBe("warning");
    expect(check(f, "technician_group").required).toBe(false);
  });
});

describe("pemeriksaan WhatsApp", () => {
  it("mode manual dianggap siap (keputusan pemilik)", () => {
    const f = readyFacts();
    const c = check(f, "whatsapp_mode");
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("Manual");
  });

  it("kirim otomatis tanpa WAHA lengkap = peringatan", () => {
    const f = readyFacts();
    f.whatsapp.autoEnabled = true;
    f.whatsapp.webhookConfigured = false;
    expect(check(f, "whatsapp_mode").status).toBe("warning");
    expect(check(f, "waha_configured").status).toBe("warning");
    f.whatsapp.wahaConfigured = false;
    expect(check(f, "waha_configured").status).toBe("pending");
  });

  it("belum pernah mengirim lewat WAHA = peringatan, tanpa menghubungi WAHA", () => {
    const f = readyFacts();
    f.whatsapp.lastWahaSentAt = null;
    const c = check(f, "waha_session");
    expect(c.status).toBe("warning");
    expect(c.required).toBe(false);
  });
});

describe("pemeriksaan server", () => {
  it("backup: belum ada data = belum; gagal/terlambat/macet = peringatan", () => {
    const f = readyFacts();
    f.host.backup = { available: false, state: null, lastSuccessAt: null, warning: null };
    expect(check(f, "backup").status).toBe("pending");
    f.host.backup = { ...GOOD_JOB, state: "failed" };
    expect(check(f, "backup").status).toBe("warning");
    f.host.backup = { ...GOOD_JOB, warning: "overdue" };
    expect(check(f, "backup").status).toBe("warning");
    f.host.backup = { ...GOOD_JOB, state: "running", warning: "stuck" };
    expect(check(f, "backup").status).toBe("warning");
    f.host.backup = GOOD_JOB;
    expect(check(f, "backup").status).toBe("ok");
    expect(check(f, "backup").at).toBe(GOOD_JOB.lastSuccessAt);
  });

  it("migrasi tertunda = belum; daftar tak terbaca = peringatan", () => {
    const f = readyFacts();
    f.migrations = { expected: 25, applied: 24, pending: 1 };
    expect(check(f, "migrations").status).toBe("pending");
    f.migrations = { expected: null, applied: 24, pending: null };
    expect(check(f, "migrations").status).toBe("warning");
  });

  it("environment: server non-produksi hanya memberi peringatan; produksi tanpa proxy = belum", () => {
    const f = readyFacts();
    f.environment = { ...f.environment, nodeEnv: "development", trustedProxiesSet: false, authUrlHttps: false };
    expect(check(f, "env_mode").status).toBe("warning");
    expect(check(f, "env_proxy").status).toBe("warning");
    expect(check(f, "env_https").status).toBe("warning");
    f.environment.nodeEnv = "production";
    expect(check(f, "env_proxy").status).toBe("pending");
    expect(check(f, "env_https").status).toBe("pending");
  });

  it("folder host: status tanpa approval = peringatan; tanpa status = belum", () => {
    const f = readyFacts();
    f.environment.hostApprovalDirSet = false;
    expect(check(f, "env_host_dirs").status).toBe("warning");
    f.environment.hostStatusDirSet = false;
    expect(check(f, "env_host_dirs").status).toBe("pending");
  });
});

describe("pemeriksaan akun pegawai", () => {
  it("peran wajib tanpa akun login = belum; peran lain = peringatan", () => {
    const f = readyFacts();
    f.staff.kasir = { total: 2, withLogin: 0 };
    f.staff.sales = { total: 0, withLogin: 0 };
    expect(check(f, "role_kasir").status).toBe("pending");
    expect(check(f, "role_kasir").required).toBe(true);
    expect(check(f, "role_sales").status).toBe("warning");
    expect(check(f, "role_sales").required).toBe(false);
    expect(evaluateGoLive(f).summary.ready).toBe(false);
  });

  it("menyebut pegawai yang belum punya akun login", () => {
    const f = readyFacts();
    f.staff.teknisi = { total: 4, withLogin: 1 };
    const c = check(f, "role_teknisi");
    expect(c.status).toBe("ok");
    expect(c.detail).toContain("3 pegawai lain");
  });
});

describe("pemeriksaan migrasi spreadsheet", () => {
  it("impor wajib yang belum diterapkan memblokir; lead dan WO terbuka boleh kosong", () => {
    const f = readyFacts();
    f.imports.leads = 0;
    f.imports["work-orders"] = 0;
    expect(check(f, "import_leads").status).toBe("warning");
    expect(check(f, "import_work-orders").required).toBe(false);
    expect(evaluateGoLive(f).summary.ready).toBe(true);
    f.imports.payments = 0;
    const c = check(f, "import_payments");
    expect(c.status).toBe("pending");
    expect(c.detail).toContain("migrate:sheets payments");
    expect(evaluateGoLive(f).summary.ready).toBe(false);
  });
});

describe("fitur opsional", () => {
  it("nonaktif tidak pernah memblokir kesiapan", () => {
    const f = readyFacts();
    const opt = evaluateGoLive(f).checks.filter((c) => c.optional);
    expect(opt.every((c) => c.status === "pending")).toBe(true);
    expect(evaluateGoLive(f).summary.ready).toBe(true);
  });

  it("gateway sandbox = peringatan, production = ok", () => {
    const f = readyFacts();
    f.optional.paymentGateway = { provider: "midtrans", environment: "sandbox" };
    expect(check(f, "opt_payment_gateway").status).toBe("warning");
    f.optional.paymentGateway.environment = "production";
    expect(check(f, "opt_payment_gateway").status).toBe("ok");
  });

  it("hotspot setengah terisi = peringatan; GenieACS hanya-baca = peringatan", () => {
    const f = readyFacts();
    f.optional.hotspot = { routerConfigured: true, profiles: 0 };
    expect(check(f, "opt_hotspot").status).toBe("warning");
    f.optional.genieacs = { enabled: true, liveWrites: false };
    expect(check(f, "opt_genieacs").status).toBe("warning");
    f.optional.genieacs.liveWrites = true;
    expect(check(f, "opt_genieacs").status).toBe("ok");
  });

  it("balasan otomatis inbox butuh WAHA lengkap", () => {
    const f = readyFacts();
    f.optional.inbox.autoReply = true;
    expect(check(f, "opt_inbox_auto").status).toBe("ok");
    f.whatsapp.webhookConfigured = false;
    expect(check(f, "opt_inbox_auto").status).toBe("warning");
  });
});

describe("keamanan fakta", () => {
  it("detail tidak pernah memuat nilai rahasia atau nomor telepon mentah", () => {
    const f = readyFacts();
    const text = JSON.stringify(evaluateGoLive(f).checks);
    expect(text).not.toContain(f.company.adminWhatsapp);
    expect(text).not.toContain(f.company.phone);
    expect(text).not.toContain(f.company.bankInfo);
  });
});

describe("countImports", () => {
  it("memetakan aksi audit migrasi ke perintah impor", () => {
    const counts = countImports([
      { action: "area.create", n: 3 },
      { action: "rk.create", n: 6 },
      { action: "odp.update", n: 2 },
      { action: "customer.create", n: 24 },
      { action: "subscription.create", n: 24 },
      { action: "onu.create", n: 24 }, // dipakai customers dan stock: tidak dihitung ke impor mana pun
      { action: "payment.create", n: 5 },
      { action: "stock_movement.create", n: 4 },
      { action: "tidak.dikenal", n: 99 },
    ]);
    expect(counts.topology).toBe(11);
    expect(counts.customers).toBe(48);
    expect(counts.payments).toBe(5);
    expect(counts.stock).toBe(4);
    expect(counts.leads).toBe(0);
    expect(counts.cash).toBe(0);
    expect(counts["work-orders"]).toBe(0);
  });

  it("tanpa catatan: semua nol", () => {
    expect(Object.values(countImports([])).every((n) => n === 0)).toBe(true);
  });
});
