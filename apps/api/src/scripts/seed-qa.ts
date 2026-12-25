/**
 * Seed data SINTETIS untuk QA tampilan (tools/qa/crawl.mjs): satu akun per role, topologi, pelanggan
 * di semua status, WO di semua status, tiket, pembayaran, alarm, percakapan inbox, voucher, laporan.
 *
 *   corepack pnpm --filter @omvi/api exec tsx src/scripts/seed-qa.ts --out <file-kredensial.json>
 *
 * Aman: menolak database "omvi" dan "omvi_test" (data asli / database uji), dan hanya mau jalan di database
 * yang namanya diawali "omvi_" dengan DATABASE_URL ke localhost. Password akun dibuat ACAK saat dijalankan
 * dan hanya ditulis ke berkas --out (di luar repo); tidak ada password di kode.
 * Semua data fiktif: *@test.local, 0812-0000-xxxx, koordinat sekitar Monas, SN ZTEG0000000x.
 */
import { randomBytes } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { buildOdpCode, buildRkCode, ODP_PORT_COUNT, RK_PORT_COUNT } from "@omvi/core";
import { eq, inArray, sql } from "@omvi/db";
import {
  alarms,
  areas,
  cashAccounts,
  customers,
  inboxConversations,
  inboxMessages,
  messageOutbox,
  networkDevices,
  odpPorts,
  odps,
  olts,
  onuDevices,
  ontModels,
  packages,
  paymentGatewayCharges,
  payments,
  ponPorts,
  rkPorts,
  rks,
  settings,
  staff,
  staffRoles,
  subscriptions,
  tickets,
  workOrders,
} from "@omvi/db/schema";
import { seedDatabase } from "@omvi/db";
import { app } from "../app";
import { db, pool } from "../db";
import { webOrigins } from "../env";
import { createLoginAccount } from "../lib/accounts";
import type { StaffRole } from "../types";

const { values: args } = parseArgs({ options: { out: { type: "string" }, reset: { type: "boolean", default: false } } });

