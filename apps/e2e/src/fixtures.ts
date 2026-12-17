/**
 * Fixture sintetis database E2E. SEMUA data fiktif: nama "Pelanggan Contoh ...", email @test.local, nomor 0812-0000-xxxx,
 * koordinat sekitar Monas Jakarta, area "TSTM", SN ZTEG0000xxxx, IP 192.0.2.x. Diisi lewat API sungguhan (app.request)
 * bila mungkin, sehingga aturan bisnis (kode pelanggan, port ODP, audit) sama dengan produksi.
 *
 * Hasilnya ditulis ke .run/fixtures.json (ID, kode, nama) supaya spec bisa menemukan datanya tanpa menebak.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RUN_DIR, type RunState } from "./env";
import { createUsers, inprocLogin, USERS, type InprocClient, type UserKey } from "./inproc";

export interface CustomerFixture {
  id: string;
  code: string;
  name: string;
  phone: string;
  subscriptionId: string;
  pppoeUsername: string;
  odpPortId: string;
}

export interface Fixtures {
  /** Tanggal hari ini (YYYY-MM-DD, zona WIB) saat fixture dibuat. */
  today: string;
  users: Record<UserKey, { staffId: string; userId: string; email: string; name: string }>;
  area: { id: string; name: string; shortCode: string };
  oltId: string;
  ponPortIds: string[];
  /** Port ODP bebas per ODP (urut), untuk konversi lead & pelanggan baru. */
  odps: { id: string; code: string; portIds: string[] }[];
  packages: { id: string; name: string; price: number }[];
  cashAccounts: { cashId: string; bankId: string };
  items: { kabel: string; konektor: string };
  routerId: string;
  /** Pelanggan fixture per skenario. */
  customers: Record<string, CustomerFixture>;
}

/** ODP khusus skenario alarm (indeks di Fixtures.odps) dan jumlah pelanggan di dalamnya. */
export const ALARM_ODP_INDEX = 6;
export const ALARM_CUSTOMER_COUNT = 5;

const dayMs = 86_400_000;
export const isoDay = (offsetDays = 0): string => {
  // Hari ini menurut WIB (UTC+7), sama dengan todayLocal() di core
  const wib = new Date(Date.now() + 7 * 3_600_000 + offsetDays * dayMs);
  return wib.toISOString().slice(0, 10);
};

/** Titik di sekitar Monas, digeser sedikit per indeks. */
export const near = (i = 0) => ({ lat: -6.1754 + (i % 7) * 0.0003, lng: 106.8272 + Math.floor(i / 7) * 0.0003 });

