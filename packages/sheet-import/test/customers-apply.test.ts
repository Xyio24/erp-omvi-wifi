/**
 * Uji integrasi penulisan pelanggan ke PostgreSQL asli. Semua berjalan di transaksi yang
 * di-rollback, jadi database tidak berubah. Dilewati bila database tidak bisa dihubungi.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, count, createDb, createSecretBox, eq, inArray, seedDatabase, type Db, type DbOrTx } from "@omvi/db";
import {
  areas,
  attachments,
  auditLogs,
  customers,
  odpPorts,
  odps,
  onuDevices,
  ontModels,
  packages,
  ponPorts,
  powerReadings,
  subscriptions,
} from "@omvi/db/schema";
import { afterAll, describe, expect, it } from "vitest";
import { applyCustomers, applyCustomersTx } from "../src/customers/apply";
import { extractCustomers } from "../src/customers/extract";
import { MIGRATION_ACTOR } from "../src/db-helpers";
import { Issues } from "../src/issues";
import { applyTopologyTx } from "../src/topology/apply";
import { extractTopology } from "../src/topology/extract";
import { customerWorkbooks, ODP1, ODP3, TODAY, type CustomerFixtureOptions } from "../src/testing/customer-fixtures";
import { sheetTime, TEST_REFERENCE } from "../src/testing/fixtures";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const conn = process.env.DATABASE_URL ? createDb({ max: 2, applicationName: "omvi-migrate-test" }) : null;
const reachable = conn
  ? await conn.pool.query("select 1").then(
      () => true,
      () => false,
    )
  : false;
afterAll(() => conn?.pool.end());

class Rollback extends Error {}

async function inRollback(fn: (tx: DbOrTx) => Promise<void>) {
  await expect(
    conn!.db.transaction(async (tx) => {
      // Data referensi (paket, model ONT) diisi di transaksi yang sama: database CI hanya dimigrasi,
      // tidak di-seed. Idempoten, dan ikut di-rollback bersama data uji.
      await seedDatabase(tx as unknown as Db);
      await fn(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

const OLT = "OLT Uji Migrasi Pelanggan";
const CODES = ["123111", "123112", "123121", "123131", "123132"];
/** Kunci uji acak; password uji fiktif. */
const box = createSecretBox(randomBytes(32).toString("base64"));
const PASSWORD = "pppoe-uji-fiktif";

function plans(opts?: CustomerFixtureOptions) {
  const fx = customerWorkbooks(opts);
  const topoIssues = new Issues();
  const topology = extractTopology(fx.das, fx.dbAll, topoIssues, { reference: TEST_REFERENCE });
  expect(topoIssues.hasErrors).toBe(false);
  const issues = new Issues();
  const plan = extractCustomers(fx, issues, { today: TODAY, reference: TEST_REFERENCE });
  expect(issues.list.filter((i) => i.severity === "error")).toEqual([]);
  return { topology, plan, issues };
}

async function withTopology(tx: DbOrTx, topology: ReturnType<typeof plans>["topology"]) {
  await applyTopologyTx(tx, topology, { oltName: OLT, dryRun: false });
}

async function subscriptionOf(tx: DbOrTx, code: string) {
  const [row] = await tx
    .select({ sub: subscriptions, customer: customers, packageName: packages.name })
    .from(subscriptions)
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .innerJoin(packages, eq(packages.id, subscriptions.packageId))
    .where(eq(customers.code, code));
  return row!;
}

async function odpPortId(tx: DbOrTx, odpCode: string, portNo: number) {
  const [row] = await tx
    .select({ id: odpPorts.id })
    .from(odpPorts)
    .innerJoin(odps, eq(odps.id, odpPorts.odpId))
    .where(and(eq(odps.code, odpCode), eq(odpPorts.portNo, portNo)));
  return row!.id;
}

/** Pelanggan lain yang sudah ada di database (dibuat langsung, di luar sheet). */
async function insertOtherCustomer(tx: DbOrTx, code: string, sub: Partial<typeof subscriptions.$inferInsert>) {
  const [pkg] = await tx.select({ id: packages.id }).from(packages).limit(1);
  const [c] = await tx.insert(customers).values({ code, name: `Pelanggan Contoh ${code}` }).returning({ id: customers.id });
  await tx.insert(subscriptions).values({ customerId: c!.id, packageId: pkg!.id, status: "active", pppoeUsername: code, ...sub });
}

