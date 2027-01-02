/**
 * Pengisi data sintetis staging QA. Dijalankan sekali setelah reset (infra/staging.sh reset): login sebagai owner
 * staging lalu membuat semuanya lewat API sungguhan, supaya aturan bisnis (kode pelanggan, port ODP, audit, aksi
 * jaringan ke router simulator) sama dengan produksi. Hanya pemetaan ONU ke PON yang ditulis langsung ke database
 * (sama seperti fixture E2E), karena di produksi itu hasil kerja teknisi di lapangan.
 *
 * SEMUA data fiktif: "Pelanggan Staging NNN", email @staging.test, nomor 0812-0000-xxxx, koordinat sekitar Monas,
 * SN ZTEG5Bxxxxxxx, area STGA..STGD. Router dan OLT menunjuk ke host "sim" (apps/staging/src/sim.ts).
 * Akun uji dan password acaknya ditulis ke STAGING_OUT_DIR/akun-staging.txt (mode 600), tidak ke log.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIKROTIK_SETTINGS, DEFAULT_NOC_SETTINGS } from "@omvi/core";
import { hashPassword } from "better-auth/crypto";
import { createDb, eq, sql } from "@omvi/db";
import { onuDevices, ontModels, subscriptions } from "@omvi/db/schema";

const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`${name} wajib diisi`);
  return v;
};

const API = env("STAGING_API_URL", "http://api:3100");
const ORIGIN = env("STAGING_WEB_ORIGIN");
const CUSTOMERS = Number(env("STAGING_CUSTOMERS", "200"));
const OUT_DIR = env("STAGING_OUT_DIR", "/out");
const SIM_DATA_DIR = env("STAGING_SIM_DATA_DIR", "/data");
const AREAS = ["STGA", "STGB", "STGC", "STGD"] as const;

const log = (msg: string) => console.log(`[seed] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const password = () => randomBytes(12).toString("base64url");

/** Tanggal WIB hari ini digeser n hari (YYYY-MM-DD). */
const isoDay = (offset = 0) => new Date(Date.now() + 7 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const near = (area: number, i: number) => ({ lat: -6.1754 + area * 0.01 + (i % 9) * 0.0004, lng: 106.8272 + area * 0.01 + Math.floor(i / 9) * 0.0004 });

class Api {
  #cookie = "";

  async login(email: string, pass: string): Promise<void> {
    const res = await fetch(`${API}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: pass }),
    });
    if (!res.ok) throw new Error(`Login ${email} gagal: HTTP ${res.status}`);
    this.#cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
  }

  async req<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await fetch(`${API}/api${path}`, {
      method: init.method ?? "GET",
      headers: { cookie: this.#cookie, origin: ORIGIN, "content-type": "application/json" },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  /** Ubah sebagian isi satu kunci pengaturan (nilai lain dipertahankan; `defaults` bila kunci belum tersimpan). */
  async patchSetting(key: string, patch: Record<string, unknown>, defaults: object = {}): Promise<void> {
    const all = await this.req<Record<string, Record<string, unknown> | undefined>>("/settings");
    await this.req(`/settings/${key}`, { method: "PUT", body: { ...defaults, ...(all[key] ?? {}), ...patch } });
  }
}

async function waitForApi(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${API}/api/health`)).ok) return;
    } catch {
      // API belum siap
    }
    await sleep(2000);
  }
  throw new Error("API staging tidak siap dalam 3 menit");
}

/**
 * Tunggu sampai hasil terakhir aksi jaringan setiap langganan "ok". Worker mencatat setiap percobaan
 * (percobaan gagal lalu diulang dengan jeda), jadi yang dihitung hanya baris terbaru per langganan.
 */