export async function buildFixtures(state: RunState): Promise<Fixtures> {
  const users = await createUsers(state);
  const owner = await inprocLogin(USERS[0].email, state.password);
  const { db } = await import("../../api/src/db");
  const { onuDevices, ontModels, sql, subscriptions, eq } = await import("@omvi/db");

  // --- Topologi: OLT (tanpa alamat manajemen: poller/OLT sungguhan tidak pernah disentuh) ---
  const olt = await owner<{ id: string }>("/api/topology/olts", { method: "POST", body: { name: "OLT Contoh E2E", location: near(0) } });
  const pons = await owner<{ id: string; code: string }[]>(`/api/topology/olts/${olt.id}/pon-ports`, {
    method: "POST",
    body: { shelf: 1, slot: 1, ports: [1, 2, 3, 4] },
  });
  const area = await owner<{ id: string; name: string; shortCode: string }>("/api/topology/areas", {
    method: "POST",
    body: { name: "Zona Contoh E2E", shortCode: "TSTM", ponPortId: pons[0]!.id },
  });
  const rk = await owner<{ id: string; code: string }>("/api/topology/rks", {
    method: "POST",
    body: { areaId: area.id, rkNo: 1, location: near(1), inputPowerDbm: -3.5 },
  });
  const odpsMade: { id: string; code: string }[] = [];
  for (let port = 1; port <= 8; port++) {
    odpsMade.push(await owner<{ id: string; code: string }>("/api/topology/odps", { method: "POST", body: { rkId: rk.id, rkPort: port, location: near(1 + port) } }));
  }
  const tree = await owner<{ rks: { ports: { portNo: number; odp: { id: string; code: string; ports: { id: string; portNo: number; usedBy?: unknown }[] } | null }[] }[] }>(`/api/topology/areas/${area.id}/tree`);
  const odps = tree.rks[0]!.ports
    .filter((p) => p.odp)
    .sort((a, b) => a.portNo - b.portNo)
    .map((p) => ({ id: p.odp!.id, code: p.odp!.code, portIds: [...p.odp!.ports].sort((a, b) => a.portNo - b.portNo).map((x) => x.id) }));

  // --- Referensi: paket, akun kas, stok ---
  const pkgs = await owner<{ id: string; name: string; price: number }[]>("/api/packages");
  const pkg15 = pkgs.find((p) => p.name === "15 Mbps") ?? pkgs[0]!;
  const accounts = await owner<{ id: string; name: string; type: string }[]>("/api/cashier/cash-accounts");
  const cashId = accounts.find((a) => a.type === "cash")!.id;
  const bankId = accounts.find((a) => a.type !== "cash")!.id;
  const kabel = await owner<{ id: string }>("/api/inventory/items", { method: "POST", body: { name: "Kabel Drop E2E", category: "Kabel", unit: "m", openingQty: 1000 } });
  const konektor = await owner<{ id: string }>("/api/inventory/items", { method: "POST", body: { name: "Konektor E2E", category: "Aksesori", unit: "pcs", openingQty: 100 } });

  // --- Router PPPoE untuk aksi dry-run & profil hotspot. Tanpa username/password: tidak pernah dihubungi. ---
  const router = await owner<{ id: string }>("/api/network/routers", {
    method: "POST",
    body: { name: "Router Contoh E2E", host: "192.0.2.1", apiTls: false, role: "pppoe_server" },
  });

  // --- Pengaturan perusahaan & cara bayar (data fiktif): dipakai pesan KONFIRMASI_BAYAR/ISOLIR dan halaman publik ---
  await owner("/api/settings/company", {
    method: "PUT",
    body: {
      name: "OMVI NET Contoh",
      bankInfo: "- BANK CONTOH: 0000 0000 0000 a/n Contoh Uji",
      phone: "021-0000-0000",
      adminWhatsapp: "0812-0000-0001",
    },
  });
  await owner("/api/settings/payment_instructions", {
    method: "PUT",
    body: { bankAccounts: [{ bank: "Bank Contoh", number: "0000 0000 0000", holder: "Contoh Uji" }], ewallets: [], note: "" },
  });

  // --- Password PPPoE bersama (keputusan #40a, mode bawaan "shared"): tanpa ini layanan aktif ditolak 409.
  // Nilai acak per run, tidak pernah ditulis ke berkas.
  await owner("/api/pppoe-shared/password", { method: "PUT", body: { password: `e2e${randomBytes(9).toString("hex")}` } });

  // --- Pelanggan fixture ---
  const customers: Record<string, CustomerFixture> = {};
  const cursor = { odp: 0, port: 0 };
  const nextPort = () => {
    const o = odps[cursor.odp]!;
    const id = o.portIds[cursor.port]!;
    cursor.port++;
    if (cursor.port >= o.portIds.length) {
      cursor.odp++;
      cursor.port = 0;
    }
    return id;
  };
  let phoneSeq = 0;
  async function makeCustomer(
    key: string,
    name: string,
    opts: { status: "active" | "isolated"; dueOffsetDays: number; odpPortId?: string; phone?: string },
  ): Promise<CustomerFixture> {
    phoneSeq++;
    const phone = opts.phone ?? `62812000${String(1000 + phoneSeq)}`;
    const odpPortId = opts.odpPortId ?? nextPort();
    const created = await owner<{ customer: { id: string; code: string; name: string }; subscription: { id: string; pppoeUsername: string } }>("/api/customers", {
      method: "POST",
      body: {
        name,
        phone,
        address: "Jl. Contoh Raya No. 1, Jakarta Pusat",
        location: near(phoneSeq),
        subscription: { packageId: pkg15.id, odpPortId, status: "active", psbDate: isoDay(-60), nextDueDate: isoDay(opts.dueOffsetDays) },
      },
    });
    if (opts.status === "isolated") {
      // Status isolir langsung di database: aksi isolir lewat router (dry-run) dipicu spec yang menguji alurnya
      await db.update(subscriptions).set({ status: "isolated", isolatedSince: isoDay(-10) }).where(eq(subscriptions.id, created.subscription.id));
    }
    const fx: CustomerFixture = {
      id: created.customer.id,
      code: created.customer.code,
      name: created.customer.name,
      phone,
      subscriptionId: created.subscription.id,
      pppoeUsername: created.subscription.pppoeUsername,
      odpPortId,
    };
    customers[key] = fx;
    return fx;
  }

  // Skenario kasir: pelanggan isolir lewat jatuh tempo
  await makeCustomer("kasirIsolated", "Pelanggan Contoh Isolir Kasir", { status: "isolated", dueOffsetDays: -12 });
  // Skenario penagihan: tiga pelanggan aktif lewat jatuh tempo (kandidat isolir) + satu belum jatuh tempo
  await makeCustomer("tunggak1", "Pelanggan Contoh Tunggak Satu", { status: "active", dueOffsetDays: -5 });
  await makeCustomer("tunggak2", "Pelanggan Contoh Tunggak Dua", { status: "active", dueOffsetDays: -4 });
  await makeCustomer("tunggak3", "Pelanggan Contoh Tunggak Tiga", { status: "active", dueOffsetDays: -3 });
  await makeCustomer("lancar", "Pelanggan Contoh Lancar", { status: "active", dueOffsetDays: 12 });
  // Skenario halaman publik, tiket, inbox
  await makeCustomer("publik", "Pelanggan Contoh Publik", { status: "active", dueOffsetDays: 6, phone: "6281200000301" });
  await makeCustomer("tiket", "Pelanggan Contoh Gangguan", { status: "active", dueOffsetDays: 15 });
  await makeCustomer("inbox", "Pelanggan Contoh Inbox", { status: "active", dueOffsetDays: 9, phone: "6281200000401" });
  // Skenario portal & gateway: ONU terdaftar di OLT (nomor ONU + SN) supaya "Ganti WiFi" bisa membuat aksi OLT dry-run
  await makeCustomer("portal", "Pelanggan Contoh Portal", { status: "active", dueOffsetDays: 8, phone: "6281200000501" });
  await makeCustomer("gateway", "Pelanggan Contoh Gateway", { status: "isolated", dueOffsetDays: -9, phone: "6281200000601" });

  // Skenario alarm NOC: lima pelanggan aktif di satu ODP khusus (ODP ke-7), tanpa PON supaya korelasi berhenti di tingkat ODP
  for (let i = 1; i <= ALARM_CUSTOMER_COUNT; i++) {
    await makeCustomer(`alarm${i}`, `Pelanggan Contoh Alarm ${i}`, { status: "active", dueOffsetDays: 20, odpPortId: odps[ALARM_ODP_INDEX]!.portIds[i - 1] });
  }

  const [model] = await db.select().from(ontModels).where(sql`${ontModels.prefix} = 'F609V3'`);
  const portal = customers.portal!;
  const [onu] = await db
    .insert(onuDevices)
    .values({ assetCode: "F609V3-E2E-001", modelId: model!.id, gponSn: "ZTEG00000001", status: "installed" })
    .returning();
  await db
    .update(subscriptions)
    .set({ onuDeviceId: onu!.id, ponPortId: pons[0]!.id, onuIndex: 5 })
    .where(eq(subscriptions.id, portal.subscriptionId));

  const fixtures: Fixtures = {
    today: isoDay(0),
    users,
    area,
    oltId: olt.id,
    ponPortIds: pons.map((p) => p.id),
    odps,
    packages: pkgs.map((p) => ({ id: p.id, name: p.name, price: p.price })),
    cashAccounts: { cashId, bankId },
    items: { kabel: kabel.id, konektor: konektor.id },
    routerId: router.id,
    customers,
  };
  writeFixtures(fixtures);
  return fixtures;
}

export function writeFixtures(f: Fixtures): void {
  mkdirSync(RUN_DIR, { recursive: true });
  writeFileSync(resolve(RUN_DIR, "fixtures.json"), JSON.stringify(f, null, 2));
}

export type { InprocClient };