describe.skipIf(!reachable)("penulisan pelanggan ke database", () => {
  it("tanpa topologi di database: error per pelanggan, tidak ada yang disimpan walau --apply", async () => {
    // Tetap di dalam transaksi yang di-rollback: bila database ternyata sudah berisi topologi uji,
    // apply tidak terblokir dan TIDAK BOLEH ter-commit ke database DATABASE_URL.
    await inRollback(async (tx) => {
      const { plan, issues } = plans();
      const result = await applyCustomers(tx, plan, issues, { dryRun: false });
      expect(result.blocked).toBe(true);
      expect(result.dryRun).toBe(false);
      expect(issues.list).toContainEqual(
        expect.objectContaining({ severity: "error", at: "DB Pelanggan Active!I8", message: expect.stringMatching(/belum ada di database/) }),
      );
      const [left] = await tx.select({ n: count() }).from(customers).where(inArray(customers.code, CODES));
      expect(left!.n).toBe(0);
    });
  });

  it("WO belum divalidasi dengan PSB lampau disimpan sebagai layanan aktif; KTP jadi lampiran pelanggan", async () => {
    await inRollback(async (tx) => {
      const { topology, plan, issues } = plans({ wo: { "123132": { L: sheetTime("2026-06-01T00:00:00") } } });
      await withTopology(tx, topology);
      const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
      expect(result.blocked).toBe(false);
      expect(result.statuses).toEqual({ active: 2, isolated: 1, fasum: 2, pending_install: 0 });
      const wo = await subscriptionOf(tx, "123132");
      expect(wo.sub).toMatchObject({ status: "active", isFasum: false, psbDate: "2026-06-01", nextDueDate: "2026-07-01", isolatedSince: null });
      expect(wo.sub.activatedAt?.toISOString()).toBe("2026-05-31T17:00:00.000Z");

      const ktp = await tx
        .select({ ownerType: attachments.ownerType, ownerId: attachments.ownerId, kind: attachments.kind })
        .from(attachments)
        .where(eq(attachments.kind, "ktp"));
      const owner = await subscriptionOf(tx, "123112");
      expect(ktp).toEqual(expect.arrayContaining([{ ownerType: "customer", ownerId: owner.customer.id, kind: "ktp" }]));
      expect(ktp.filter((k) => k.ownerType !== "customer")).toEqual([]);
    });
  });

  it("dry-run menjalankan semuanya lalu rollback", async () => {
    await inRollback(async (tx) => {
      const { topology, plan, issues } = plans();
      await withTopology(tx, topology);
      const result = await applyCustomers(tx, plan, issues, { dryRun: true });
      expect(result).toMatchObject({ dryRun: true, blocked: false });
      expect(result.customers.created).toEqual(CODES);
      const [left] = await tx.select({ n: count() }).from(customers).where(inArray(customers.code, CODES));
      expect(left!.n).toBe(0);
    });
  });

  it("membuat pelanggan, layanan, ONU, foto & redaman; lalu idempoten dan bisa --update", async () => {
    await inRollback(async (tx) => {
      const { topology, plan, issues } = plans();
      await withTopology(tx, topology);
      const first = await applyCustomersTx(tx, plan, issues, { dryRun: false, encryptPppoePassword: () => box.encrypt(PASSWORD) });
      expect(first.blocked).toBe(false);
      expect(first.customers.created).toEqual(CODES);
      expect(first.subscriptions.created).toEqual(CODES);
      expect(first.onus.created).toEqual(["ZTEG00000001", "ZTEG00000002", "ZTEG00000003"]);
      expect(first.temporaryAssetCodes).toBe(2);
      expect(first.statuses).toEqual({ active: 1, isolated: 1, fasum: 2, pending_install: 1 });
      expect(first.pppoePasswords).toBe(5);
      expect(first.photos).toBe(5 * 5 + 2); // 1 foto rumah + 4 foto layanan per pelanggan, + 2 foto KTP dari form pemasangan
      expect(first.powerReadings).toBe(5 * 2); // TX & RX per layanan
      // Model modem WO tidak dikenal -> ONU tidak dibuat, dilaporkan
      expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "WO.Pasng Baru!R8", ref: "123132" }));
      // Fiberhome tidak dipakai: pilihan modemnya tidak dilaporkan walau tidak ada di tabel model ONT
      expect(issues.list.filter((i) => i.at === "Bank Name!C6")).toEqual([]);

      // Aktif: jatuh tempo = Expired, port ODP & PON dari topologi, ONU dengan kode aset MASTER
      const a = await subscriptionOf(tx, "123111");
      expect(a.customer).toMatchObject({ idStrategy: "legacy-odp-port", name: "Pelanggan Contoh 1", phone: "6281200000001", closingByLabel: "Sales" });
      expect(a.customer.location).toEqual({ lat: -6.1751, lng: 106.8271 });
      expect(a.packageName).toBe("30 Mbps");
      expect(a.sub).toMatchObject({
        status: "active",
        isFasum: false,
        pppoeUsername: "123111",
        onuIndex: 1,
        psbDate: "2026-01-15",
        nextDueDate: "2026-07-10",
        isolatedSince: null,
      });
      expect(a.sub.activatedAt?.toISOString()).toBe("2026-01-14T17:00:00.000Z");
      expect(a.sub.odpPortId).toBe(await odpPortId(tx, ODP1, 1));
      const [area] = await tx.select({ ponPortId: areas.ponPortId }).from(areas).where(eq(areas.shortCode, "TSTM"));
      expect(a.sub.ponPortId).toBe(area!.ponPortId);
      // Password PPPoE hanya tersimpan terenkripsi
      expect(a.sub.pppoePasswordEnc).not.toContain(PASSWORD);
      expect(box.decrypt(a.sub.pppoePasswordEnc!)).toBe(PASSWORD);

      const [onu] = await tx
        .select({ device: onuDevices, model: ontModels.name, lastNumber: ontModels.lastNumber })
        .from(onuDevices)
        .innerJoin(ontModels, eq(ontModels.id, onuDevices.modelId))
        .where(eq(onuDevices.id, a.sub.onuDeviceId!));
      expect(onu).toMatchObject({ model: "ZTE F670L - 5G", device: { assetCode: "F670L-001", gponSn: "ZTEG00000001", status: "installed", issuedAt: "2026-01-15" } });
      expect(onu!.lastNumber).toBeGreaterThanOrEqual(1);
      expect(onu!.device.superadminUserEnc).toBeNull();

      const readings = await tx
        .select({ kind: powerReadings.kind, value: powerReadings.valueDbm, source: powerReadings.source, portNo: powerReadings.portNo })
        .from(powerReadings)
        .where(and(eq(powerReadings.nodeType, "subscription"), eq(powerReadings.nodeId, a.sub.id)))
        .orderBy(powerReadings.kind);
      expect(readings).toEqual([
        { kind: "onu_rx", value: expect.closeTo(-19.5, 5), source: "migration", portNo: null },
        { kind: "onu_tx", value: expect.closeTo(2.1, 5), source: "migration", portNo: null },
      ]);
      const photoKinds = async (ownerType: string, ownerId: string) =>
        (await tx.select({ kind: attachments.kind }).from(attachments).where(and(eq(attachments.ownerType, ownerType), eq(attachments.ownerId, ownerId))))
          .map((r) => r.kind)
          .sort();
      expect(await photoKinds("customer", a.customer.id)).toEqual(["house"]);
      expect(await photoKinds("subscription", a.sub.id)).toEqual(["cable_route", "ont", "power_reading", "speedtest"]);

      // Isolir, FASUM, menunggu pemasangan
      const iso = await subscriptionOf(tx, "123112");
      expect(iso.packageName).toBe("100 Mbps");
      expect(iso.sub).toMatchObject({ status: "isolated", nextDueDate: "2026-06-15", isolatedSince: "2026-06-15" });
      expect(iso.customer.cashbackProgram).toBe("Cashback 3 bulan");
      const [tmp] = await tx.select({ assetCode: onuDevices.assetCode }).from(onuDevices).where(eq(onuDevices.id, iso.sub.onuDeviceId!));
      expect(tmp!.assetCode).toBe("MIG-ZTEG00000002");
      const fasum = await subscriptionOf(tx, "123121");
      expect(fasum.sub).toMatchObject({ status: "active", isFasum: true, nextDueDate: null, isolatedSince: null });
      const blank = await subscriptionOf(tx, "123131");
      expect(blank.sub).toMatchObject({ status: "active", isFasum: true, onuDeviceId: null });
      const wo = await subscriptionOf(tx, "123132");
      expect(wo.sub).toMatchObject({ status: "pending_install", isFasum: false, nextDueDate: null, activatedAt: null, psbDate: "2026-06-20", onuDeviceId: null });
      expect(wo.sub.odpPortId).toBe(await odpPortId(tx, ODP3, 2));

      // Audit: setiap perubahan tercatat atas nama migrasi, tanpa password
      const logs = await tx
        .select({ action: auditLogs.action, after: auditLogs.after })
        .from(auditLogs)
        .where(and(eq(auditLogs.actorLabel, MIGRATION_ACTOR), inArray(auditLogs.entityId, [a.customer.id, a.sub.id, a.sub.onuDeviceId!])));
      expect(logs.map((l) => l.action).sort()).toEqual(["customer.create", "onu.create", "subscription.create"]);
      expect(JSON.stringify(logs)).not.toContain(PASSWORD);
      expect(JSON.stringify(logs)).not.toContain(a.sub.pppoePasswordEnc!);
      expect(logs.find((l) => l.action === "subscription.create")!.after).toMatchObject({ hasPppoePassword: true });

      // Diulang tanpa --update: semua dilewati, tidak ada duplikat
      const again = plans();
      const second = await applyCustomersTx(tx, again.plan, again.issues, { dryRun: false });
      expect(second.customers.skipped).toEqual(CODES);
      expect(second.customers.created).toEqual([]);
      expect(second.subscriptions.created).toEqual([]);
      expect(second.photos + second.powerReadings).toBe(0);

      // Dengan --update: nilai sheet menimpa; password lama tetap bila tidak diberikan; foto & redaman tidak dobel
      const upd = plans({ active: { "123111": { F: "50 Mbps", B: "Pelanggan Contoh Satu", N: 2.3 } } });
      const third = await applyCustomersTx(tx, upd.plan, upd.issues, { dryRun: false, update: true });
      expect(third.blocked).toBe(false);
      expect(third.customers.updated).toEqual(CODES);
      expect(third.subscriptions.updated).toEqual(CODES);
      expect(third.onus.skipped).toEqual(["ZTEG00000001", "ZTEG00000002", "ZTEG00000003"]);
      expect(third.photos).toBe(0);
      const after = await subscriptionOf(tx, "123111");
      expect(after.packageName).toBe("50 Mbps");
      expect(after.customer.name).toBe("Pelanggan Contoh Satu");
      expect(after.sub.id).toBe(a.sub.id);
      expect(box.decrypt(after.sub.pppoePasswordEnc!)).toBe(PASSWORD);
      const tx2 = await tx
        .select({ kind: powerReadings.kind, value: powerReadings.valueDbm })
        .from(powerReadings)
        .where(and(eq(powerReadings.nodeType, "subscription"), eq(powerReadings.nodeId, a.sub.id), eq(powerReadings.kind, "onu_tx")));
      expect(tx2).toEqual([{ kind: "onu_tx", value: expect.closeTo(2.3, 5) }]);
      const [subs] = await tx
        .select({ n: count() })
        .from(subscriptions)
        .innerJoin(customers, eq(customers.id, subscriptions.customerId))
        .where(inArray(customers.code, CODES));
      expect(subs!.n).toBe(5);
    });
  });

  it("redaman sheet disimpan dengan sumber migration; --update melabeli ulang baris lama install tanpa WO, baris WO tidak disentuh (#102)", async () => {
    await inRollback(async (tx) => {
      const { topology, plan, issues } = plans();
      await withTopology(tx, topology);
      const first = await applyCustomersTx(tx, plan, issues, { dryRun: false });
      expect(first.relabeledReadings).toBe(0);
      const a = await subscriptionOf(tx, "123111");
      const where = and(eq(powerReadings.nodeType, "subscription"), eq(powerReadings.nodeId, a.sub.id));
      const sources = async () => (await tx.select({ kind: powerReadings.kind, source: powerReadings.source }).from(powerReadings).where(where).orderBy(powerReadings.kind, powerReadings.source));

      // Keadaan sebelum perbaikan: migrasi lama menyimpan redaman sheet sebagai "install"
      await tx.update(powerReadings).set({ source: "install" }).where(where);
      // Pengukuran instalasi sungguhan dari validasi WO (punya work_order_id) harus tetap "install"
      await tx.insert(powerReadings).values({ nodeType: "subscription", nodeId: a.sub.id, kind: "onu_rx", valueDbm: -21, source: "install", workOrderId: "00000000-0000-4000-8000-0000000000aa" });
      // Redaman hasil provisioning OLT tanpa WO (work_order_id null, waktu ukur bukan waktu sheet) juga tidak boleh dilabeli ulang
      await tx.insert(powerReadings).values({ nodeType: "subscription", nodeId: a.sub.id, kind: "onu_rx", valueDbm: -19, source: "install", workOrderId: null, measuredAt: new Date("2026-12-01T03:00:00Z") });
      expect(await sources()).toEqual([
        { kind: "onu_rx", source: "install" },
        { kind: "onu_rx", source: "install" },
        { kind: "onu_rx", source: "install" },
        { kind: "onu_tx", source: "install" },
      ]);

      const again = plans();
      const second = await applyCustomersTx(tx, again.plan, again.issues, { dryRun: false, update: true });
      expect(second.relabeledReadings).toBe(2); // TX & RX layanan 123111 saja
      expect(await sources()).toEqual([
        { kind: "onu_rx", source: "install" },
        { kind: "onu_rx", source: "install" },
        { kind: "onu_rx", source: "migration" },
        { kind: "onu_tx", source: "migration" },
      ]);
      // Diulang lagi: tidak ada yang tersisa untuk dilabeli ulang, tidak dobel
      const third = plans();
      expect((await applyCustomersTx(tx, third.plan, third.issues, { dryRun: false, update: true })).relabeledReadings).toBe(0);
      expect(await sources()).toHaveLength(4);
    });
  });

  describe("bentrok dengan isi database", () => {
    it("paket tidak ada di tabel paket -> error", async () => {
      await inRollback(async (tx) => {
        const { topology, plan, issues } = plans({ active: { "123111": { F: "200 Mbps" } } });
        await withTopology(tx, topology);
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(true);
        expect(issues.list).toContainEqual(expect.objectContaining({ severity: "error", at: "DB Pelanggan Active!F8", ref: "123111" }));
        expect(result.customers.created).not.toContain("123111");
      });
    });

    it("port ODP, slot ONU & SN sudah dipakai pelanggan lain -> error", async () => {
      await inRollback(async (tx) => {
        const { topology, plan, issues } = plans();
        await withTopology(tx, topology);
        const [area] = await tx.select({ ponPortId: areas.ponPortId }).from(areas).where(eq(areas.shortCode, "TSTM"));
        const [model] = await tx.select({ id: ontModels.id }).from(ontModels).limit(1);
        const [device] = await tx
          .insert(onuDevices)
          .values({ assetCode: "UJI-001", modelId: model!.id, gponSn: "ZTEG00000003", status: "installed" })
          .returning({ id: onuDevices.id });
        await insertOtherCustomer(tx, "999001", { odpPortId: await odpPortId(tx, ODP1, 1) });
        await insertOtherCustomer(tx, "999002", { ponPortId: area!.ponPortId, onuIndex: 2, onuDeviceId: device!.id });
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(true);
        const errors = issues.list.filter((i) => i.severity === "error");
        expect(errors).toEqual([
          expect.objectContaining({ at: "DB Pelanggan Active!J8", message: expect.stringMatching(/pelanggan 999001/) }),
          expect.objectContaining({ at: "DB Pelanggan Active!M9", message: expect.stringMatching(/pelanggan 999002/) }),
          expect.objectContaining({ at: "DB Pelanggan Active!L10", message: expect.stringMatching(/pelanggan 999002/) }),
        ]);
      });
    });

    it("kode ODP menunjuk PON berbeda dengan PON area di database -> error", async () => {
      await inRollback(async (tx) => {
        const { topology, plan, issues } = plans();
        await withTopology(tx, topology);
        const [area] = await tx.select({ id: areas.id, ponPortId: areas.ponPortId }).from(areas).where(eq(areas.shortCode, "TSTM"));
        const [pon] = await tx.select({ oltId: ponPorts.oltId }).from(ponPorts).where(eq(ponPorts.id, area!.ponPortId!));
        const [other] = await tx.insert(ponPorts).values({ oltId: pon!.oltId, shelf: 1, slot: 2, port: 4, code: "1.2.4" }).returning({ id: ponPorts.id });
        await tx.update(areas).set({ ponPortId: other!.id }).where(eq(areas.id, area!.id));
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(true);
        expect(issues.list).toContainEqual(
          expect.objectContaining({ severity: "error", at: "DB Pelanggan Active!I8", message: expect.stringMatching(/memakai PON 1\.2\.4/) }),
        );
      });
    });

    it("ODP ada tetapi port-nya tidak ada di database -> error", async () => {
      await inRollback(async (tx) => {
        const { topology, plan, issues } = plans();
        await withTopology(tx, topology);
        await tx.delete(odpPorts).where(eq(odpPorts.id, await odpPortId(tx, ODP3, 2)));
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(true);
        expect(issues.list.filter((i) => i.severity === "error")).toEqual([expect.objectContaining({ at: "WO.Pasng Baru!O8", ref: "123132" })]);
      });
    });

    it("counter kode aset dinaikkan pada model sesuai prefix kode aset, walau Versi Modem berbeda", async () => {
      await inRollback(async (tx) => {
        // Versi Modem F609 V3, sedangkan MASTER DB ONT mencatat SN ini dengan kode aset F670L-001
        const { topology, plan, issues } = plans({ active: { "123111": { K: "ZTE F609 - V3" } } });
        await withTopology(tx, topology);
        await tx.update(ontModels).set({ lastNumber: 0 }).where(inArray(ontModels.prefix, ["F609V3", "F670L"]));
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(false);
        const [onu] = await tx
          .select({ assetCode: onuDevices.assetCode, prefix: ontModels.prefix })
          .from(onuDevices)
          .innerJoin(ontModels, eq(ontModels.id, onuDevices.modelId))
          .where(eq(onuDevices.gponSn, "ZTEG00000001"));
        expect(onu).toEqual({ assetCode: "F670L-001", prefix: "F609V3" });
        const counters = await tx
          .select({ prefix: ontModels.prefix, lastNumber: ontModels.lastNumber })
          .from(ontModels)
          .where(inArray(ontModels.prefix, ["F609V3", "F670L"]))
          .orderBy(ontModels.prefix);
        expect(counters).toEqual([
          { prefix: "F609V3", lastNumber: 0 },
          { prefix: "F670L", lastNumber: 1 },
        ]);
      });
    });

    it("ONU stok dipasangkan; kode aset yang sudah dipakai diganti kode sementara", async () => {
      await inRollback(async (tx) => {
        const { topology, plan, issues } = plans();
        await withTopology(tx, topology);
        const [model] = await tx.select({ id: ontModels.id }).from(ontModels).where(eq(ontModels.prefix, "F609V3"));
        await tx.insert(onuDevices).values({ assetCode: "UJI-STOK-1", modelId: model!.id, gponSn: "ZTEG00000002", status: "stock" });
        await tx.insert(onuDevices).values({ assetCode: "F670L-001", modelId: model!.id, gponSn: "ZTEG0000000F", status: "stock" });
        const result = await applyCustomersTx(tx, plan, issues, { dryRun: false });
        expect(result.blocked).toBe(false);
        expect(result.onus.updated).toEqual(["ZTEG00000002"]);
        expect(result.onus.created).toEqual(["ZTEG00000001", "ZTEG00000003"]);
        const [reused] = await tx.select().from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000002"));
        expect(reused).toMatchObject({ assetCode: "UJI-STOK-1", status: "installed", issuedAt: "2026-01-15" });
        const [renamed] = await tx.select({ assetCode: onuDevices.assetCode }).from(onuDevices).where(eq(onuDevices.gponSn, "ZTEG00000001"));
        expect(renamed!.assetCode).toBe("MIG-ZTEG00000001");
        expect(issues.list).toContainEqual(expect.objectContaining({ severity: "warning", at: "DB Pelanggan Active!L8", message: expect.stringMatching(/F670L-001 sudah dipakai/) }));
      });
    });
  });
});
