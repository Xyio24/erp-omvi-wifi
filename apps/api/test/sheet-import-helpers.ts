/**
 * Pembantu tes menu Impor Data: login owner, klien JSON dan multipart, serta berkas .xlsx sintetis per langkah
 * (dari fixture @omvi/sheet-import/testing; SEMUA isinya fiktif).
 */
import { customerWorkbooks, cashWorkbook, leadWorkbook, paymentWorkbook, stockWorkbook, woWorkbook, workbookToXlsx } from "@omvi/sheet-import/testing";
import type { Workbook } from "@omvi/sheet-import";
import { sql, staff, staffRoles } from "@omvi/db";
import { parseWorkbookBytes, SheetParseError } from "@omvi/sheet-import/parse";
import { app } from "../src/app";
import { db } from "../src/db";
import { webOrigins } from "../src/env";
import { createLoginAccount } from "../src/lib/accounts";
import { ParseFailure, type ParsedFile } from "../src/services/sheet-import/parse-host";
import type { StaffRole } from "../src/types";

export const ORIGIN = webOrigins[0]!;
/** Tanggal acuan fixture: dipakai sebagai `today` agar hasil tidak bergantung pada tanggal server. */
export const FIXTURE_TODAY = "2026-06-15";
const PASSWORD = "rahasia-uji-123";

// Respons JSON di tes cukup bertipe any
export const j = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

export interface ImportUser {
  email: string;
  cookie: string;
  call(path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }): Promise<Response>;
  upload(name: string, bytes: Uint8Array, headers?: Record<string, string>): Promise<Response>;
}

/** Buat akun + pegawai ber-role, lalu login (sesi login baru setiap pemanggilan). */
export async function makeImportUser(email: string, roles: StaffRole[]): Promise<ImportUser> {
  // Idempoten: akun sisa dari proses tes yang terhenti (tanpa truncate) dibuang dulu
  await db.execute(sql`delete from staff_roles where staff_id in (select s.id from staff s join "user" u on u.id = s.user_id where u.email = ${email})`);
  await db.execute(sql`delete from staff where user_id in (select id from "user" where email = ${email})`);
  await db.execute(sql`delete from "user" where email = ${email}`);
  const user = await createLoginAccount({ name: `Uji impor ${roles.join("+")}`, email, password: PASSWORD });
  const [row] = await db.insert(staff).values({ name: user.name, userId: user.id }).returning();
  if (roles.length) await db.insert(staffRoles).values(roles.map((role) => ({ staffId: row!.id, role })));
  return signIn(email);
}

