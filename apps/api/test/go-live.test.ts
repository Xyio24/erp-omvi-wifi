/**
 * Kesiapan go-live (GET /api/go-live): RBAC, bentuk laporan, pembacaan fakta dari database, pengaturan,
 * berkas status host dan environment. Hanya-baca: tidak ada koneksi ke router/OLT/WAHA (alamat uji
 * 192.0.2.x tidak terjangkau; bila API mencoba terhubung, tes ini akan menggantung dan gagal).
 * Data fiktif: email *@test.local, IP 192.0.2.x.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, inArray } from "@omvi/db";
import { auditLogs, cashAccounts, isolationEvents, networkDevices, olts, settings, waTargets, customers, packages, subscriptions } from "@omvi/db/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { app } from "../src/app";
import { db, pool } from "../src/db";
import { env } from "../src/env";
import { createSecretBox } from "../src/lib/secrets";
import { loginAs, type Client } from "./auth-helpers";

const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();
const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

const ROUTER_PASSWORD = "rahasia-router-golive";
const OLT_COMMUNITY = "komunitas-olt-golive";
const OLT_CLI_PASSWORD = "sandi-cli-golive";

let owner: Client, superAdmin: Client, admin: Client, kasir: Client, noc: Client, teknisi: Client, sales: Client;
const routerIds: string[] = [];
const oltIds: string[] = [];
const auditActions: string[] = [];
const createdSettings = new Map<string, unknown>();
const responses: string[] = [];

const statusDir = env.HOST_STATUS_DIR!;

async function report(client: Client = admin) {
  const res = await client("/api/go-live");
  const text = await res.text();
  responses.push(text);
  expect(res.status, text).toBe(200);
  return JSON.parse(text) as { checks: { key: string; status: string; detail: string; required: boolean; optional: boolean; at: string | null; link: { to: string } | null }[]; summary: any; checkedAt: string };
}
const find = (r: Awaited<ReturnType<typeof report>>, key: string) => {
  const c = r.checks.find((x) => x.key === key);
  if (!c) throw new Error(`pemeriksaan ${key} tidak ada`);
  return c;
};

async function setSetting(key: string, value: unknown) {
  if (!createdSettings.has(key)) {
    const [before] = await db.select().from(settings).where(eq(settings.key, key));
    createdSettings.set(key, before?.value);
  }
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
}

beforeAll(async () => {
  [owner, superAdmin, admin, kasir, noc, teknisi, sales] = await Promise.all([
    loginAs("owner-golive@test.local", ["owner"]),
    loginAs("superadmin-golive@test.local", ["super_admin"]),
    loginAs("admin-golive@test.local", ["admin"]),
    loginAs("kasir-golive@test.local", ["kasir"]),
    loginAs("noc-golive@test.local", ["noc"]),
    loginAs("teknisi-golive@test.local", ["teknisi"]),
    loginAs("sales-golive@test.local", ["sales"]),
  ]);
  mkdirSync(statusDir, { recursive: true });
});

afterAll(async () => {
  if (routerIds.length) await db.delete(networkDevices).where(inArray(networkDevices.id, routerIds));
  if (oltIds.length) await db.delete(olts).where(inArray(olts.id, oltIds));
  if (auditActions.length) await db.delete(auditLogs).where(and(eq(auditLogs.actorLabel, "migrasi-spreadsheet"), eq(auditLogs.entityType, "uji-golive")));
  for (const [key, value] of createdSettings) {
    if (value === undefined) await db.delete(settings).where(eq(settings.key, key));
    else await db.update(settings).set({ value }).where(eq(settings.key, key));
  }
  await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "noc_group"));
  rmSync(join(statusDir, "backup-status.json"), { force: true });
  rmSync(join(statusDir, "restore-test-status.json"), { force: true });
  // Rahasia tidak boleh bocor di respons mana pun
  for (const r of responses) {
    expect(r).not.toContain(ROUTER_PASSWORD);
    expect(r).not.toContain(OLT_COMMUNITY);
    expect(r).not.toContain(OLT_CLI_PASSWORD);
    expect(r).not.toContain("Enc");
  }
  await pool.end();
});

describe("GET /api/go-live: akses", () => {
  it("wajib login", async () => {
    expect((await app.request("/api/go-live")).status).toBe(401);
  });

  it("owner, super admin, dan admin boleh; kasir, NOC, teknisi, sales ditolak", async () => {
    for (const [name, client] of Object.entries({ owner, superAdmin, admin })) {
      expect((await client("/api/go-live")).status, name).toBe(200);
    }
    for (const [name, client] of Object.entries({ kasir, noc, teknisi, sales })) {
      expect((await client("/api/go-live")).status, name).toBe(403);
    }
  });

  it("hanya GET: metode lain tidak tersedia (route hanya-baca)", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await admin("/api/go-live", { method, body: {} });
      expect([404, 405], method).toContain(res.status);
    }
  });
});

describe("GET /api/go-live: bentuk laporan", () => {
  it("memuat pemeriksaan semua kelompok, ringkasan konsisten, dan waktu cek", async () => {
    const r = await report();
    const groups = new Set(r.checks.map((c) => (c as any).group));
    for (const g of ["perusahaan", "jaringan", "olt_noc", "whatsapp", "server", "akses", "migrasi", "opsional"]) expect(groups.has(g), g).toBe(true);
    const required = r.checks.filter((c) => c.required);
    expect(r.summary.required).toBe(required.length);
    expect(r.summary.ok + r.summary.warning + r.summary.pending).toBe(required.length);
    expect(r.summary.ready).toBe(r.summary.pending === 0);
    expect(r.checks.filter((c) => c.optional).every((c) => !c.required)).toBe(true);
    expect(Math.abs(Date.now() - new Date(r.checkedAt).getTime())).toBeLessThan(60_000);
  });

  it("migrasi database: semua sudah diterapkan di database uji", async () => {
    const c = find(await report(), "migrations");
    expect(c.status).toBe("ok");
  });

  it("akun pegawai: peran yang dibuat tes tercermin", async () => {
    const r = await report();
    for (const role of ["owner", "super_admin", "admin", "kasir", "noc", "teknisi", "sales"]) expect(find(r, `role_${role}`).status, role).toBe("ok");
  });
});

describe("GET /api/go-live: fakta dari pengaturan", () => {
  it("data perusahaan, WhatsApp admin, dan cara pembayaran mengikuti pengaturan (tanpa membocorkan nilainya)", async () => {
    await setSetting("company", { name: "OMVI Contoh", bankInfo: "", phone: "", adminWhatsapp: "" });
    await setSetting("payment_instructions", { bankAccounts: [], ewallets: [], note: "" });
    let r = await report();
    expect(find(r, "company_data").status).toBe("pending");
    expect(find(r, "admin_whatsapp").status).toBe("pending");
    expect(find(r, "payment_instructions").status).toBe("pending");

    await setSetting("company", { name: "OMVI Contoh", bankInfo: "Bank Contoh 000-111", phone: "0812-0000-7777", adminWhatsapp: "6281200007777" });
    await setSetting("payment_instructions", { bankAccounts: [{ bank: "Bank Contoh", number: "000-111", holder: "OMVI Contoh" }], ewallets: [], note: "" });
    r = await report();
    expect(find(r, "company_data").status).toBe("ok");
    expect(find(r, "admin_whatsapp").status).toBe("ok");
    expect(find(r, "payment_instructions").status).toBe("ok");
    expect(JSON.stringify(r)).not.toContain("6281200007777");
    expect(JSON.stringify(r)).not.toContain("000-111");
  });

  it("fee 0 = peringatan tidak wajib; terisi = ok", async () => {
    await setSetting("commissions", { psbFeePerInstall: 0, aeFeePerClosing: 0, defaultCashback: 0 });
    const zero = find(await report(), "fees");
    expect(zero).toMatchObject({ status: "warning", required: false });
    await setSetting("commissions", { psbFeePerInstall: 40_000, aeFeePerClosing: 0, defaultCashback: 0 });
    expect(find(await report(), "fees").status).toBe("ok");
  });

  it("mode isolir, kill switch MikroTik/ZTE, dan mode kirim WhatsApp", async () => {
    await setSetting("isolation", { mode: "auto", isolateProfile: "ISOLIR", graceDays: 0, graceMonths: 3, runAt: "00:05" });
    expect(find(await report(), "isolation_mode").detail).toContain("Otomatis");
    await setSetting("isolation", { mode: "manual", isolateProfile: "ISOLIR", graceDays: 0, graceMonths: 3, runAt: "00:05" });
    expect(find(await report(), "isolation_mode").detail).toContain("Manual");

    await setSetting("whatsapp", { autoEnabled: true, minDelaySec: 1, maxDelaySec: 2, dailyLimit: 50 });
    expect(find(await report(), "whatsapp_mode").status).toBe("warning"); // WAHA tidak dikonfigurasi di tes
    await setSetting("whatsapp", { autoEnabled: false, minDelaySec: 1, maxDelaySec: 2, dailyLimit: 50 });
    expect(find(await report(), "whatsapp_mode").status).toBe("ok");
  });

  it("chat ID grup NOC", async () => {
    await db.update(waTargets).set({ chatId: null }).where(eq(waTargets.key, "noc_group"));
    expect(find(await report(), "noc_group").status).toBe("pending");
    await db.update(waTargets).set({ chatId: "120363000000000001@g.us" }).where(eq(waTargets.key, "noc_group"));
    expect(find(await report(), "noc_group").status).toBe("ok");
  });

  it("grup NOC yang dinonaktifkan dihitung belum siap walau chat ID-nya ada", async () => {
    await db.update(waTargets).set({ chatId: "120363000000000001@g.us", active: false }).where(eq(waTargets.key, "noc_group"));
    expect(find(await report(), "noc_group").status).toBe("pending");
    await db.update(waTargets).set({ active: true }).where(eq(waTargets.key, "noc_group"));
    expect(find(await report(), "noc_group").status).toBe("ok");
  });

  it("fitur opsional membaca pengaturan dan tidak wajib", async () => {
    await setSetting("portal", { enabled: true, otpViaWhatsapp: true, allowWifiChange: true, allowTicket: true });
    const r = await report();
    expect(find(r, "opt_portal")).toMatchObject({ status: "ok", optional: true, required: false });
    expect(find(r, "opt_payment_gateway").optional).toBe(true);
  });

  it("poller NOC dan profil SNMP terverifikasi mengikuti pengaturan noc & noc_snmp_profile", async () => {
    const [olt] = await db
      .insert(olts)
      .values({ name: "OLT-UJI-GOLIVE-1", model: "C320", mgmtHost: "192.0.2.10", snmpCommunityEnc: box.encrypt(OLT_COMMUNITY), cliUsername: "admin-uji", cliPasswordEnc: box.encrypt(OLT_CLI_PASSWORD) })
      .returning();
    oltIds.push(olt!.id);
    await setSetting("noc_snmp_profile", {});
    let r = await report();
    expect(find(r, "olts_registered").status).toBe("ok");
    expect(find(r, "olts_snmp")).toMatchObject({ status: "warning" });
    expect(find(r, "olts_snmp").detail).toContain("C320");

    await setSetting("noc_snmp_profile", { C320: { verified: true } });
    r = await report();
    expect(find(r, "olts_snmp").status).toBe("ok");
  });
});

describe("GET /api/go-live: router, OLT, isolir", () => {
  it("router: kredensial, TLS, sidik jari, dan live dibaca dari database tanpa menghubungi router", async () => {
    const [router] = await db
      .insert(networkDevices)
      .values({ name: "RB-UJI-GOLIVE-1", host: "192.0.2.1", apiTls: true, username: "erp-uji", passwordEnc: box.encrypt(ROUTER_PASSWORD), tlsFingerprint: null, liveMode: false })
      .returning();
    routerIds.push(router!.id);
    const started = Date.now();
    let r = await report();
    expect(Date.now() - started).toBeLessThan(5000); // 192.0.2.1 tidak terjangkau: tidak ada percobaan koneksi
    expect(find(r, "routers_configured").detail).not.toContain("RB-UJI-GOLIVE-1"); // kredensial lengkap
    expect(find(r, "routers_tls").detail).toContain("RB-UJI-GOLIVE-1"); // belum dipin

    await db
      .update(networkDevices)
      .set({ tlsFingerprint: "AB".repeat(32), liveMode: true })
      .where(eq(networkDevices.id, router!.id));
    r = await report();
    expect(find(r, "routers_tls").detail).not.toContain("RB-UJI-GOLIVE-1");
    expect(find(r, "routers_live").detail).toMatch(/live/);

    await db.update(networkDevices).set({ passwordEnc: null }).where(eq(networkDevices.id, router!.id));
    expect(find(await report(), "routers_configured").detail).toContain("RB-UJI-GOLIVE-1");
  });

  it("dry-run global MikroTik menahan mode live", async () => {
    await setSetting("mikrotik", { dryRun: true, defaultRouterId: null });
    expect(find(await report(), "routers_live").status).toBe("warning");
    await setSetting("mikrotik", { dryRun: false, defaultRouterId: null });
    expect(find(await report(), "routers_live").status).toBe("ok");
  });

  it("OLT live mengikuti olts.live_mode dan zte.dryRun", async () => {
    await db.update(olts).set({ liveMode: true }).where(eq(olts.id, oltIds[0]!));
    await setSetting("zte", { dryRun: true });
    expect(find(await report(), "olts_live").status).toBe("warning");
    await setSetting("zte", { dryRun: false });
    expect(find(await report(), "olts_live").status).toBe("ok");
    await setSetting("zte", { dryRun: true });
  });

  it("profil isolir: hasil terakhir dari isolation_events", async () => {
    const [pkg] = await db.insert(packages).values({ name: "Paket Uji GoLive", speedMbps: 10, price: 100_000, mikrotikProfile: "PAKET-UJI" }).returning();
    const [customer] = await db.insert(customers).values({ code: "GLV0001", name: "Pelanggan Contoh" }).returning();
    const [sub] = await db
      .insert(subscriptions)
      .values({ customerId: customer!.id, packageId: pkg!.id, status: "active", pppoeUsername: "glv-uji-1", nextDueDate: "2026-12-31", activatedAt: new Date() })
      .returning();
    try {
      await db.delete(isolationEvents).where(eq(isolationEvents.subscriptionId, sub!.id));
      expect(find(await report(), "isolate_profile").status).not.toBe("ok");

      await db.insert(isolationEvents).values({ subscriptionId: sub!.id, action: "isolate", reason: "manual", result: "dry_run", executedAt: new Date("2026-12-10T03:00:00Z") });
      const dry = find(await report(), "isolate_profile");
      expect(dry.status).toBe("warning");
      expect(dry.detail).toContain("dry-run");

      await db.insert(isolationEvents).values({ subscriptionId: sub!.id, action: "isolate", reason: "manual", result: "ok", executedAt: new Date("2026-12-11T03:00:00Z") });
      const ok = find(await report(), "isolate_profile");
      expect(ok.status).toBe("ok");
      expect(ok.at).toBe("2026-12-11T03:00:00.000Z");

      await db.insert(isolationEvents).values({ subscriptionId: sub!.id, action: "restore", reason: "payment", result: "failed", executedAt: new Date("2026-12-12T03:00:00Z") });
      const failed = find(await report(), "isolate_profile");
      expect(failed.status).toBe("warning");
      expect(failed.detail).toContain("GAGAL");
    } finally {
      await db.delete(isolationEvents).where(eq(isolationEvents.subscriptionId, sub!.id));
      await db.delete(subscriptions).where(eq(subscriptions.id, sub!.id));
      await db.delete(customers).where(eq(customers.id, customer!.id));
      await db.delete(packages).where(eq(packages.id, pkg!.id));
    }
  });
});

describe("GET /api/go-live: paket, kas, hotspot", () => {
  it("paket aktif tanpa profil MikroTik = peringatan", async () => {
    const [pkg] = await db.insert(packages).values({ name: "Paket Tanpa Profil Uji", speedMbps: 5, price: 90_000, mikrotikProfile: " " }).returning();
    try {
      expect(find(await report(), "packages").status).toBe("warning");
      await db.update(packages).set({ active: false }).where(eq(packages.id, pkg!.id));
      expect(find(await report(), "packages").detail).not.toContain("belum punya nama profil");
    } finally {
      await db.delete(packages).where(eq(packages.id, pkg!.id));
    }
  });

  it("akun kas aktif", async () => {
    const [acc] = await db.insert(cashAccounts).values({ name: "Kas Uji GoLive", type: "cash" }).returning();
    try {
      expect(find(await report(), "cash_accounts").status).toBe("ok");
    } finally {
      await db.delete(cashAccounts).where(eq(cashAccounts.id, acc!.id));
    }
  });
});

describe("GET /api/go-live: migrasi spreadsheet", () => {
  const importCount = (r: Awaited<ReturnType<typeof report>>, key: string) => Number(/\((\d+) catatan/.exec(find(r, key).detail)?.[1] ?? 0);

  it("impor dikenali dari catatan audit skrip migrasi (pelaku lain tidak dihitung)", async () => {
    const before = importCount(await report(), "import_payments");
    await db.insert(auditLogs).values([
      { actorLabel: "migrasi-spreadsheet", action: "payment.create", entityType: "uji-golive", entityId: "x1", after: {} },
      { actorLabel: "migrasi-spreadsheet", action: "payment.update", entityType: "uji-golive", entityId: "x2", after: {} },
      { actorLabel: "bukan-migrasi", action: "payment.create", entityType: "uji-golive", entityId: "x3", after: {} },
    ]);
    auditActions.push("payment.create");
    try {
      const r = await report();
      expect(find(r, "import_payments").status).toBe("ok");
      expect(importCount(r, "import_payments")).toBe(before + 2);
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.entityType, "uji-golive"));
    }
  });

  it("impor yang sudah diterapkan memenuhi syarat wajib; lead dan WO terbuka tidak wajib", async () => {
    const r = await report();
    expect(find(r, "import_topology").required).toBe(true);
    expect(find(r, "import_leads").required).toBe(false);
    expect(find(r, "import_work-orders").required).toBe(false);
  });
});

describe("GET /api/go-live: host dan environment", () => {
  it("backup: berkas status host dibaca; tanpa berkas = belum", async () => {
    rmSync(join(statusDir, "backup-status.json"), { force: true });
    expect(find(await report(), "backup").status).toBe("pending");
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    writeFileSync(
      join(statusDir, "backup-status.json"),
      JSON.stringify({ v: 1, updated_at: ago(60_000), state: "ok", started_at: ago(3_600_000), finished_at: ago(3_500_000), last_success_at: ago(3_500_000), snapshot_id: "ab12cd34" }),
    );
    const ok = find(await report(), "backup");
    expect(ok.status).toBe("ok");
    expect(ok.at).not.toBeNull();
    writeFileSync(join(statusDir, "backup-status.json"), JSON.stringify({ v: 1, updated_at: ago(60_000), state: "failed", started_at: ago(3_600_000), last_success_at: ago(100 * 3_600_000), error: "NAS tidak terpasang" }));
    expect(find(await report(), "backup").status).toBe("warning");
  });

  it("environment sesuai proses uji (bukan produksi, proxy loopback dipercaya)", async () => {
    const r = await report();
    expect(find(r, "env_mode").status).toBe("warning"); // NODE_ENV=test
    expect(find(r, "env_proxy").status).toBe("ok");
    expect(find(r, "env_host_dirs").status).toBe("ok");
    expect(find(r, "env_isolir_nets").status).toBe("ok");
  });

  it("semua pemeriksaan non-migrasi punya tautan ke halaman web", async () => {
    const r = await report();
    for (const c of r.checks.filter((x) => !x.key.startsWith("import_") && x.key !== "packages")) {
      expect(c.link?.to.startsWith("/"), c.key).toBe(true);
    }
  });
});