async function waitForResults(
  label: string,
  ids: string[],
  query: (ids: string[]) => Promise<{ rows: { result: string; n: number }[] }>,
): Promise<Record<string, number>> {
  let counts: Record<string, number> = {};
  for (let i = 0; i < 300; i++) {
    const r = await query(ids);
    counts = Object.fromEntries(r.rows.map((x) => [x.result, x.n]));
    if ((counts.ok ?? 0) >= ids.length) return counts;
    await sleep(2000);
  }
  throw new Error(`${label}: belum semua berhasil dalam 10 menit (hasil terakhir: ${JSON.stringify(counts)}); cek: infra/staging.sh logs worker sim`);
}

await waitForApi();
const api = new Api();
await api.login(env("STAGING_SEED_EMAIL"), env("STAGING_SEED_PASSWORD"));
const { db, pool } = createDb({ url: env("DATABASE_URL"), max: 2, applicationName: "omvi-staging-seed" });

try {
  const existing = await db.execute<{ n: number }>(sql`select count(*)::int as n from customers`);
  if ((existing.rows[0]?.n ?? 0) > 0) {
    log("database staging sudah berisi pelanggan; seed dilewati (jalankan infra/staging.sh reset untuk mengulang).");
    process.exit(0);
  }

  // --- Pengaturan dasar (fiktif) ---
  await api.req("/settings/company", {
    method: "PUT",
    body: { name: "OMVI NET Staging", bankInfo: "- BANK CONTOH: 0000 0000 0000 a/n Contoh Staging", phone: "021-0000-0000", adminWhatsapp: "0812-0000-0001" },
  });
  await api.req("/settings/payment_instructions", {
    method: "PUT",
    body: { bankAccounts: [{ bank: "Bank Contoh", number: "0000 0000 0000", holder: "Contoh Staging" }], ewallets: [], note: "" },
  });
  await api.req("/pppoe-shared/password", { method: "PUT", body: { password: `stg${randomBytes(9).toString("hex")}` } });

  // --- Akun uji per peran ---
  const accounts: { role: string; email: string; password: string }[] = [{ role: "owner", email: env("STAGING_SEED_EMAIL"), password: env("STAGING_SEED_PASSWORD") }];
  const staffDefs = [
    { key: "super_admin", name: "Super Admin Staging", roles: ["super_admin"] },
    { key: "admin", name: "Admin Staging", roles: ["admin"] },
    { key: "kasir", name: "Kasir Staging", roles: ["kasir"] },
    { key: "noc", name: "NOC Staging", roles: ["noc"] },
    { key: "teknisi1", name: "Teknisi Staging Satu", roles: ["teknisi"] },
    { key: "teknisi2", name: "Teknisi Staging Dua", roles: ["teknisi"] },
    { key: "sales", name: "Sales Staging", roles: ["sales"] },
  ];
  for (const s of staffDefs) {
    const pass = password();
    const email = `${s.key.replace("_", "-")}@staging.test`;
    await api.req("/staff", { method: "POST", body: { name: s.name, roles: s.roles, login: { email, password: pass } } });
    accounts.push({ role: s.key, email, password: pass });
  }
  log(`${accounts.length} akun uji dibuat`);

  // --- Router simulator (mode live: perintah benar-benar dikirim, tetapi hanya ke simulator) ---
  const fingerprint = readFileSync(join(SIM_DATA_DIR, "router-fingerprint.txt"), "utf8").trim();
  const router = await api.req<{ id: string }>("/network/routers", {
    method: "POST",
    body: {
      name: "Router Staging (simulator)",
      host: "sim",
      apiPort: Number(env("STAGING_SIM_ROUTER_PORT", "8729")),
      apiTls: true,
      tlsFingerprint: fingerprint,
      username: env("STAGING_SIM_ROUTER_USER", "omvi-erp"),
      password: env("STAGING_SIM_ROUTER_PASSWORD"),
      role: "pppoe_server",
      liveMode: true,
    },
  });
  await api.patchSetting("mikrotik", { dryRun: false, defaultRouterId: router.id }, DEFAULT_MIKROTIK_SETTINGS);

  // --- OLT simulator + topologi: 4 PON = 4 area, 2 RK per area, 8 ODP per RK ---
  const olt = await api.req<{ id: string }>("/topology/olts", {
    method: "POST",
    body: {
      name: "OLT Staging (simulator)",
      model: "C320",
      mgmtHost: "sim",
      snmpVersion: "2c",
      snmpCommunity: env("STAGING_SIM_SNMP_COMMUNITY"),
      cliProtocol: "telnet",
      cliPort: Number(env("STAGING_SIM_OLT_TELNET_PORT", "2323")),
      cliUsername: env("STAGING_SIM_OLT_USER", "omvi-noc"),
      cliPassword: env("STAGING_SIM_OLT_PASSWORD"),
      location: near(0, 0),
    },
  });
  await api.req(`/olt/olts/${olt.id}/live`, { method: "PUT", body: { live: true } });
  await api.patchSetting("zte", { dryRun: false });
  const pons = await api.req<{ id: string; code: string }[]>(`/topology/olts/${olt.id}/pon-ports`, { method: "POST", body: { shelf: 1, slot: 1, ports: [1, 2, 3, 4] } });

  const areaPorts: { ponId: string; ports: string[] }[] = [];
  for (const [ai, shortCode] of AREAS.entries()) {
    const area = await api.req<{ id: string }>("/topology/areas", { method: "POST", body: { name: `Zona Staging ${shortCode.slice(3)}`, shortCode, ponPortId: pons[ai]!.id } });
    for (const rkNo of [1, 2]) {
      const rk = await api.req<{ id: string }>("/topology/rks", { method: "POST", body: { areaId: area.id, rkNo, location: near(ai, rkNo), inputPowerDbm: -3.5 } });
      for (let port = 1; port <= 8; port++) {
        await api.req("/topology/odps", { method: "POST", body: { rkId: rk.id, rkPort: port, location: near(ai, rkNo * 10 + port) } });
      }
    }
    const tree = await api.req<{ rks: { ports: { odp: { ports: { id: string; portNo: number }[] } | null }[] }[] }>(`/topology/areas/${area.id}/tree`);
    const ports = tree.rks.flatMap((rk) => rk.ports.flatMap((p) => (p.odp ? [...p.odp.ports].sort((a, b) => a.portNo - b.portNo).map((x) => x.id) : [])));
    areaPorts.push({ ponId: pons[ai]!.id, ports });
  }
  log(`topologi: 1 OLT, ${pons.length} PON, ${AREAS.length} area, ${AREAS.length * 16} ODP`);

  // --- Poller NOC menyala: data ONU & traffic datang dari simulator ---
  await api.patchSetting("noc", { enabled: true }, DEFAULT_NOC_SETTINGS);

  // --- Pelanggan ---
  const pkgs = await api.req<{ id: string; name: string }[]>("/packages");
  const [model] = await db.select().from(ontModels).where(sql`${ontModels.prefix} = 'F609V3'`);
  const onuSeq = new Map<string, number>();
  const made: { subscriptionId: string; due: number }[] = [];
  for (let i = 1; i <= CUSTOMERS; i++) {
    const ai = (i - 1) % AREAS.length;
    const slot = areaPorts[ai]!;
    const odpPortId = slot.ports[Math.floor((i - 1) / AREAS.length)];
    if (!odpPortId) break;
    const r = i % 10;
    // 70% lancar, 20% lewat jatuh tempo, 10% akan diisolir
    const due = r < 7 ? 1 + (i % 25) : -(1 + (i % 10));
    const created = await api.req<{ subscription: { id: string } }>("/customers", {
      method: "POST",
      body: {
        name: `Pelanggan Staging ${String(i).padStart(3, "0")}`,
        phone: `62812000${String(10_000 + i).slice(-5)}`,
        address: `Jl. Contoh Staging No. ${i}, Jakarta Pusat`,
        location: near(ai, 100 + i),
        subscription: { packageId: pkgs[i % pkgs.length]!.id, odpPortId, status: "active", psbDate: isoDay(-90 - (i % 200)), nextDueDate: isoDay(due) },
      },
    });
    const subId = created.subscription.id;
    made.push({ subscriptionId: subId, due: r });

    // ONU terpasang di PON area ini (pekerjaan teknisi, ditulis langsung seperti fixture E2E)
    if (model) {
      const onuIndex = (onuSeq.get(slot.ponId) ?? 0) + 1;
      onuSeq.set(slot.ponId, onuIndex);
      const [onu] = await db
        .insert(onuDevices)
        .values({ assetCode: `F609V3-STG-${String(i).padStart(4, "0")}`, modelId: model.id, gponSn: `ZTEG5B${String(i).padStart(6, "0")}`, status: "installed" })
        .returning();
      await db.update(subscriptions).set({ onuDeviceId: onu!.id, ponPortId: slot.ponId, onuIndex }).where(eq(subscriptions.id, subId));
    }
    if (i % 50 === 0) log(`${i}/${CUSTOMERS} pelanggan`);
  }

  // --- Secret PPPoE dibuat ERP di router simulator lewat aksi jaringan biasa (antrean worker) ---
  const allIds = made.map((m) => m.subscriptionId);
  for (const id of allIds) {
    await api.req(`/network/subscriptions/${id}/actions`, { method: "POST", body: { action: "sync_secret" } });
  }
  const secrets = await waitForResults("sinkron secret", allIds, (ids) =>
    db.execute<{ result: string; n: number }>(sql`
      select result, count(*)::int as n from (
        select distinct on (entity_id) after->>'result' as result from audit_logs
        where action = 'network.sync_secret' and entity_id in ${ids} order by entity_id, at desc, id desc
      ) last group by 1`),
  );

  // --- Isolir lewat aksi jaringan sungguhan (profil di router simulator ikut berubah) ---
  const isoIds = made.filter((x) => x.due === 9).map((m) => m.subscriptionId);
  for (const id of isoIds) {
    await api.req(`/network/subscriptions/${id}/actions`, { method: "POST", body: { action: "isolate" } });
  }
  const isolated = await waitForResults("isolir", isoIds, (ids) =>
    db.execute<{ result: string; n: number }>(sql`
      select result, count(*)::int as n from (
        select distinct on (subscription_id) result from isolation_events
        where action = 'isolate' and subscription_id in ${ids} order by subscription_id, executed_at desc, id desc
      ) last group by 1`),
  );
  log(`${made.length} pelanggan dibuat, ${secrets.ok} secret PPPoE di router simulator, ${isolated.ok} diisolir`);

  // --- Password bersama (opsional, keputusan owner): ditulis langsung ke database staging, melewati kebijakan password ---
  const shared = process.env.STAGING_ACCOUNT_PASSWORD ?? "";
  if (shared) {
    const hash = await hashPassword(shared);
    const r = await db.execute(sql`
      update account a set password = ${hash}, updated_at = now() from "user" u
      where u.id = a.user_id and a.provider_id = 'credential' and u.email like '%@staging.test'`);
    for (const a of accounts) a.password = shared;
    log(`password bersama dipasang pada ${r.rowCount ?? 0} akun uji`);
  }

  const lines = [
    "# Akun uji staging QA (data fiktif). Dibuat ulang setiap reset.",
    `# ${new Date().toISOString()}`,
    ...accounts.map((a) => `${a.role.padEnd(12)} ${a.email.padEnd(28)} ${a.password}`),
    "",
  ];
  writeFileSync(join(OUT_DIR, "akun-staging.txt"), lines.join("\n"), { mode: 0o600 });
  log(`selesai. Daftar akun: ${join(OUT_DIR, "akun-staging.txt")}`);
} finally {
  await pool.end();
}