/** Login ulang akun yang sudah ada: menghasilkan sesi login BARU (sesi impor terpisah). */
export async function signIn(email: string): Promise<ImportUser> {
  const res = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (res.status !== 200) throw new Error(`login gagal: ${res.status}`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return {
    email,
    cookie,
    call: async (path, init = {}) =>
      app.request(path, {
        method: init.method ?? "GET",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json", ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    upload: async (name, bytes, headers = {}) => {
      const form = new FormData();
      form.set("file", new File([bytes as unknown as ArrayBuffer], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      return app.request("/api/sheet-import/files", { method: "POST", headers: { cookie, origin: ORIGIN, ...headers }, body: form });
    },
  };
}

// ---------------------------------------------------------------------------
// Berkas sintetis per langkah

export interface FixtureFile {
  name: string;
  bytes: Uint8Array;
}

const file = (name: string, book: Workbook): FixtureFile => ({ name, bytes: workbookToXlsx(book) });

/** Berkas yang dibutuhkan satu langkah (nama berkas sengaja memuat penanda untuk memeriksa kebocoran di audit). */
export function stepFiles(step: string): FixtureFile[] {
  const base = customerWorkbooks();
  switch (step) {
    case "topology":
    case "customers":
      return [file("DAS-NAMA-BERKAS-UJI.xlsx", base.das), file("DATABASE-ALL-NAMA-BERKAS-UJI.xlsx", base.dbAll), ...(base.stock ? [file("STOCK-NAMA-BERKAS-UJI.xlsx", base.stock)] : [])];
    case "leads":
      return [file("DAS-NAMA-BERKAS-UJI.xlsx", leadWorkbook())];
    case "work-orders":
      return [file("DAS-NAMA-BERKAS-UJI.xlsx", woWorkbook())];
    case "payments": {
      const pay = paymentWorkbook();
      const active = base.dbAll.sheets.get("DB Pelanggan Active")!;
      return [file("DATABASE-ALL-NAMA-BERKAS-UJI.xlsx", { ...pay, sheets: new Map([...pay.sheets, ["DB Pelanggan Active", active]]) })];
    }
    case "cash":
      return [file("LOG-UANG-NAMA-BERKAS-UJI.xlsx", cashWorkbook())];
    case "stock":
      return [file("STOCK-NAMA-BERKAS-UJI.xlsx", stockWorkbook())];
    default:
      throw new Error(`langkah tidak dikenal: ${step}`);
  }
}

/** Ganti seluruh berkas sesi dengan berkas langkah ini (hapus sesi lama, unggah berkas baru). */
export async function loadStep(u: ImportUser, step: string): Promise<void> {
  await u.call("/api/sheet-import/session", { method: "DELETE" });
  for (const f of stepFiles(step)) {
    const res = await u.upload(f.name, f.bytes);
    if (res.status !== 201) throw new Error(`unggah ${f.name} gagal: ${res.status} ${await res.text()}`);
  }
}

/**
 * Nama OLT tujuan topologi fixture. Berkas tes lain meninggalkan OLT di database uji bersama; tanpa nama, langkah topologi
 * menolak ("ada lebih dari satu OLT"). Nama sendiri membuat OLT baru milik impor (dihapus lagi oleh cleanupImportedData).
 */
export const IMPORT_OLT_NAME = "OLT Impor Uji";

export const simulate = (u: ImportUser, step: string, extra: Record<string, unknown> = {}) =>
  u.call("/api/sheet-import/simulate", { method: "POST", body: { step, today: FIXTURE_TODAY, oltName: IMPORT_OLT_NAME, ...extra } });

export const apply = (u: ImportUser, body: Record<string, unknown>) => u.call("/api/sheet-import/apply", { method: "POST", body });

export const setLock = (u: ImportUser, applyEnabled: boolean) => u.call("/api/sheet-import/lock", { method: "PUT", body: { applyEnabled } });

/** Pembaca di proses tes (cepat), dengan pemetaan galat yang sama seperti proses anak (SheetParseError menjadi ParseFailure). */
export async function inProcessParser(name: string, bytes: Uint8Array): Promise<ParsedFile> {
  try {
    const parsed = await parseWorkbookBytes(name, bytes);
    return { workbook: parsed.workbook, cells: parsed.cells, sheetNames: parsed.sheetNames };
  } catch (e) {
    if (e instanceof SheetParseError) throw new ParseFailure(e.code, e.detail);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Pembersihan data impor
//
// Menghapus seluruh tabel (truncate) di database uji sangat lambat di mesin dengan disk HDD (menit), jadi berkas tes yang
// benar-benar menyimpan data impor menghapus HANYA baris yang dibuatnya. Baris itu dikenali dari id yang belum ada saat
// tes mulai (bukan dari created_at: pustaka impor mengisi created_at dengan tanggal di sheet, bukan waktu simpan).
// Urutan: anak dulu. Bila ada tabel yang terlewat, FK menolak DELETE dan tes gagal keras (bukan diam-diam meninggalkan sisa).

/** Tabel berkunci id yang ditulis langkah impor. */
const IMPORT_TABLES = [
  "work_orders",
  "items",
  "customers",
  "leads",
  "payments",
  "cash_transactions",
  "purchase_requests",
  "attachments",
  "onu_devices",
  "subscriptions",
  "odps",
  "rks",
  "areas",
  "pon_ports",
  "olts",
  "ont_models",
  "cash_categories",
  "cash_accounts",
  "packages",
] as const;

export interface ImportSnapshot {
  at: Date;
  counters: { key: string; value: number }[];
  ids: Record<string, string[]>;
}

export async function dbNow(): Promise<Date> {
  const r = await db.execute(sql`select now() as n`);
  return new Date(String((r.rows[0] as { n: Date | string }).n));
}

/** Keadaan sebelum tes: id tiap tabel impor, penghitung, dan waktu mulai (untuk audit). */
export async function snapshotImportState(): Promise<ImportSnapshot> {
  const ids: Record<string, string[]> = {};
  for (const t of IMPORT_TABLES) {
    ids[t] = (await db.execute(sql`select id from ${sql.raw(t)}`)).rows.map((r) => String((r as { id: string }).id));
  }
  const counters = (await db.execute(sql`select key, value from counters`)).rows as { key: string; value: number }[];
  return { at: await dbNow(), counters, ids };
}

// ---------------------------------------------------------------------------
// Bentrok dengan sisa berkas tes lain
//
// Database uji hanya dikosongkan sekali di awal (globalSetup), jadi berkas tes yang berjalan lebih dulu meninggalkan
// barisnya. customers.test.ts membuat area "TSTM" yang terhubung ke PON lain; fixture impor juga memakai area TSTM
// (PON 1.2.3), sehingga langkah topologi menolaknya ("area sudah terhubung ke PON lain") dan tidak ada yang bisa disimpan.

/** Singkatan area yang dipakai fixture impor. */
const FIXTURE_AREA_SHORT_CODE = "TSTM";
const PARKED_AREA_SHORT_CODE = "TSTM-DIPARKIR-IMPOR";

/**
 * Pindahkan area TSTM milik berkas tes lain ke singkatan sementara (barisnya tetap, hanya singkatannya) supaya fixture impor
 * mulai dari awal yang bersih. Panggil di beforeAll; kembalikan dengan unparkForeignFixtureArea di afterAll.
 */
export async function parkForeignFixtureArea(): Promise<void> {
  await db.execute(sql`
    update areas set short_code = ${PARKED_AREA_SHORT_CODE}
    where short_code = ${FIXTURE_AREA_SHORT_CODE}
      and not exists (select 1 from areas where short_code = ${PARKED_AREA_SHORT_CODE})`);
}

/** Kembalikan singkatan area yang diparkir. Panggil SETELAH cleanupImportedData (area TSTM milik impor sudah terhapus). */
export async function unparkForeignFixtureArea(): Promise<void> {
  await db.execute(sql`
    update areas set short_code = ${FIXTURE_AREA_SHORT_CODE}
    where short_code = ${PARKED_AREA_SHORT_CODE}
      and not exists (select 1 from areas where short_code = ${FIXTURE_AREA_SHORT_CODE})`);
}

export async function cleanupImportedData(snap: ImportSnapshot): Promise<void> {
  /** Subquery id baris baru: yang tidak ada di cuplikan awal. */
  const fresh = (table: (typeof IMPORT_TABLES)[number]) =>
    sql`(select id from ${sql.raw(table)} where id not in (select jsonb_array_elements_text(${JSON.stringify(snap.ids[table])}::jsonb)::uuid))`;
  const del = (table: (typeof IMPORT_TABLES)[number]) => sql`delete from ${sql.raw(table)} where id in ${fresh(table)}`;
  await db.transaction(async (tx) => {
    for (const q of [
      sql`delete from power_readings where work_order_id in ${fresh("work_orders")}`,
      sql`delete from work_order_events where work_order_id in ${fresh("work_orders")}`,
      sql`delete from work_order_assignees where work_order_id in ${fresh("work_orders")}`,
      sql`delete from stock_movements where item_id in ${fresh("items")} or customer_id in ${fresh("customers")}`,
      sql`delete from purchase_request_lines where item_id in ${fresh("items")}`,
      del("purchase_requests"),
      del("cash_transactions"),
      del("payments"),
      del("work_orders"),
      del("attachments"),
      del("onu_devices"),
      del("subscriptions"),
      del("customers"),
      del("leads"),
      sql`delete from odp_ports where odp_id in ${fresh("odps")}`,
      del("odps"),
      sql`delete from rk_ports where rk_id in ${fresh("rks")}`,
      del("rks"),
      del("areas"),
      del("pon_ports"),
      del("olts"),
      del("ont_models"),
      del("items"),
      del("cash_categories"),
      del("cash_accounts"),
      del("packages"),
      sql`delete from audit_logs where at >= ${snap.at}`,
      sql`delete from counters`,
    ]) {
      await tx.execute(q);
    }
    for (const c of snap.counters) await tx.execute(sql`insert into counters (key, value) values (${c.key}, ${c.value})`);
  });
}