// ---------------------------------------------------------------------------
// Pengaman database
// ---------------------------------------------------------------------------
const dbUrl = new URL(process.env.DATABASE_URL ?? "postgres://x@invalid/none");
const dbName = dbUrl.pathname.replace(/^\//, "");
if (["omvi", "omvi_test", ""].includes(dbName) || !/^omvi_[a-z0-9_]+$/.test(dbName) || !["localhost", "127.0.0.1"].includes(dbUrl.hostname)) {
  console.error(`DITOLAK: seed QA tidak boleh berjalan di database "${dbName}" (host ${dbUrl.hostname}). Pakai database khusus, mis. omvi_w5_visual.`);
  process.exit(2);
}

const ORIGIN = webOrigins[0]!;
type Client = (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => Promise<Response>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const credentials: Record<string, { email: string; password: string }> = {};
const log = (m: string) => console.log(`[seed-qa] ${m}`);

async function makeUser(key: string, name: string, roles: StaffRole[]) {
  const email = `qa-${key}@test.local`;
  const password = randomBytes(12).toString("base64url");
  const user = await createLoginAccount({ name, email, password });
  const [row] = await db.insert(staff).values({ name, userId: user.id, phone: "6281200000900" }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  credentials[key] = { email, password };
  return { staffId: row!.id, userId: user.id, email, password };
}

async function login(email: string, password: string): Promise<Client> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`Login ${email} gagal: ${res.status}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return (path, init = {}) =>
    Promise.resolve(
      app.request(path, {
        method: init.method ?? "GET",
        // FormData (unggah berkas) dikirim apa adanya; content-type multipart ditentukan oleh runtime
        headers: { cookie, origin: ORIGIN, ...(init.body instanceof FormData ? {} : { "content-type": "application/json" }), ...init.headers },
        body: init.body === undefined ? undefined : init.body instanceof FormData ? init.body : JSON.stringify(init.body),
      }),
    );
}

async function must(label: string, res: Response, ok: number[] = [200, 201]) {
  const text = await res.clone().text();
  if (!ok.includes(res.status)) {
    console.warn(`[seed-qa] GAGAL ${label}: ${res.status} ${text.slice(0, 300)}`);
    return null;
  }
  return JSON.parse(text);
}

/** PNG berwarna kecil (dua blok warna dan satu garis) tanpa pustaka gambar; hanya untuk data uji. */
function logoForm(): FormData {
  const w = 96;
  const h = 32;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      const left = x < w / 2;
      const [r, g, b] = y > 26 ? [20, 90, 160] : left ? [200, 60, 40] : [30, 140, 70];
      row[1 + x * 3] = r;
      row[2 + x * 3] = g;
      row[3 + x * 3] = b;
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // kedalaman bit
  ihdr[9] = 2; // warna RGB
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
  const form = new FormData();
  form.append("file", new File([new Uint8Array(png)], "logo-uji.png", { type: "image/png" }));
  return form;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const dateStr = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Jakarta" });
const plusDays = (n: number) => dateStr(new Date(Date.now() + n * 86_400_000));

// ---------------------------------------------------------------------------
async function main() {
  if (args.reset) {
    // Kosongkan semua tabel (kecuali spatial_ref_sys) di database QA ini; pengaman nama database di atas berlaku
    await db.execute(sql`
      do $$
      declare r record;
      begin
        for r in select tablename from pg_tables where schemaname = 'public' and tablename <> 'spatial_ref_sys' loop
          execute 'truncate table ' || quote_ident(r.tablename) || ' restart identity cascade';
        end loop;
      end $$;`);
    log("database QA dikosongkan");
  }
  await seedDatabase(db);

  // --- akun: satu per role + teknisi kedua + pegawai tanpa role
  const owner = await makeUser("owner", "QA Owner", ["owner"]);
  await makeUser("super_admin", "QA Super Admin", ["super_admin"]);
  await makeUser("admin", "QA Admin", ["admin"]);
  await makeUser("kasir", "QA Kasir", ["kasir"]);
  await makeUser("noc", "QA NOC", ["noc"]);
  const tek1 = await makeUser("teknisi", "QA Teknisi Satu", ["teknisi"]);
  const tek2 = await makeUser("teknisi2", "QA Teknisi Dua", ["teknisi"]);
  const sales = await makeUser("sales", "QA Sales", ["sales"]);
  log("akun dibuat");

  const o = await login(owner.email, owner.password);

  // --- pengaturan agar halaman publik & portal bisa dilihat
  await db
    .update(settings)
    .set({ value: sql`${settings.value} || '{"adminWhatsapp":"6281200000001","name":"OMVI NET (QA)"}'::jsonb` })
    .where(eq(settings.key, "company"));
  const portalRow = await db.select().from(settings).where(eq(settings.key, "portal"));
  if (portalRow[0]) await db.update(settings).set({ value: { ...(portalRow[0].value as object), enabled: true } }).where(eq(settings.key, "portal"));

  // --- topologi: 1 OLT, 2 PON, 2 area, 2 RK, 4 ODP (3 aktif + 1 rencana)
  const [olt] = await db.insert(olts).values({ name: "OLT QA Contoh", mgmtHost: "192.0.2.10", location: { lat: -6.1752, lng: 106.8272 } }).returning();
  const pons = await db
    .insert(ponPorts)
    .values([
      { oltId: olt!.id, shelf: 1, slot: 1, port: 1, code: "1.1.1" },
      { oltId: olt!.id, shelf: 1, slot: 1, port: 2, code: "1.1.2" },
    ])
    .returning();
  const [areaA] = await db.insert(areas).values({ name: "Zona QA Alpha", shortCode: "QAAA", ponPortId: pons[0]!.id }).returning();
  const [areaB] = await db.insert(areas).values({ name: "Zona QA Beta", shortCode: "QAAB", ponPortId: pons[1]!.id }).returning();

  async function mkRk(areaId: string, shortCode: string, pon: string, loc: { lat: number; lng: number }) {
    const [rk] = await db.insert(rks).values({ areaId, rkNo: 1, code: buildRkCode(shortCode, pon, 1), location: loc, status: "active" }).returning();
    const ports = await db.insert(rkPorts).values(range(RK_PORT_COUNT).map((portNo) => ({ rkId: rk!.id, portNo }))).returning();
    return { id: rk!.id, code: rk!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  }
  async function mkOdp(rk: { code: string; port: (n: number) => string }, rkPort: number, status: "active" | "planned", loc: { lat: number; lng: number }) {
    const [odp] = await db.insert(odps).values({ rkPortId: rk.port(rkPort), code: buildOdpCode(rk.code, rkPort), status, location: loc }).returning();
    const ports = await db.insert(odpPorts).values(range(ODP_PORT_COUNT).map((portNo) => ({ odpId: odp!.id, portNo }))).returning();
    return { id: odp!.id, code: odp!.code, port: (n: number) => ports.find((p) => p.portNo === n)!.id };
  }
  const rkA = await mkRk(areaA!.id, "QAAA", "1.1.1", { lat: -6.1731, lng: 106.8221 });
  const rkB = await mkRk(areaB!.id, "QAAB", "1.1.2", { lat: -6.1779, lng: 106.8301 });
  const odpA1 = await mkOdp(rkA, 1, "active", { lat: -6.1741, lng: 106.8231 });
  const odpA2 = await mkOdp(rkA, 2, "active", { lat: -6.1751, lng: 106.8241 });
  const odpB1 = await mkOdp(rkB, 1, "active", { lat: -6.1789, lng: 106.8311 });
  const odpB2 = await mkOdp(rkB, 2, "planned", { lat: -6.1799, lng: 106.8321 });
  log("topologi dibuat");

  const pkgRows = await db.select().from(packages);
  const pkg = (name: string) => pkgRows.find((p) => p.name === name)!.id;
  const [cash] = await db.select().from(cashAccounts).where(eq(cashAccounts.name, "Kas Tunai"));
  const [bank] = await db.select().from(cashAccounts).where(eq(cashAccounts.name, "Rekening Transfer"));

  // --- pelanggan (lewat API supaya aturan bisnis berlaku), lalu status disesuaikan
  const subs: Record<string, { customerId: string; subscriptionId: string; code: string }> = {};
  const phoneOf: Record<string, string> = {};
  async function newCustomer(key: string, n: number, odp: { port: (n: number) => string }, portNo: number, extra: Record<string, unknown> = {}) {
    phoneOf[key] = `0812-0000-${String(1000 + n)}`;
    const body = {
      name: `Pelanggan Contoh ${key}`,
      phone: `0812-0000-${String(1000 + n)}`,
      address: `Jl. Contoh No. ${n}, Jakarta`,
      location: { lat: -6.1712 - n * 0.0004, lng: 106.8213 + n * 0.0005 },
      subscription: { packageId: pkg(n % 2 ? "15 Mbps" : "30 Mbps"), odpPortId: odp.port(portNo) },
      ...extra,
    };
    const data = await must(`pelanggan ${key}`, await o("/api/customers", { method: "POST", body }));
    if (data) subs[key] = { customerId: data.customer.id, subscriptionId: data.subscription.id, code: data.customer.code };
  }
  await newCustomer("Aktif A", 1, odpA1, 1);
  await newCustomer("Aktif B", 2, odpA1, 2);
  await newCustomer("Aktif C", 3, odpA2, 1);
  await newCustomer("Aktif D", 4, odpA2, 2);
  await newCustomer("Jatuh Tempo", 5, odpB1, 1);
  await newCustomer("Isolir", 6, odpB1, 2);
  await newCustomer("Suspend", 7, odpB1, 3);
  await newCustomer("Berhenti", 8, odpB1, 4);
  await newCustomer("Menunggu Pasang", 9, odpA1, 3);
  await newCustomer("Fasum Kantor", 10, odpA1, 4);

  const setSub = (key: string, patch: Partial<typeof subscriptions.$inferInsert>) =>
    subs[key] ? db.update(subscriptions).set(patch).where(eq(subscriptions.id, subs[key]!.subscriptionId)) : Promise.resolve();
  const act = { status: "active" as const, activatedAt: daysAgo(90), psbDate: plusDays(-90) };
  await setSub("Aktif A", { ...act, nextDueDate: plusDays(12) });
  await setSub("Aktif B", { ...act, nextDueDate: plusDays(5) });
  await setSub("Aktif C", { ...act, nextDueDate: plusDays(20), pppoePasswordRotatedAt: daysAgo(10) });
  await setSub("Aktif D", { ...act, nextDueDate: plusDays(2), isolationDeferredUntil: plusDays(7), isolationDeferReason: "Janji bayar (data uji)" });
  await setSub("Jatuh Tempo", { ...act, nextDueDate: plusDays(-4) });
  await setSub("Isolir", { ...act, status: "isolated", nextDueDate: plusDays(-40), isolatedSince: plusDays(-33) });
  await setSub("Suspend", { ...act, status: "suspended", nextDueDate: plusDays(-10) });
  await setSub("Berhenti", { ...act, status: "terminated", terminatedAt: daysAgo(20), terminationReason: "Pindah rumah (data uji)", nextDueDate: plusDays(-60) });
  await setSub("Fasum Kantor", { ...act, isFasum: true, nextDueDate: null });
  log(`pelanggan dibuat: ${Object.keys(subs).length}`);

  // --- ONU (inventaris) dan ONU terpasang untuk satu pelanggan
  const [model] = await db.select().from(ontModels).where(eq(ontModels.prefix, "F609V3"));
  const onus = await db
    .insert(onuDevices)
    .values(
      range(5).map((n) => ({
        assetCode: `QA-ONU-${String(n).padStart(3, "0")}`,
        modelId: model!.id,
        gponSn: `ZTEG0000000${n}`,
        status: (["stock", "stock", "installed", "faulty", "returned"] as const)[n - 1]!,
        receivedAt: plusDays(-30),
      })),
    )
    .returning();
  if (subs["Aktif A"]) await db.update(subscriptions).set({ onuDeviceId: onus[2]!.id, ponPortId: pons[0]!.id, onuIndex: 1 }).where(eq(subscriptions.id, subs["Aktif A"].subscriptionId));

  // --- pembayaran (lewat API kasir) + riwayat bulan lalu untuk laporan
  const k = await login(credentials.kasir!.email, credentials.kasir!.password);
  let n = 0;
  // "Jatuh Tempo" dan "Isolir" sengaja TIDAK dibayar: tetap jadi kandidat isolir / contoh layanan terisolir
  for (const key of ["Aktif A", "Aktif B", "Aktif C", "Aktif D"]) {
    if (!subs[key]) continue;
    n++;
    const before = (await db.select().from(subscriptions).where(eq(subscriptions.id, subs[key]!.subscriptionId)))[0]!;
    // Pembayaran memerlukan layanan aktif/isolir dengan jatuh tempo: sudah diatur di atas
    const body = { subscriptionId: subs[key]!.subscriptionId, periods: 1, method: n % 2 ? "cash" : "transfer", cashAccountId: n % 2 ? cash!.id : bank!.id, proofDate: dateStr(new Date()), sendWhatsapp: true };
    const res = await must(
      `bayar ${key}`,
      await k("/api/payments", { method: "POST", body, headers: { "idempotency-key": `qa-seed-pay-${n}-${Date.now()}` } }),
    );
    void before;
    if (res && n <= 3) {
      // Geser tanggal bayar ke bulan lalu supaya laporan bulanan punya dua titik data
      await db.update(payments).set({ paidAt: daysAgo(35 + n * 3) }).where(eq(payments.id, res.payment.id));
    }
  }
  // satu pembayaran dibatalkan (void) oleh owner
  const lastPay = (await db.select().from(payments).limit(1))[0];
  if (lastPay) await must("void", await o(`/api/payments/${lastPay.id}/void`, { method: "POST", body: { reason: "Salah input (data uji)" } }), [200, 201, 400, 409]);

  // --- leads
  const leadBodies = [
    { name: "Calon Pelanggan Satu", phone: "0812-0000-2001", address: "Jl. Calon No. 1", location: { lat: -6.1762, lng: 106.8262 }, packageId: pkg("15 Mbps"), source: "web" },
    { name: "Calon Pelanggan Dua", phone: "0812-0000-2002", address: "Jl. Calon No. 2", packageId: pkg("30 Mbps"), source: "admin" },
    { name: "Calon Pelanggan Tiga", phone: "0812-0000-2003", location: { lat: -6.19, lng: 106.85 }, source: "admin" },
  ];
  const leadIds: string[] = [];
  for (const b of leadBodies) {
    const r = await must(`lead ${b.name}`, await o("/api/leads", { method: "POST", body: b }));
    if (r) leadIds.push(r.id ?? r.lead?.id);
  }
  if (leadIds[1]) await must("lead status", await o(`/api/leads/${leadIds[1]}/status`, { method: "POST", body: { status: "rejected", note: "Di luar jangkauan (data uji)" } }), [200, 201, 400]);

  // --- work order di semua status (dibuat lewat API, status disesuaikan langsung)
  const woIds: Record<string, string> = {};
  async function newWo(key: string, type: string, payload: Record<string, unknown>, technicianIds: string[] = []) {
    const r = await must(`WO ${key}`, await o("/api/work-orders", { method: "POST", body: { type, payload, technicianIds, scheduledDate: plusDays(1), priority: "normal" } }));
    const id = r?.workOrder?.id ?? r?.id;
    if (id) woIds[key] = id;
    return id as string | undefined;
  }
  await newWo("draft", "gangguan", { subscriptionId: subs["Aktif A"]?.subscriptionId, complaint: "Internet lambat (data uji)", source: "manual" });
  await newWo("assigned", "gangguan", { subscriptionId: subs["Aktif B"]?.subscriptionId, complaint: "Lampu LOS merah (data uji)", source: "manual" }, [tek1.staffId]);
  await newWo("in_progress", "gangguan", { subscriptionId: subs["Aktif C"]?.subscriptionId, complaint: "Putus-putus (data uji)", source: "manual" }, [tek1.staffId, tek2.staffId]);
  await newWo("submitted", "psb", { subscriptionId: subs["Menunggu Pasang"]?.subscriptionId }, [tek2.staffId]);
  await newWo("validated", "dismantle", { subscriptionId: subs["Suspend"]?.subscriptionId, reason: "Berhenti (data uji)" }, [tek1.staffId]);
  await newWo("cancelled", "gangguan", { subscriptionId: subs["Aktif D"]?.subscriptionId, complaint: "Salah buat (data uji)", source: "manual" });
  await newWo("area", "open_area", { proposedName: "Calon Area QA", location: { lat: -6.2, lng: 106.84 }, description: "Survei area baru (data uji)" });
  await newWo("rk", "build_rk", { areaId: areaB!.id, rkNo: 2 }, [tek1.staffId]);
  const statusFor: Record<string, typeof workOrders.$inferInsert.status> = { in_progress: "in_progress", submitted: "submitted", validated: "validated", cancelled: "cancelled" };
  for (const [key, status] of Object.entries(statusFor)) {
    if (!woIds[key]) continue;
    await db
      .update(workOrders)
      .set({
        status,
        ...(status === "submitted" || status === "validated" ? { submittedAt: daysAgo(1), submission: { notes: "Hasil uji", onuRxDbm: -21.5, onuTxDbm: 2.1 } } : {}),
        ...(status === "validated" ? { validatedAt: daysAgo(0) } : {}),
        ...(status === "cancelled" ? { cancelReason: "Salah buat (data uji)" } : {}),
      })
      .where(eq(workOrders.id, woIds[key]!));
  }
  // closed
  if (woIds.area) await db.update(workOrders).set({ status: "closed", closedAt: daysAgo(2) }).where(eq(workOrders.id, woIds.area));
  log(`WO dibuat: ${Object.keys(woIds).length}`);

  // --- tiket
  const ticketBodies: Array<[string, Record<string, unknown>, string | null]> = [
    ["open", { customerId: subs["Aktif A"]?.customerId, subscriptionId: subs["Aktif A"]?.subscriptionId, category: "internet_mati", priority: "high", subject: "Internet mati sejak pagi (data uji)", description: "Lampu LOS merah", channel: "telepon" }, null],
    ["in_progress", { customerId: subs["Aktif B"]?.customerId, subscriptionId: subs["Aktif B"]?.subscriptionId, category: "lambat", subject: "Internet lambat malam hari (data uji)", channel: "whatsapp" }, "in_progress"],
    ["waiting", { customerId: subs["Aktif C"]?.customerId, subscriptionId: subs["Aktif C"]?.subscriptionId, category: "ganti_password_wifi", priority: "low", subject: "Minta ganti password WiFi (data uji)", channel: "datang" }, "waiting_customer"],
    ["resolved", { customerId: subs["Aktif D"]?.customerId, category: "tagihan", subject: "Tanya tagihan bulan ini (data uji)", channel: "whatsapp" }, "resolved"],
    ["urgent", { category: "lainnya", priority: "urgent", subject: "Gangguan massal area (data uji)", channel: "telepon" }, null],
  ];
  const ticketIds: string[] = [];
  for (const [key, body, status] of ticketBodies) {
    const r = await must(`tiket ${key}`, await o("/api/tickets", { method: "POST", body: { notifyCustomer: false, ...body } }));
    const id = r?.ticket?.id ?? r?.id;
    if (!id) continue;
    ticketIds.push(id);
    if (status) await must(`status tiket ${key}`, await o(`/api/tickets/${id}/status`, { method: "POST", body: { status, notifyCustomer: false, note: "Selesai (data uji)", customerNote: "Sudah ditangani" } }), [200, 201, 400]);
  }
  if (ticketIds[0]) {
    await must("komentar", await o(`/api/tickets/${ticketIds[0]}/comments`, { method: "POST", body: { body: "Sudah dihubungi, teknisi dijadwalkan (data uji).", visibility: "internal" } }));
    await must("komentar2", await o(`/api/tickets/${ticketIds[0]}/comments`, { method: "POST", body: { body: "Mohon tunggu teknisi kami.", visibility: "customer" } }));
  }

  let voucherBatchId: string | undefined;
  // --- router MikroTik (dry-run, 192.0.2.x, tanpa kredensial) & voucher hotspot
  const [router] = await db.insert(networkDevices).values({ name: "Router QA Contoh", host: "192.0.2.1", username: "qa", active: true, liveMode: false }).returning();
  await db.insert(networkDevices).values({ name: "Router QA Cadangan", host: "192.0.2.2", username: "qa", role: "core", active: false });
  const prof = await must("profil hotspot", await o("/api/hotspot/profiles", { method: "POST", body: { routerId: router!.id, name: "QA 1 Jam", mikrotikProfile: "qa-1jam", price: 3000, validityDays: 1 } }));
  if (prof) {
    const profileId = prof.id ?? prof.profile?.id;
    const batch = await must("batch voucher", await o("/api/hotspot/batches", { method: "POST", body: { profileId, count: 12, prefix: "QA", codeLength: 6 } }));
    // Voucher "generated" belum bisa dijual tanpa terbukti ada di router: tandai tersinkron untuk contoh data
    const batchId = batch?.batch?.id;
    if (batchId) {
      voucherBatchId = batchId;
      await db.execute(sql`update vouchers set status = 'synced', synced_at = now() where batch_id = ${batchId} and seq <= 8`);
      await db.execute(sql`update vouchers set status = 'sold', sold_at = now() where batch_id = ${batchId} and seq <= 2`);
    }
  }

  // --- inventaris: barang & mutasi
  const itemDefs = [
    { name: "Kabel Drop Core 1 (QA)", category: "Kabel", unit: "meter", minStock: 500, openingQty: 1200 },
    { name: "Patchcord SC/APC (QA)", category: "Aksesoris", unit: "pcs", minStock: 20, openingQty: 8 },
    { name: "Adaptor SC (QA)", category: "Aksesoris", unit: "pcs", minStock: 20 },
  ];
  for (const it of itemDefs) await must(`barang ${it.name}`, await o("/api/inventory/items", { method: "POST", body: it }));

  // --- keuangan: pengeluaran & pemasukan
  const cats = await j(o("/api/finance/categories"));
  const catList = (Array.isArray(cats) ? cats : (cats.categories ?? [])) as Array<{ id: string; direction: string; system: boolean }>;
  const outCat = catList.find((c) => c.direction !== "in" && !c.system);
  const inCat = catList.find((c) => c.direction !== "out" && !c.system);
  if (cash && outCat) await must("kas keluar", await o("/api/finance/transactions", { method: "POST", body: { accountId: cash.id, direction: "out", amount: 250_000, txDate: dateStr(new Date()), categoryId: outCat.id, description: "Beli konektor (data uji)" } }));
  if (cash && inCat) await must("kas masuk", await o("/api/finance/transactions", { method: "POST", body: { accountId: cash.id, direction: "in", amount: 500_000, txDate: dateStr(new Date()), categoryId: inCat.id, description: "Biaya pasang baru (data uji)" } }));

  // --- alarm NOC
  await db.insert(alarms).values([
    { scopeType: "odp", scopeId: odpA1.id, type: "los", severity: "critical", title: `LOS massal di ${odpA1.code}`, detail: "3 ONU LOS bersamaan (data uji)", affectedCount: 3 },
    { scopeType: "subscription", scopeId: subs["Aktif B"]?.subscriptionId ?? odpA1.id, type: "low_rx", severity: "minor", title: "Redaman rendah (data uji)", detail: "Rx -27.5 dBm", affectedCount: 1 },
    { scopeType: "olt", scopeId: olt!.id, type: "unreachable", severity: "major", title: "OLT tidak terjangkau (data uji)", affectedCount: 12, clearedAt: daysAgo(1) },
  ]);

  // --- inbox WhatsApp
  const convs = await db
    .insert(inboxConversations)
    .values([
      { msisdn: "6281200003001", displayName: "Contoh Pengirim Satu", customerId: subs["Aktif A"]?.customerId ?? null, matchState: subs["Aktif A"] ? "single" : "none", status: "open", lastMessageAt: daysAgo(0) },
      { msisdn: "6281200003002", displayName: "Contoh Pengirim Dua", matchState: "none", status: "open", lastMessageAt: daysAgo(1) },
      { msisdn: "6281200003003", displayName: "Contoh Pengirim Tiga", matchState: "ambiguous", status: "done", lastMessageAt: daysAgo(3) },
    ])
    .returning();
  await db.insert(inboxMessages).values([
    { conversationId: convs[0]!.id, wahaId: "false_6281200003001@c.us_QA0001", body: "Halo kak, internet saya mati dari pagi", sentAt: daysAgo(0), readAt: null },
    { conversationId: convs[0]!.id, wahaId: "false_6281200003001@c.us_QA0002", body: "Mohon dicek ya", sentAt: daysAgo(0), readAt: null },
    { conversationId: convs[1]!.id, wahaId: "false_6281200003002@c.us_QA0003", body: "Berapa harga paket 30 Mbps?", sentAt: daysAgo(1), readAt: daysAgo(1) },
    { conversationId: convs[2]!.id, wahaId: "false_6281200003003@c.us_QA0004", body: "Terima kasih", sentAt: daysAgo(3), readAt: daysAgo(3) },
  ]);

  // --- pesan WhatsApp manual tambahan (selain konfirmasi bayar)
  await db.insert(messageOutbox).values([
    { templateKey: "REMINDER_H2", channel: "manual", toChatId: "6281200001001@c.us", toLabel: "Pelanggan Contoh Aktif B", body: "Halo, tagihan Anda jatuh tempo 2 hari lagi (data uji).", status: "manual_pending" },
    { templateKey: "KONFIRMASI_BAYAR", channel: "manual", toChatId: "6281200001002@c.us", toLabel: "Pelanggan Contoh Aktif A", body: "Pembayaran diterima, terima kasih (data uji).", status: "manual_pending" },
    { templateKey: "ISOLIR", channel: "waha", toChatId: "6281200001003@c.us", toLabel: "Pelanggan Contoh Isolir", body: "Layanan diisolir (data uji).", status: "held", holdReason: "Kirim otomatis dimatikan" },
    { templateKey: "AKTIVASI", channel: "waha", toChatId: "6281200001004@c.us", toLabel: "Pelanggan Contoh Aktif C", body: "Layanan aktif (data uji).", status: "sent", sentAt: daysAgo(1) },
    { templateKey: "ALARM_NOC", channel: "waha", toChatId: "120363000000000001@g.us", toLabel: "Grup NOC", body: "Alarm uji", status: "failed", lastError: "WAHA tidak terhubung (data uji)", attempts: 3 },
  ]);

  // --- pegawai: staf tanpa login (teknisi lapangan) agar daftar lebih penuh
  const extra = await db.insert(staff).values([{ name: "QA Teknisi Mitra", phone: "6281200000902" }, { name: "QA Sales Mitra", phone: "6281200000903" }]).returning();
  await db.insert(staffRoles).values([{ staffId: extra[0]!.id, role: "teknisi" }, { staffId: extra[1]!.id, role: "sales" }]);
  void sales;
  void inArray;
  void customers;
  void tickets;

  // ------------------------------------------------------------------------
  // Keadaan bersyarat untuk penutupan R-35 (rencana redesain 9.4): kontrol yang hanya tampil pada keadaan tertentu
  // harus punya data yang mencapainya. Semua fiktif dan hanya di database QA ini. Peta "keadaan -> role" ada di
  // docs/qa-tampilan.md; ID yang dihasilkan ditulis ke berkas kredensial di bawah `states`.
  // ------------------------------------------------------------------------
  const states: Record<string, unknown> = {};
  const adminClient = await login(credentials.admin!.email, credentials.admin!.password);

  // ODP penuh: odpB1 sudah berisi 4 pelanggan (port 1-4); isi port 5-8 supaya 8 dari 8 terpakai
  for (let i = 1; i <= 4; i++) await newCustomer(`Penuh ${i}`, 10 + i, odpB1, 4 + i);
  for (let i = 1; i <= 4; i++) await setSub(`Penuh ${i}`, { ...act, nextDueDate: plusDays(10 + i) });
  states.fullOdp = { code: odpB1.code, ports: "8 dari 8 terpakai" };

  // WO dikembalikan untuk revisi: dibuat, dijadikan "submitted", lalu dikembalikan lewat API (status kembali in_progress + catatan)
  const returnedId = await newWo("returned", "gangguan", { subscriptionId: subs["Aktif A"]?.subscriptionId, complaint: "Perlu foto ulang (data uji)", source: "manual" }, [tek1.staffId]);
  if (returnedId) {
    await db.update(workOrders).set({ status: "submitted", submittedAt: daysAgo(1), submission: { notes: "Hasil uji", onuRxDbm: -22.4, onuTxDbm: 2.0 } }).where(eq(workOrders.id, returnedId));
    await must("kembalikan WO", await o(`/api/work-orders/${returnedId}/return`, { method: "POST", body: { note: "Foto redaman buram, mohon ulangi (data uji)" } }), [200, 201, 409]);
  }
  // Catatan: tidak ada status "rejected" pada WO; penolakan validasi = dikembalikan untuk revisi (status di atas)
  states.workOrderStatuses = Object.fromEntries(Object.entries(woIds).map(([k, v]) => [k, v]));

  // Pembayaran: satu sudah dibatalkan (void) di atas; satu transaksi kas ditandai "perlu dicek"; ambil satu kuitansi utuh
  await db.execute(sql`update cash_transactions set needs_review = true where id = (select id from cash_transactions where description like 'Beli konektor%' limit 1)`);
  const [goodPay] = await db.select().from(payments).where(sql`${payments.voidedAt} is null`).limit(1);
  const [voidedPay] = await db.select().from(payments).where(sql`${payments.voidedAt} is not null`).limit(1);
  states.payments = { receipt: goodPay?.id ?? null, voided: voidedPay?.id ?? null, needsReviewCashTx: "Beli konektor (data uji)" };

  // Tagihan online (gateway simulator): pending, paid, expired, failed dan review
  const gwSub = subs["Aktif B"] ?? subs["Aktif A"];
  if (gwSub && goodPay) {
    const mk = (n: number, status: "pending" | "paid" | "expired" | "failed" | "review", extra: Record<string, unknown> = {}) => ({
      provider: "simulator" as const,
      environment: "sandbox" as const,
      externalId: `QA-GW-${status}-${n}`,
      subscriptionId: gwSub.subscriptionId,
      customerId: gwSub.customerId,
      baseAmount: 150_000,
      amount: 150_000,
      channel: n % 2 ? ("qris" as const) : ("va" as const),
      status,
      expiresAt: new Date(Date.now() + (status === "pending" ? 86_400_000 : -86_400_000)),
      requestSource: "staff" as const,
      ...(n % 2 ? { qrString: "00020101021226QA-DATA-UJI" } : { vaNumber: "88000000000000" }),
      ...extra,
    });
    await db.execute(sql`delete from payment_gateway_charges where external_id like 'QA-GW-%'`);
    await db.insert(paymentGatewayCharges).values([
      mk(1, "pending"),
      mk(2, "paid", { paidAt: daysAgo(1), paymentId: goodPay.id }),
      mk(3, "expired"),
      mk(4, "failed", { failureReason: "Ditolak penyedia (data uji)" }),
      mk(5, "review", { reviewReason: "amount_mismatch" as const, paidAt: daysAgo(1) }),
    ]);
    states.gatewayCharges = ["pending", "paid", "expired", "failed", "review"];
  }

  // Alarm: aktif, diakui (ack) dan pulih pada TIAP tingkat keparahan (critical, major, minor, info).
  // Alarm terbuka unik per (scopeType, scopeId, type), jadi tiap baris terbuka memakai cakupan atau jenis yang berbeda.
  const alarmSubId = subs["Aktif C"]?.subscriptionId ?? odpA1.id;
  const ackedSubId = subs["Penuh 1"]?.subscriptionId ?? odpB1.id;
  const acked = { ackAt: daysAgo(0), ackBy: owner.userId, ackNote: "Sedang dicek (data uji)" };
  await db.insert(alarms).values([
    { scopeType: "rk", scopeId: rkA.id, type: "degraded", severity: "major", title: "Redaman naik di RK (data uji)", affectedCount: 6 },
    { scopeType: "pon", scopeId: pons[0]!.id, type: "offline", severity: "info", title: "ONU offline satu per satu (data uji)", affectedCount: 2 },
    { scopeType: "router", scopeId: router!.id, type: "unreachable", severity: "critical", title: "Router tidak terjangkau (data uji)", affectedCount: 1, ...acked },
    { scopeType: "subscription", scopeId: alarmSubId, type: "high_rx", severity: "minor", title: "Redaman terlalu kuat (data uji)", affectedCount: 1, clearedAt: daysAgo(2) },
    // diakui: major, minor, info (critical sudah: router)
    { scopeType: "odp", scopeId: odpB1.id, type: "degraded", severity: "major", title: `Redaman naik di ${odpB1.code} (data uji)`, affectedCount: 4, ...acked },
    { scopeType: "subscription", scopeId: ackedSubId, type: "low_rx", severity: "minor", title: "Redaman rendah, sudah dicek (data uji)", detail: "Rx -27.1 dBm", affectedCount: 1, ...acked },
    { scopeType: "pon", scopeId: pons[1]!.id, type: "degraded", severity: "info", title: "Redaman PON naik sedikit (data uji)", affectedCount: 2, ...acked },
    // pulih: critical dan info (major: OLT, minor: pelanggan sudah)
    { scopeType: "odp", scopeId: odpA2.id, type: "los", severity: "critical", title: `LOS massal di ${odpA2.code} (data uji)`, affectedCount: 3, clearedAt: daysAgo(3) },
    { scopeType: "pon", scopeId: pons[1]!.id, type: "offline", severity: "info", title: "ONU offline sebentar (data uji)", affectedCount: 1, clearedAt: daysAgo(1) },
  ]);
  states.alarms = {
    aktif: "critical (ODP), major (RK), minor (pelanggan Aktif B), info (PON 1.1.1)",
    diakui: "critical (router), major (ODP penuh), minor (pelanggan Penuh 1), info (PON 1.1.2)",
    pulih: "critical (ODP kedua), major (OLT), minor (pelanggan Aktif C), info (PON 1.1.2)",
  };

  // Penjualan voucher hotspot lewat API (reseller) pada batch yang ada
  if (voucherBatchId && cash) {
    const sale = await must(
      "jual voucher",
      await k("/api/hotspot/sales", {
        method: "POST",
        headers: { "idempotency-key": `qa-seed-sale-${Date.now()}` },
        body: { batchId: voucherBatchId, from: 3, to: 5, cashAccountId: cash.id, resellerStaffId: extra[1]!.id },
      }),
      [200, 201, 400, 403, 409],
    );
    states.hotspotSale = sale ? { batchId: voucherBatchId, vouchers: "3 sampai 5" } : "gagal (lihat log)";
  }

  // Logo perusahaan fiktif berwarna (PNG buatan sendiri, 96x32 piksel) supaya kuitansi A5 (berwarna) dan struk 58mm
  // (hitam-putih) bisa diuji. Bukan logo asli.
  const logo = await must("unggah logo", await o("/api/company/logo", { method: "PUT", body: logoForm() }), [200, 201, 400, 403]);
  states.companyLogo = logo ? "PNG fiktif berwarna 96x32" : "gagal (lihat log)";

  // Tiket melewati batas SLA
  for (const tid of [ticketIds[0], ticketIds[4]]) {
    if (tid) await db.update(tickets).set({ slaDueAt: daysAgo(2) }).where(eq(tickets.id, tid));
  }
  states.slaBreachedTickets = [ticketIds[0], ticketIds[4]].filter(Boolean);

  // Lead terkonversi (admin) dan lead ditolak (sudah di atas)
  if (leadIds[0] && subs["Aktif A"]) {
    const conv = await must(
      "konversi lead",
      await adminClient(`/api/leads/${leadIds[0]}/convert`, {
        method: "POST",
        body: { odpPortId: odpA2.port(3), packageId: pkg("15 Mbps"), technicianIds: [tek1.staffId], scheduledDate: plusDays(3) },
      }),
      [200, 201, 400, 409],
    );
    states.leads = { converted: conv ? leadIds[0] : "gagal (lihat log)", rejected: leadIds[1] ?? null };
  }

  // RAB: draf, menunggu persetujuan (diajukan admin) dan disetujui owner
  const rabLines = (qty: number, price: number) => [{ itemName: "Kabel Drop Core 1 (QA)", category: "Kabel", qty, unit: "meter", unitPrice: price }];
  const rabIds: Record<string, string> = {};
  for (const [key, qty, price] of [["draft", 100, 1_500], ["menunggu", 5_000, 1_800], ["disetujui", 800, 1_600]] as const) {
    const r = await must(`RAB ${key}`, await adminClient("/api/inventory/purchase-requests", { method: "POST", body: { title: `RAB QA ${key}`, notes: "Data uji", lines: rabLines(qty, price) } }));
    if (r?.id) rabIds[key] = r.id;
  }
  if (rabIds.menunggu) await must("ajukan RAB", await adminClient(`/api/inventory/purchase-requests/${rabIds.menunggu}/status`, { method: "POST", body: { status: "submitted" } }), [200, 201, 400, 403, 409]);
  if (rabIds.disetujui) {
    await must("ajukan RAB 2", await adminClient(`/api/inventory/purchase-requests/${rabIds.disetujui}/status`, { method: "POST", body: { status: "submitted" } }), [200, 201, 400, 403, 409]);
    await must("setujui RAB", await o(`/api/inventory/purchase-requests/${rabIds.disetujui}/status`, { method: "POST", body: { status: "approved" } }), [200, 201, 400, 403, 409]);
  }
  states.rab = rabIds;

  // Koreksi jatuh tempo (owner): satu layanan digeser sehari, tercatat di audit
  const dueSub = subs["Aktif B"];
  if (dueSub) {
    const cur = (await db.select().from(subscriptions).where(eq(subscriptions.id, dueSub.subscriptionId)))[0];
    if (cur?.nextDueDate) {
      const next = dateStr(new Date(new Date(`${cur.nextDueDate}T00:00:00+07:00`).getTime() + 86_400_000));
      const res = await must("koreksi jatuh tempo", await o(`/api/subscriptions/${dueSub.subscriptionId}/due-date`, { method: "POST", body: { nextDueDate: next, reason: "Koreksi data uji QA" } }), [200, 201, 400, 409]);
      states.dueDateCorrection = res ? { customer: "Aktif B", to: next } : "gagal (lihat log)";
    }
  }
  log("keadaan bersyarat ditambahkan");

  const out = args.out ?? "qa-credentials.json";
  writeFileSync(
    out,
    JSON.stringify(
      {
        database: dbName,
        credentials,
        subscriptions: subs,
        // Empat digit terakhir nomor HP tiap pelanggan contoh (untuk /cek-tagihan dan stub isolir); nomor fiktif 0812-0000-10nn
        phones: Object.fromEntries(Object.keys(subs).map((key) => [key, phoneOf[key] ?? ""])),
        workOrders: woIds,
        tickets: ticketIds,
        leads: leadIds,
        conversations: convs.map((c) => c.id),
        voucherBatchId,
        areaId: areaA!.id,
        paymentId: goodPay?.id ?? null,
        states,
      },
      null,
      2,
    ),
  );
  log(`selesai. Kredensial & ID contoh ditulis ke ${out} (jangan di-commit)`);
}

try {
  await main();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await pool.end();
  // Koneksi antrean (BullMQ/Valkey) dari API tidak ikut ditutup: akhiri proses secara eksplisit
  process.exit(process.exitCode ?? 0);
}
