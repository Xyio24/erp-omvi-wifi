/**
 * Pelanggan & layanan (menggantikan sheet "DB Pelanggan Active").
 *
 * Hak akses:
 * - Baca: admin, kasir, noc, teknisi, sales (owner & super_admin selalu boleh). Sales hanya membaca
 *   (tidak pernah menulis) dan tidak melihat tagihan, riwayat isolir, lampiran, maupun riwayat audit.
 * - Tulis: admin (owner & super_admin selalu boleh). ID manual hanya owner/super_admin.
 * - NIK hanya terlihat oleh owner/super_admin/admin/kasir; role lain menerima null (termasuk di riwayat audit).
 *   Aturan lengkap ada di @omvi/core (customer-access.ts) agar web & API sama.
 * - Password PPPoE dibuat sistem (unik per layanan), disimpan terenkripsi dan TIDAK pernah ada di
 *   payload daftar/profil (cukup hasPppoePassword). Hanya owner/super_admin/noc yang boleh membukanya
 *   lewat endpoint reveal (tercatat di audit, tidak di-cache).
 * - Tunda isolir per layanan (admin & kasir): job isolir otomatis (gelombang 3) melewati layanan yang
 *   ditunda; lihat shouldAutoIsolate di @omvi/core.
 *
 * ID pelanggan diterbitkan server lewat strategi aktif (Pengaturan "customer_id"), tidak pernah
 * berubah walau pelanggan pindah port, dan tidak pernah diterbitkan ulang (termasuk ID pelanggan berhenti).
 */
import {
  allowedStatusTransitions,
  BILLED_STATUSES,
  canViewAttachmentContent,
  canViewCustomerFinance,
  canViewNik,
  CUSTOMER_READ_ROLES,
  dueSoonUntil,
  escapeLikePattern,
  firstDueDate,
  generatePppoePassword,
  PPPOE_SHARED_REGENERATE_MESSAGE,
  perServicePasswordChangeAllowed,
  getCustomerIdStrategy,
  isAttachmentOwnerType,
  isIsolationDeferred,
  isValidManualCustomerId,
  isValidPppoeUsername,
  issueCustomerId,
  MANUAL_CUSTOMER_ID_STRATEGY,
  networkActionApplicability,
  networkActionForStatusChange,
  nextPppoeUsername,
  normalizeMsisdn,
  normalizeNik,
  onuInterfaceName,
  phoneSearchDigits,
  planActivation,
  planStatusChange,
  safeExternalUrl,
  SUBSCRIPTION_STATUSES,
  subscriptionDueState,
  todayLocal,
  validateIsolationDeferral,
  type DueState,
  type LatLng,
  type SubscriptionStatus,
} from "@omvi/core";
import { and, desc, eq, inArray, ne, or, sql, type DbOrTx, type SQL } from "@omvi/db";
import {
  attachments,
  auditLogs,
  cashAccounts,
  customers,
  isolationEvents,
  packages,
  payments,
  staff,
  subscriptions,
  user as userTable,
  workOrders,
} from "@omvi/db/schema";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { db } from "../db";
import { env } from "../env";
import { audit } from "../lib/audit";
import { pgError } from "../lib/errors";
import { createSecretBox, isSet } from "../lib/secrets";
import { latLngSchema, uuidParam, v } from "../lib/validate";
import { hasRole, requireRole } from "../middleware/auth";
import { enqueueNetworkAction } from "../services/network-actions";
import type { AuthedEnv, CurrentUser, StaffRole } from "../types";
import { getPppoeMode, passwordColumnsForActivation, sharedPasswordForNewSubscription } from "../services/pppoe-shared";
import { getSetting } from "./settings";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

const canRead = requireRole(...CUSTOMER_READ_ROLES);
const canWrite = requireRole("admin");

const isSuper = (u: CurrentUser) => u.roles.some((r) => r === "owner" || r === "super_admin");
/** NIK hanya untuk owner/super_admin/admin/kasir (aturan di @omvi/core). */
const canSeeNik = (u: CurrentUser) => canViewNik(u.roles);
/** Isi password PPPoE hanya untuk owner/super_admin/noc; membuat ulang password: admin ke atas. */
const canRevealPassword = requireRole("noc");
const canRegeneratePassword = requireRole("admin");
/** Tunda isolir: admin & kasir. */
const canDeferIsolation = requireRole("admin", "kasir");
/** Password manual (menimpa password buatan sistem) hanya owner/super_admin. */
const canSetPasswordManually = requireRole();

// ---------------------------------------------------------------------------
// Skema input
// ---------------------------------------------------------------------------

/** Teks opsional dari form: "" -> null, dengan batas panjang. */
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === "" ? null : s))
    .nullish();

const phoneInput = z
  .string()
  .trim()
  .max(40)
  .nullish()
  .transform((s, ctx) => {
    if (s === undefined) return undefined;
    if (s === null || s === "") return null;
    const msisdn = normalizeMsisdn(s);
    if (!msisdn) {
      ctx.addIssue({ code: "custom", message: "Nomor WhatsApp tidak valid (contoh: 0812-0000-0001)" });
      return z.NEVER;
    }
    return msisdn;
  });

const nikInput = z
  .string()
  .max(40)
  .nullish()
  .transform((s, ctx) => {
    if (s === undefined) return undefined;
    try {
      return normalizeNik(s);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
      return z.NEVER;
    }
  });

const pppoeUsernameInput = optText(64).refine(
  (s) => s === null || s === undefined || isValidPppoeUsername(s),
  "Username PPPoE hanya huruf, angka, titik, minus, garis bawah, @ (tanpa spasi)",
);

const pppoePassword = z
  .string()
  .min(4, "Password PPPoE minimal 4 karakter")
  .max(64, "Password PPPoE maksimal 64 karakter")
  .regex(/^[\x21-\x7E]+$/, "Password PPPoE hanya karakter ASCII tanpa spasi");

const customerFields = {
  name: z.string().trim().min(1, "Nama wajib diisi").max(120),
  phone: phoneInput,
  address: optText(500),
  location: latLngSchema.nullish(),
  locationRaw: optText(200),
  nik: nikInput,
  closingByStaffId: z.uuid().nullish(),
  closingByLabel: optText(60),
  cashbackProgram: optText(120),
  notes: optText(2000),
};

export const SubscriptionInput = z.object({
  packageId: z.uuid("Paket wajib dipilih"),
  odpPortId: z.uuid("Port ODP wajib dipilih"),
  /** Default menunggu pasang. Admin boleh langsung aktif (data pelanggan lama) dengan tanggal PSB & jatuh tempo. */
  status: z.enum(["pending_install", "active"]).default("pending_install"),
  isFasum: z.boolean().default(false),
  psbDate: z.iso.date().nullish(),
  nextDueDate: z.iso.date().nullish(),
  /** Default: ID pelanggan (layanan pertama) atau "<ID>-2", "<ID>-3" (layanan tambahan). */
  pppoeUsername: pppoeUsernameInput,
  pppoePassword: z.union([z.literal(""), pppoePassword]).nullish(),
});
export type SubscriptionInputT = z.infer<typeof SubscriptionInput>;

const CustomerCreate = z.object({
  ...customerFields,
  /** Hanya owner/super_admin. Tetap dicek tidak pernah dipakai. */
  manualCode: optText(32).refine(
    (s) => s === null || s === undefined || isValidManualCustomerId(s),
    "ID manual hanya huruf, angka, titik, minus, garis bawah (tanpa spasi), maksimal 32 karakter",
  ),
  subscription: SubscriptionInput,
});

const CustomerPatch = z
  .object(customerFields)
  .partial()
  .extend({ code: z.never("ID pelanggan tidak bisa diubah (dipakai sebagai username PPPoE & deskripsi ONU)").optional() });

const SubscriptionPatch = z
  .object({
    packageId: z.uuid().optional(),
    isFasum: z.boolean().optional(),
    status: z.enum(SUBSCRIPTION_STATUSES).optional(),
    /** Alasan perubahan status (wajib saat berhenti). */
    reason: optText(500),
    /** Hanya dipakai saat aktivasi (menunggu pasang -> aktif), saat fasum dimatikan, atau aktif kembali tanpa jatuh tempo. */
    psbDate: z.iso.date().nullish(),
    nextDueDate: z.iso.date().nullish(),
  })
  .refine((p) => p.packageId !== undefined || p.isFasum !== undefined || p.status !== undefined, "Tidak ada perubahan");

const MovePortInput = z.object({ odpPortId: z.uuid("Port ODP wajib dipilih"), reason: optText(500) });
const IsolationDeferralInput = z.object({
  until: z.iso.date("Tanggal tunda isolir tidak valid"),
  reason: z.string().trim().min(3, "Alasan tunda isolir wajib diisi").max(300),
});
const PppoePasswordInput = z.object({ password: pppoePassword.nullable() });

const ListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...SUBSCRIPTION_STATUSES, "none"]).optional(),
  areaId: z.uuid().optional(),
  odpId: z.uuid().optional(),
  fasum: z.enum(["0", "1"]).optional(),
  due: z.enum(["overdue", "soon"]).optional(),
  sort: z.enum(["code", "name", "createdAt", "nextDueDate", "status"]).default("createdAt"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

/** Lempar 400 dengan pesan dari aturan core (mis. transisi status tidak sah). */
function rule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

/** Versi async dari rule(); error database tetap diteruskan apa adanya ke errorHandler. */
async function ruleAsync<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HTTPException || pgError(e)) throw e;
    throw new HTTPException(400, { message: (e as Error).message });
  }
}

/** Nama interface ONU (gpon-onu_1/1/1:N) bila PON & nomor ONU sudah diketahui. */
function safeOnuInterface(ponCode: string | null, onuIndex: number | null): string | null {
  if (!ponCode || !onuIndex) return null;
  try {
    return onuInterfaceName(ponCode, onuIndex);
  } catch {
    return null;
  }
}

/** Buang kunci bernilai undefined (field yang tidak dikirim) sebelum UPDATE. */
function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, x]) => x !== undefined)) as Partial<T>;
}

type CustomerRow = typeof customers.$inferSelect;
type SubscriptionRow = typeof subscriptions.$inferSelect;

function customerPublic(row: CustomerRow, showNik: boolean) {
  return { ...row, nik: showNik ? row.nik : null };
}

export function subscriptionPublic({ pppoePasswordEnc, ...rest }: SubscriptionRow) {
  return { ...rest, hasPppoePassword: isSet(pppoePasswordEnc) };
}

/** Kolom tunda isolir yang dikosongkan saat layanan keluar dari status aktif atau tunda dibatalkan. */
export const CLEAR_DEFERRAL = {
  isolationDeferredUntil: null,
  isolationDeferReason: null,
  isolationDeferredBy: null,
  isolationDeferredAt: null,
} as const;

/** Riwayat audit untuk ditampilkan: buang kolom …Enc; NIK disembunyikan untuk role yang tidak berhak. */
function sanitizeAuditValue(value: unknown, showNik: boolean): unknown {
  if (Array.isArray(value)) return value.map((x) => sanitizeAuditValue(x, showNik));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !k.endsWith("Enc"))
        .map(([k, x]) => [k, k === "nik" && !showNik ? null : sanitizeAuditValue(x, showNik)]),
    );
  }
  return value;
}

export interface PortInfo extends Record<string, unknown> {
  odpPortId: string;
  portNo: number;
  odpId: string;
  odpCode: string;
  odpStatus: string;
  rkCode: string | null;
  areaId: string | null;
  areaName: string | null;
  ponPortId: string | null;
  usedBySubscriptionId: string | null;
}

export async function loadPort(tx: DbOrTx, odpPortId: string): Promise<PortInfo | null> {
  const { rows } = await tx.execute<PortInfo>(sql`
    select op.id as "odpPortId", op.port_no as "portNo", d.id as "odpId", d.code as "odpCode", d.status as "odpStatus",
           r.code as "rkCode", a.id as "areaId", a.name as "areaName", a.pon_port_id as "ponPortId",
           (select s.id from subscriptions s
             where s.odp_port_id = op.id and s.status <> 'terminated' limit 1) as "usedBySubscriptionId"
    from odp_ports op
    join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks r on r.id = rp.rk_id
    left join areas a on a.id = r.area_id
    where op.id = ${odpPortId}`);
  return rows[0] ?? null;
}

/** Port harus ada, ODP aktif, dan belum dipakai layanan yang masih hidup. */
export async function requireFreePort(tx: DbOrTx, odpPortId: string): Promise<PortInfo> {
  const port = await loadPort(tx, odpPortId);
  if (!port) throw new HTTPException(404, { message: "Port ODP tidak ditemukan" });
  if (port.odpStatus !== "active") throw new HTTPException(400, { message: `ODP ${port.odpCode} belum/tidak aktif` });
  if (port.usedBySubscriptionId) {
    throw new HTTPException(409, { message: `Port ${port.portNo} ${port.odpCode} sudah dipakai pelanggan lain` });
  }
  return port;
}

export async function requirePackage(tx: DbOrTx, packageId: string) {
  const [pkg] = await tx.select().from(packages).where(eq(packages.id, packageId));
  if (!pkg) throw new HTTPException(400, { message: "Paket tidak ditemukan" });
  if (!pkg.active) throw new HTTPException(400, { message: `Paket ${pkg.name} sudah tidak aktif` });
  return pkg;
}

async function requireStaff(tx: DbOrTx, staffId: string | null | undefined) {
  if (!staffId) return;
  const [row] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, staffId));
  if (!row) throw new HTTPException(400, { message: "Pegawai closing tidak ditemukan" });
}

/** ID yang pernah dipakai SIAPA PUN (termasuk pelanggan berhenti). Dibandingkan tanpa beda huruf besar/kecil. */
async function codeTaken(tx: DbOrTx, code: string): Promise<boolean> {
  const rows = await tx.select({ id: customers.id }).from(customers).where(sql`lower(${customers.code}) = lower(${code})`).limit(1);
  return rows.length > 0;
}

async function pppoeTaken(tx: DbOrTx, username: string, exceptSubscriptionId?: string): Promise<boolean> {
  const rows = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.pppoeUsername, username),
        ne(subscriptions.status, "terminated"),
        exceptSubscriptionId ? ne(subscriptions.id, exceptSubscriptionId) : undefined,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Terbitkan ID dari strategi aktif. Peringatan strategi selalu disertakan (juga saat bentrok). */
async function previewCode(tx: DbOrTx, port: PortInfo) {
  const { strategy: key } = await getSetting("customer_id");
  const ctx = { odpCode: port.odpCode, odpPort: port.portNo };
  const strategy = rule(() => getCustomerIdStrategy(key));
  rule(() => strategy.generate(ctx)); // validasi kode ODP/port (pesan 400 yang jelas)
  const result = await issueCustomerId(key, ctx, (id) => codeTaken(tx, id));
  const warnings = rule(() => strategy.warnings?.(ctx) ?? []);
  return { result, warnings };
}

export async function billingCycleDays(): Promise<number> {
  return (await getSetting("billing")).cycleDays;
}

/** Buat layanan (dipakai saat buat pelanggan & tambah layanan). Port harus sudah dicek kosong. */
export async function insertSubscription(
  c: Context<AuthedEnv>,
  tx: DbOrTx,
  opts: { customerId: string; customerCode: string; input: SubscriptionInputT; port: PortInfo; cycleDays: number },
) {
  const { input, port } = opts;
  await requirePackage(tx, input.packageId);

  let pppoeUsername = input.pppoeUsername ?? null;
  if (pppoeUsername) {
    if (await pppoeTaken(tx, pppoeUsername)) throw new HTTPException(409, { message: `Username PPPoE ${pppoeUsername} sudah dipakai` });
  } else {
    pppoeUsername = await ruleAsync(() => nextPppoeUsername(opts.customerCode, (u) => pppoeTaken(tx, u)));
  }

  const activation =
    input.status === "active"
      ? rule(() =>
          planActivation({
            today: todayLocal(),
            now: new Date(),
            isFasum: input.isFasum,
            psbDate: input.psbDate,
            nextDueDate: input.nextDueDate,
            cycleDays: opts.cycleDays,
          }),
        )
      : null;

  // Mode password bersama (keputusan #40a): semua layanan memakai password yang sama; tidak pernah dibuat acak diam-diam
  const shared = await sharedPasswordForNewSubscription(tx, { status: input.status, explicitPassword: input.pppoePassword });

  const [row] = await tx
    .insert(subscriptions)
    .values({
      customerId: opts.customerId,
      packageId: input.packageId,
      status: input.status,
      isFasum: input.isFasum,
      odpPortId: port.odpPortId,
      ponPortId: port.ponPortId,
      pppoeUsername,
      // Mode bersama: salinan password bersama (null bila belum diisi; hanya untuk layanan menunggu pasang).
      // Mode unik: password yang diketik, atau dibuat sistem (unik per layanan). Layanan yang langsung aktif belum
      // punya password ini di router/ONU, jadi ditandai perlu sinkron (pending_install diprovisioning nanti).
      pppoePasswordEnc: shared.mode === "shared" ? shared.enc : box.encrypt(input.pppoePassword || generatePppoePassword()),
      pppoePasswordRotatedAt: shared.mode === "shared" && !shared.enc ? null : new Date(),
      pppoeSyncPending: input.status !== "pending_install",
      psbDate: activation?.psbDate ?? null,
      activatedAt: activation?.activatedAt ?? null,
      nextDueDate: activation?.nextDueDate ?? null,
    })
    .returning();
  await audit(c, tx, {
    action: "subscription.create",
    entityType: "subscription",
    entityId: row!.id,
    after: { ...row, odpCode: port.odpCode, portNo: port.portNo },
  });
  return row!;
}

export type NewCustomerFields = Omit<typeof customers.$inferInsert, "id" | "code" | "idStrategy" | "createdAt" | "updatedAt">;

/**
 * Pelanggan baru + layanan pertama di dalam transaksi pemanggil (form pelanggan baru & konversi
 * lead -> WO PSB). Port dicek kosong, ID diterbitkan dari strategi aktif (atau `manualCode` yang
 * sudah diizinkan pemanggil), lalu dicatat di audit log.
 */
export async function createCustomerWithSubscription(
  c: Context<AuthedEnv>,
  tx: DbOrTx,
  opts: {
    customer: NewCustomerFields;
    subscription: SubscriptionInputT;
    manualCode?: string | null;
    cycleDays: number;
    /** Info tambahan di audit "customer.create" (mis. asal lead). */
    auditExtra?: Record<string, unknown>;
  },
) {
  const { customer: input, subscription: subInput, manualCode } = opts;
  const port = await requireFreePort(tx, subInput.odpPortId);
  await requireStaff(tx, input.closingByStaffId);

  let code: string;
  let idStrategy: string;
  let warnings: string[] = [];
  if (manualCode) {
    if (await codeTaken(tx, manualCode)) {
      throw new HTTPException(409, { message: `ID ${manualCode} sudah pernah dipakai (termasuk pelanggan yang sudah berhenti)` });
    }
    code = manualCode;
    idStrategy = MANUAL_CUSTOMER_ID_STRATEGY;
  } else {
    const preview = await previewCode(tx, port);
    if (!preview.result.ok) throw new HTTPException(409, { message: preview.result.message });
    code = preview.result.id;
    idStrategy = preview.result.strategy;
    warnings = preview.warnings;
  }

  const [customer] = await tx.insert(customers).values({ ...input, code, idStrategy }).returning();
  const sub = await insertSubscription(c, tx, { customerId: customer!.id, customerCode: code, input: subInput, port, cycleDays: opts.cycleDays });
  await audit(c, tx, {
    action: "customer.create",
    entityType: "customer",
    entityId: customer!.id,
    after: { ...customer, subscriptionId: sub.id, warnings, ...opts.auditExtra },
  });
  return { customer: customer!, subscription: sub, warnings, port };
}

const LATLNG = (col: string) =>
  sql.raw(`case when ${col} is null then null else json_build_object('lat', ST_Y(${col}), 'lng', ST_X(${col})) end`);

/** Layanan utama = layanan hidup paling awal (sama dengan pickMainSubscription di core & peta). */
const MAIN_SUBSCRIPTION = sql`
  left join lateral (
    select s.* from subscriptions s where s.customer_id = cu.id
    order by (s.status <> 'terminated') desc, s.created_at asc
    limit 1
  ) m on true
  left join packages p on p.id = m.package_id
  left join odp_ports op on op.id = m.odp_port_id
  left join odps d on d.id = op.odp_id
  left join rk_ports rp on rp.id = d.rk_port_id
  left join rks r on r.id = rp.rk_id
  left join areas a on a.id = r.area_id`;

const BILLED = sql.join(
  BILLED_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

const SORTS: Record<z.infer<typeof ListQuery>["sort"], SQL> = {
  code: sql`cu.code`,
  name: sql`lower(cu.name)`,
  createdAt: sql`cu.created_at`,
  nextDueDate: sql`m.next_due_date`,
  status: sql`m.status`,
};

interface ListRow {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address: string | null;
  hasLocation: boolean;
  createdAt: string;
  liveSubscriptionCount: number;
  main: {
    id: string;
    status: SubscriptionStatus;
    isFasum: boolean;
    nextDueDate: string | null;
    psbDate: string | null;
    isolationDeferredUntil: string | null;
    pppoeUsername: string;
    packageId: string | null;
    packageName: string | null;
    packagePrice: number | null;
    odpId: string | null;
    odpCode: string | null;
    odpPortNo: number | null;
    areaId: string | null;
    areaName: string | null;
  } | null;
}

interface SubscriptionDetail {
  id: string;
  status: SubscriptionStatus;
  isFasum: boolean;
  pppoeUsername: string;
  hasPppoePassword: boolean;
  /** null = password lama (belum dirotasi lewat sistem). */
  pppoePasswordRotatedAt: string | null;
  /** Password baru sudah di ERP tetapi belum dipasang di router/ONU. */
  pppoeSyncPending: boolean;
  psbDate: string | null;
  activatedAt: string | null;
  nextDueDate: string | null;
  isolatedSince: string | null;
  isolationDeferredUntil: string | null;
  isolationDeferReason: string | null;
  isolationDeferredByName: string | null;
  isolationDeferredAt: string | null;
  terminatedAt: string | null;
  terminationReason: string | null;
  createdAt: string;
  updatedAt: string;
  package: { id: string; name: string; speedMbps: number; price: number; mikrotikProfile: string } | null;
  topology: {
    areaId: string | null;
    areaName: string | null;
    areaShortCode: string | null;
    rkId: string | null;
    rkCode: string | null;
    odpId: string | null;
    odpCode: string | null;
    odpLocation: LatLng | null;
    odpPortId: string | null;
    portNo: number | null;
    ponPortId: string | null;
    ponCode: string | null;
    oltId: string | null;
    oltName: string | null;
    onuIndex: number | null;
  };
  onu: {
    id: string;
    assetCode: string;
    gponSn: string;
    status: string;
    modelName: string | null;
    hasSuperadminCredentials: boolean;
  } | null;
}

// ---------------------------------------------------------------------------
// Routes: /api/customers
// ---------------------------------------------------------------------------

export const customerRoutes = new Hono<AuthedEnv>()
  /** Daftar pelanggan + ringkasan layanan utama. */
  .get("/", canRead, v("query", ListQuery), async (c) => {
    const f = c.req.valid("query");
    const today = todayLocal();

    const conds: SQL[] = [];
    if (f.q) {
      const like = `%${escapeLikePattern(f.q)}%`;
      const digits = phoneSearchDigits(f.q);
      // name/address ILIKE memakai indeks trigram customers_name_trgm & customers_address_trgm
      conds.push(sql`(cu.name ilike ${like} or cu.address ilike ${like} or cu.code ilike ${like}
        ${digits ? sql`or cu.phone like ${`%${digits}%`}` : sql``}
        or exists (select 1 from subscriptions x where x.customer_id = cu.id and x.pppoe_username ilike ${like}))`);
    }
    if (f.status === "none") conds.push(sql`m.id is null`);
    else if (f.status) conds.push(sql`m.status = ${f.status}`);
    if (f.areaId) conds.push(sql`a.id = ${f.areaId}`);
    if (f.odpId) conds.push(sql`d.id = ${f.odpId}`);
    if (f.fasum) conds.push(sql`coalesce(m.is_fasum, false) = ${f.fasum === "1"}`);
    if (f.due === "overdue") {
      conds.push(sql`m.status in (${BILLED}) and not m.is_fasum and m.next_due_date <= ${today}::date`);
    } else if (f.due === "soon") {
      conds.push(
        sql`m.status in (${BILLED}) and not m.is_fasum and m.next_due_date > ${today}::date and m.next_due_date <= ${dueSoonUntil(today)}::date`,
      );
    }
    const where = conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
    const dir = f.dir === "desc" ? sql`desc` : sql`asc`;

    const [{ rows: countRows }, { rows }] = await Promise.all([
      db.execute<{ total: number }>(sql`select count(*)::int as total from customers cu ${MAIN_SUBSCRIPTION} ${where}`),
      db.execute<{ row: ListRow }>(sql`
        select json_build_object(
          'id', cu.id, 'code', cu.code, 'name', cu.name, 'phone', cu.phone, 'address', cu.address,
          'hasLocation', cu.location is not null, 'createdAt', cu.created_at,
          'liveSubscriptionCount',
            (select count(*)::int from subscriptions x where x.customer_id = cu.id and x.status <> 'terminated'),
          'main', case when m.id is null then null else json_build_object(
            'id', m.id, 'status', m.status, 'isFasum', m.is_fasum, 'nextDueDate', m.next_due_date, 'psbDate', m.psb_date,
            'isolationDeferredUntil', m.isolation_deferred_until,
            'pppoeUsername', m.pppoe_username, 'packageId', p.id, 'packageName', p.name, 'packagePrice', p.price,
            'odpId', d.id, 'odpCode', d.code, 'odpPortNo', op.port_no, 'areaId', a.id, 'areaName', a.name) end
        ) as row
        from customers cu ${MAIN_SUBSCRIPTION}
        ${where}
        order by ${SORTS[f.sort]} ${dir} nulls last, cu.code asc
        limit ${f.pageSize} offset ${(f.page - 1) * f.pageSize}`),
    ]);

    const items = rows.map(({ row }) => ({
      ...row,
      main: row.main
        ? {
            ...row.main,
            dueState: subscriptionDueState({ status: row.main.status, isFasum: row.main.isFasum, nextDueDate: row.main.nextDueDate, today }),
            isolationDeferred: row.main.status === "active" && isIsolationDeferred(row.main.isolationDeferredUntil, today),
          }
        : null,
    }));
    return c.json({ items, total: countRows[0]?.total ?? 0, page: f.page, pageSize: f.pageSize, today });
  })

  /** Pratinjau ID dari strategi aktif untuk port tertentu (form PSB). */
  .get("/code-preview", canWrite, v("query", z.object({ odpPortId: z.uuid("Port ODP tidak valid") })), async (c) => {
    const { odpPortId } = c.req.valid("query");
    const port = await loadPort(db, odpPortId);
    if (!port) throw new HTTPException(404, { message: "Port ODP tidak ditemukan" });
    const { result, warnings } = await previewCode(db, port);
    return c.json({
      code: result.id,
      strategy: result.strategy,
      collision: !result.ok,
      message: result.ok ? null : result.message,
      warnings,
      odpCode: port.odpCode,
      portNo: port.portNo,
      portFree: !port.usedBySubscriptionId,
      odpActive: port.odpStatus === "active",
    });
  })

  /** Profil 360°: data pelanggan, layanan + topologi, perangkat, tagihan, isolir, WO, lampiran, audit. */
  .get("/:id", canRead, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const showNik = canSeeNik(c.get("user"));
    const today = todayLocal();

    const [found] = await db
      .select({ customer: customers, closingByStaffName: staff.name })
      .from(customers)
      .leftJoin(staff, eq(staff.id, customers.closingByStaffId))
      .where(eq(customers.id, id));
    if (!found) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });

    const { rows: subRows } = await db.execute<{ sub: SubscriptionDetail }>(sql`
      select json_build_object(
        'id', s.id, 'status', s.status, 'isFasum', s.is_fasum, 'pppoeUsername', s.pppoe_username,
        'hasPppoePassword', coalesce(s.pppoe_password_enc, '') <> '',
        'pppoePasswordRotatedAt', s.pppoe_password_rotated_at, 'pppoeSyncPending', s.pppoe_sync_pending,
        'psbDate', s.psb_date, 'activatedAt', s.activated_at, 'nextDueDate', s.next_due_date,
        'isolationDeferredUntil', s.isolation_deferred_until, 'isolationDeferReason', s.isolation_defer_reason,
        'isolationDeferredByName', du.name, 'isolationDeferredAt', s.isolation_deferred_at,
        'isolatedSince', s.isolated_since, 'terminatedAt', s.terminated_at, 'terminationReason', s.termination_reason,
        'createdAt', s.created_at, 'updatedAt', s.updated_at,
        'package', case when p.id is null then null else json_build_object(
          'id', p.id, 'name', p.name, 'speedMbps', p.speed_mbps, 'price', p.price, 'mikrotikProfile', p.mikrotik_profile) end,
        'topology', json_build_object(
          'areaId', a.id, 'areaName', a.name, 'areaShortCode', a.short_code, 'rkId', r.id, 'rkCode', r.code,
          'odpId', d.id, 'odpCode', d.code, 'odpLocation', ${LATLNG("d.location")}, 'odpPortId', op.id, 'portNo', op.port_no,
          'ponPortId', coalesce(pp.id, apon.id), 'ponCode', coalesce(pp.code, apon.code),
          'oltId', o.id, 'oltName', o.name, 'onuIndex', s.onu_index),
        'onu', case when od.id is null then null else json_build_object(
          'id', od.id, 'assetCode', od.asset_code, 'gponSn', od.gpon_sn, 'status', od.status, 'modelName', om.name,
          'hasSuperadminCredentials', coalesce(od.superadmin_user_enc, od.superadmin_pass_enc) is not null) end
      ) as sub
      from subscriptions s
      left join packages p on p.id = s.package_id
      left join odp_ports op on op.id = s.odp_port_id
      left join odps d on d.id = op.odp_id
      left join rk_ports rp on rp.id = d.rk_port_id
      left join rks r on r.id = rp.rk_id
      left join areas a on a.id = r.area_id
      left join pon_ports pp on pp.id = s.pon_port_id
      left join pon_ports apon on apon.id = a.pon_port_id
      left join olts o on o.id = coalesce(pp.olt_id, apon.olt_id)
      left join onu_devices od on od.id = s.onu_device_id
      left join ont_models om on om.id = od.model_id
      left join "user" du on du.id = s.isolation_deferred_by
      where s.customer_id = ${id}
      order by (s.status <> 'terminated') desc, s.created_at asc`);
    const subs = subRows.map(({ sub }, i) => ({
      ...sub,
      isMain: i === 0,
      dueState: subscriptionDueState({ status: sub.status, isFasum: sub.isFasum, nextDueDate: sub.nextDueDate, today }) as DueState,
      allowedTransitions: allowedStatusTransitions(sub.status),
      isolationDeferred: sub.status === "active" && isIsolationDeferred(sub.isolationDeferredUntil, today),
      onuInterface: safeOnuInterface(sub.topology.ponCode, sub.topology.onuIndex),
    }));
    const subIds = subs.map((s) => s.id);

    const [paymentRows, [paymentSummary], isolationRows, woRows, attachmentRows, auditRows] = await Promise.all([
      db
        .select({
          id: payments.id,
          code: payments.code,
          subscriptionId: payments.subscriptionId,
          amount: payments.amount,
          method: payments.method,
          cashAccountName: cashAccounts.name,
          paidAt: payments.paidAt,
          proofDate: payments.proofDate,
          periodStart: payments.periodStart,
          periodEnd: payments.periodEnd,
          periods: payments.periods,
          source: payments.source,
          cashierName: sql<string | null>`coalesce(${staff.name}, ${payments.cashierLabel})`,
          notes: payments.notes,
          voidedAt: payments.voidedAt,
          voidReason: payments.voidReason,
        })
        .from(payments)
        .leftJoin(staff, eq(staff.id, payments.cashierStaffId))
        .leftJoin(cashAccounts, eq(cashAccounts.id, payments.cashAccountId))
        .where(eq(payments.customerId, id))
        .orderBy(desc(payments.paidAt))
        .limit(50),
      db
        .select({
          count: sql<number>`count(*)::int`,
          totalAmount: sql<number>`coalesce(sum(${payments.amount}), 0)::float8`,
          lastPaidAt: sql<Date | null>`max(${payments.paidAt})`.mapWith(payments.paidAt),
        })
        .from(payments)
        .where(and(eq(payments.customerId, id), sql`${payments.voidedAt} is null`)),
      subIds.length
        ? db
            .select({
              id: isolationEvents.id,
              subscriptionId: isolationEvents.subscriptionId,
              action: isolationEvents.action,
              reason: isolationEvents.reason,
              result: isolationEvents.result,
              detail: isolationEvents.detail,
              actorName: userTable.name,
              executedAt: isolationEvents.executedAt,
            })
            .from(isolationEvents)
            .leftJoin(userTable, eq(userTable.id, isolationEvents.actorUserId))
            .where(inArray(isolationEvents.subscriptionId, subIds))
            .orderBy(desc(isolationEvents.executedAt))
            .limit(100)
        : [],
      db
        .select({
          id: workOrders.id,
          code: workOrders.code,
          type: workOrders.type,
          status: workOrders.status,
          title: workOrders.title,
          subscriptionId: workOrders.subscriptionId,
          scheduledDate: workOrders.scheduledDate,
          createdAt: workOrders.createdAt,
          closedAt: workOrders.closedAt,
        })
        .from(workOrders)
        .where(subIds.length ? or(eq(workOrders.customerId, id), inArray(workOrders.subscriptionId, subIds)) : eq(workOrders.customerId, id))
        .orderBy(desc(workOrders.createdAt))
        .limit(50),
      db
        .select({
          id: attachments.id,
          ownerType: attachments.ownerType,
          ownerId: attachments.ownerId,
          kind: attachments.kind,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
          externalUrl: attachments.externalUrl,
          hasFile: sql<boolean>`${attachments.storageKey} is not null`,
          createdAt: attachments.createdAt,
        })
        .from(attachments)
        .where(
          or(
            and(eq(attachments.ownerType, "customer"), eq(attachments.ownerId, id)),
            subIds.length ? and(eq(attachments.ownerType, "subscription"), inArray(attachments.ownerId, subIds)) : undefined,
          ),
        )
        .orderBy(desc(attachments.createdAt))
        .limit(100),
      db
        .select({
          id: auditLogs.id,
          at: auditLogs.at,
          actorLabel: auditLogs.actorLabel,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          before: auditLogs.before,
          after: auditLogs.after,
        })
        .from(auditLogs)
        .where(
          or(
            and(eq(auditLogs.entityType, "customer"), eq(auditLogs.entityId, id)),
            subIds.length ? and(eq(auditLogs.entityType, "subscription"), inArray(auditLogs.entityId, subIds)) : undefined,
          ),
        )
        .orderBy(desc(auditLogs.at), desc(auditLogs.id))
        .limit(100),
    ]);

    // Sales boleh membaca profil, tetapi tidak tagihan, riwayat isolir, lampiran, dan riwayat audit.
    const full = canViewCustomerFinance(c.get("user").roles);
    return c.json({
      customer: { ...customerPublic(found.customer, showNik), closingByStaffName: found.closingByStaffName },
      subscriptions: subs,
      restricted: !full,
      payments: full ? paymentRows : [],
      paymentSummary: full ? (paymentSummary ?? { count: 0, totalAmount: 0, lastPaidAt: null }) : { count: 0, totalAmount: 0, lastPaidAt: null },
      isolationEvents: full ? isolationRows : [],
      workOrders: woRows,
      // Link isi lampiran sensitif (mis. KTP) hanya untuk role yang boleh membukanya (aturan @omvi/core
      // per jenis pemilik: pelanggan atau layanan).
      attachments: full
        ? attachmentRows.map((a) => ({
            ...a,
            externalUrl:
              isAttachmentOwnerType(a.ownerType) && canViewAttachmentContent(c.get("user").roles, a.ownerType, a.kind)
                ? safeExternalUrl(a.externalUrl)
                : null,
          }))
        : [],
      audit: full
        ? auditRows.map((r) => ({
            ...r,
            before: sanitizeAuditValue(r.before, showNik),
            after: sanitizeAuditValue(r.after, showNik),
          }))
        : [],
      today,
    });
  })

  /** Pelanggan baru + layanan pertama dalam satu transaksi. ID diterbitkan server. */
  .post("/", canWrite, v("json", CustomerCreate), async (c) => {
    const { subscription: subInput, manualCode, ...input } = c.req.valid("json");
    const user = c.get("user");
    if (manualCode && !isSuper(user)) {
      throw new HTTPException(403, { message: "Hanya owner/super admin yang boleh mengisi ID pelanggan manual" });
    }
    const cycleDays = await billingCycleDays();

    const created = await db.transaction((tx) =>
      createCustomerWithSubscription(c, tx, { customer: input, subscription: subInput, manualCode, cycleDays }),
    );

    return c.json(
      {
        customer: customerPublic(created.customer, canSeeNik(user)),
        subscription: subscriptionPublic(created.subscription),
        warnings: created.warnings,
      },
      201,
    );
  })

  /** Ubah data pelanggan. ID (code) tidak bisa diubah. */
  .patch("/:id", canWrite, v("param", uuidParam), v("json", CustomerPatch), async (c) => {
    const { id } = c.req.valid("param");
    const { code: _immutable, ...body } = c.req.valid("json");
    const input = definedOnly(body);
    const row = await db.transaction(async (tx) => {
      const [before] = await tx.select().from(customers).where(eq(customers.id, id));
      if (!before) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
      if (!Object.keys(input).length) return before;
      await requireStaff(tx, input.closingByStaffId);
      const [updated] = await tx.update(customers).set(input).where(eq(customers.id, id)).returning();
      await audit(c, tx, { action: "customer.update", entityType: "customer", entityId: id, before, after: updated });
      return updated!;
    });
    return c.json(customerPublic(row, canSeeNik(c.get("user"))));
  })

  /** Layanan tambahan untuk pelanggan yang sama (port lain). ID pelanggan tidak berubah. */
  .post("/:id/subscriptions", canWrite, v("param", uuidParam), v("json", SubscriptionInput), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const cycleDays = await billingCycleDays();
    const row = await db.transaction(async (tx) => {
      const [customer] = await tx.select({ id: customers.id, code: customers.code }).from(customers).where(eq(customers.id, id));
      if (!customer) throw new HTTPException(404, { message: "Pelanggan tidak ditemukan" });
      const port = await requireFreePort(tx, input.odpPortId);
      return insertSubscription(c, tx, { customerId: id, customerCode: customer.code, input, port, cycleDays });
    });
    return c.json(subscriptionPublic(row), 201);
  });

// ---------------------------------------------------------------------------
// Routes: /api/subscriptions
// ---------------------------------------------------------------------------

async function loadSubscriptionForUpdate(tx: DbOrTx, id: string): Promise<SubscriptionRow> {
  const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
  if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  return row;
}

export const subscriptionRoutes = new Hono<AuthedEnv>()
  /** Ganti paket, fasum, atau status (mengikuti aturan transisi di core). */
  .patch("/:id", canWrite, v("param", uuidParam), v("json", SubscriptionPatch), async (c) => {
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const user = c.get("user");
    const cycleDays = await billingCycleDays();
    const today = todayLocal();
    const now = new Date();

    const result = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      const changes: Partial<typeof subscriptions.$inferInsert> = {};

      if (before.status === "terminated" && (input.packageId !== undefined || input.isFasum !== undefined)) {
        throw new HTTPException(409, { message: "Layanan sudah berhenti; data layanan tidak bisa diubah lagi" });
      }
      if (input.packageId !== undefined && input.packageId !== before.packageId) {
        await requirePackage(tx, input.packageId);
        changes.packageId = input.packageId;
      }
      const isFasum = input.isFasum ?? before.isFasum;
      if (input.isFasum !== undefined && input.isFasum !== before.isFasum) {
        changes.isFasum = input.isFasum;
        if (input.isFasum) changes.nextDueDate = null; // fasum tidak punya jatuh tempo
        else if (BILLED_STATUSES.includes(before.status)) {
          changes.nextDueDate = input.nextDueDate ?? firstDueDate(today, cycleDays);
        } // status belum ditagih (mis. ditangguhkan): jatuh tempo diisi saat aktif kembali (planStatusChange)
      }

      if (input.status !== undefined && input.status !== before.status) {
        const plan = rule(() =>
          planStatusChange({
            from: before.status,
            to: input.status!,
            today,
            now,
            isFasum,
            // Jatuh tempo setelah perubahan fasum di atas (fasum dimatikan saat ditangguhkan = masih kosong)
            nextDueDate: changes.nextDueDate !== undefined ? changes.nextDueDate : before.nextDueDate,
            reason: input.reason,
            activation: { psbDate: input.psbDate, nextDueDate: input.nextDueDate, cycleDays },
          }),
        );
        Object.assign(changes, { status: plan.status, ...plan.changes });
        // Aktivasi manual: mode password bersama wajib terisi dan menjadi password layanan (409 bila belum diisi)
        if (before.status === "pending_install" && plan.status === "active") {
          Object.assign(changes, await passwordColumnsForActivation(tx, before));
        }
      }
      // Tunda isolir hanya bermakna untuk layanan aktif: berlaku habis begitu status berubah atau menjadi fasum.
      if (before.isolationDeferredUntil && ((changes.status && changes.status !== "active") || changes.isFasum === true)) {
        Object.assign(changes, CLEAR_DEFERRAL);
      }

      if (!Object.keys(changes).length) return { row: before, packageChanged: false, routerAction: null };
      const [updated] = await tx.update(subscriptions).set(changes).where(eq(subscriptions.id, id)).returning();
      await audit(c, tx, {
        action: changes.status ? "subscription.status" : "subscription.update",
        entityType: "subscription",
        entityId: id,
        before,
        after: { ...updated, reason: input.reason ?? null },
      });
      const routerAction = changes.status ? networkActionForStatusChange(before.status, changes.status) : null;
      return { row: updated!, packageChanged: changes.packageId !== undefined, routerAction };
    });
    // Setelah commit (worker membaca status terbaru dan melewati job basi):
    // - status diubah manual: isolir/buka isolir/nonaktifkan/sinkron secret di MikroTik (keputusan owner;
    //   dry-run sampai mode live diaktifkan). Worker mencatat isolir/buka isolir ke riwayat isolir.
    // - ganti paket: profil PPP secret ikut disinkronkan (layanan isolir tetap memakai profil isolir).
    if (result.routerAction && networkActionApplicability(result.routerAction, result.row.status).ok) {
      await enqueueNetworkAction({ action: result.routerAction, subscriptionId: id, reason: "manual", actorUserId: user.id });
    } else if (result.packageChanged && networkActionApplicability("sync_secret", result.row.status).ok) {
      await enqueueNetworkAction({ action: "sync_secret", subscriptionId: id, reason: "manual", actorUserId: user.id });
    }
    return c.json(subscriptionPublic(result.row));
  })

  /**
   * Pindah ke port ODP lain yang kosong. ID pelanggan & username PPPoE tetap, jadi secret MikroTik
   * tidak berubah. Relokasi ke router/area lain (modul work order) wajib memanggil sync_secret,
   * lihat services/network-actions.ts.
   */
  .post("/:id/move-port", canWrite, v("param", uuidParam), v("json", MovePortInput), async (c) => {
    const { id } = c.req.valid("param");
    const { odpPortId, reason } = c.req.valid("json");
    const result = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      if (before.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti; tidak bisa dipindah" });
      if (before.odpPortId === odpPortId) throw new HTTPException(400, { message: "Layanan sudah berada di port ini" });
      const from = before.odpPortId ? await loadPort(tx, before.odpPortId) : null;
      const to = await requireFreePort(tx, odpPortId);

      const warnings: string[] = [];
      const ponChanged = to.ponPortId !== before.ponPortId;
      const changes = { odpPortId: to.odpPortId, ponPortId: to.ponPortId, onuIndex: ponChanged ? null : before.onuIndex };
      if (ponChanged && before.onuIndex !== null) {
        warnings.push("Pindah ke PON lain: nomor ONU dikosongkan, daftarkan ulang ONU di OLT.");
      }
      const [updated] = await tx.update(subscriptions).set(changes).where(eq(subscriptions.id, id)).returning();
      await audit(c, tx, {
        action: "subscription.move_port",
        entityType: "subscription",
        entityId: id,
        before: { odpPortId: before.odpPortId, odpCode: from?.odpCode ?? null, portNo: from?.portNo ?? null, ponPortId: before.ponPortId, onuIndex: before.onuIndex },
        after: { ...changes, odpCode: to.odpCode, portNo: to.portNo, reason: reason ?? null },
      });
      return { row: updated!, warnings };
    });
    return c.json({ ...subscriptionPublic(result.row), warnings: result.warnings });
  })

  /**
   * Set password PPPoE manual (menimpa password buatan sistem) - hanya owner/super_admin. Admin memakai
   * "buat ulang password". Disimpan terenkripsi, tidak pernah dikirim balik. null = kembali ke password lama.
   */
  .put("/:id/pppoe-password", canSetPasswordManually, v("param", uuidParam), v("json", PppoePasswordInput), async (c) => {
    const { id } = c.req.valid("param");
    const { password } = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      if (before.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti" });
      const [updated] = await tx
        .update(subscriptions)
        .set({
          pppoePasswordEnc: password ? box.encrypt(password) : null,
          pppoePasswordRotatedAt: password ? new Date() : null,
          pppoeSyncPending: password ? before.status !== "pending_install" : false,
        })
        .where(eq(subscriptions.id, id))
        .returning();
      await audit(c, tx, {
        action: "subscription.pppoe_password",
        entityType: "subscription",
        entityId: id,
        before: { hasPppoePassword: isSet(before.pppoePasswordEnc) },
        after: { hasPppoePassword: Boolean(password), pppoeUsername: before.pppoeUsername, pppoeSyncPending: updated!.pppoeSyncPending },
      });
      return updated!;
    });
    // Password TIDAK otomatis didorong ke router: ONU pelanggan masih memakai password lama, sehingga
    // mendorongnya sendirian memutus PPPoE. Penyelarasan router + ONU dilakukan sengaja lewat aksi jaringan
    // "Sinkron secret" (opsi ganti password) saat ONU ikut diperbarui; flag pppoeSyncPending menandainya.
    return c.json(passwordState(row));
  })

  /**
   * Buat ulang password PPPoE (admin ke atas): sistem membuat password acak baru, menyimpannya
   * terenkripsi, dan menandai layanan perlu diperbarui di router/ONU (pppoeSyncPending). Nilainya TIDAK
   * dikembalikan; owner/super_admin/noc membukanya lewat endpoint reveal.
   */
  .post("/:id/pppoe-password/regenerate", canRegeneratePassword, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const row = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      // Mode password bersama (#40a): tidak ada password per layanan yang dibuat ulang
      if (!perServicePasswordChangeAllowed(await getPppoeMode(tx))) throw new HTTPException(409, { message: PPPOE_SHARED_REGENERATE_MESSAGE });
      if (before.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti" });
      const [updated] = await tx
        .update(subscriptions)
        .set({
          pppoePasswordEnc: box.encrypt(generatePppoePassword()),
          pppoePasswordRotatedAt: new Date(),
          // Layanan yang belum dipasang (pending_install) menerima password ini saat provisioning pertama.
          pppoeSyncPending: before.status !== "pending_install",
        })
        .where(eq(subscriptions.id, id))
        .returning();
      await audit(c, tx, {
        action: "subscription.pppoe_password_regenerate",
        entityType: "subscription",
        entityId: id,
        before: { hasPppoePassword: isSet(before.pppoePasswordEnc), pppoeSyncPending: before.pppoeSyncPending },
        after: { hasPppoePassword: true, pppoeUsername: before.pppoeUsername, pppoeSyncPending: updated!.pppoeSyncPending },
      });
      return updated!;
    });
    // Password TIDAK otomatis didorong ke router: ONU pelanggan masih memakai password lama, sehingga
    // mendorongnya sendirian memutus PPPoE. Penyelarasan router + ONU dilakukan sengaja lewat aksi jaringan
    // "Sinkron secret" (opsi ganti password) saat ONU ikut diperbarui; flag pppoeSyncPending menandainya.
    return c.json(passwordState(row));
  })

  /**
   * Buka password PPPoE (owner/super_admin/noc). POST + Cache-Control: no-store supaya tidak tersimpan di
   * cache/riwayat browser. Pencatatan audit "reveal_pppoe_password" ada di transaksi yang sama dan terjadi
   * SEBELUM nilai didekripsi: tanpa catatan audit, password tidak pernah keluar.
   */
  .post("/:id/pppoe-password/reveal", canRevealPassword, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const password = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id));
      if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
      if (row.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti" });
      if (!row.pppoePasswordEnc) {
        throw new HTTPException(404, {
          message:
            (await getPppoeMode(tx)) === "shared"
              ? "Layanan ini belum punya password PPPoE tersimpan di ERP. Isi password bersama di Pengaturan > Password PPPoE; layanan lama perlu disetel owner/super admin"
              : "Layanan ini belum punya password buatan sistem (password lama belum dirotasi)",
        });
      }
      await audit(c, tx, {
        action: "reveal_pppoe_password",
        entityType: "subscription",
        entityId: id,
        after: { pppoeUsername: row.pppoeUsername },
      });
      return box.decrypt(row.pppoePasswordEnc);
    });
    c.header("Cache-Control", "no-store, private");
    c.header("Pragma", "no-cache");
    return c.json({ password });
  })

  /** Tunda isolir sampai tanggal tertentu (admin & kasir): pelanggan yang minta bayar telat. Hanya layanan aktif non-fasum. */
  .put("/:id/isolation-deferral", canDeferIsolation, v("param", uuidParam), v("json", IsolationDeferralInput), async (c) => {
    const { id } = c.req.valid("param");
    const { until, reason } = c.req.valid("json");
    const user = c.get("user");
    const today = todayLocal();
    const problem = validateIsolationDeferral(until, today);
    if (problem) throw new HTTPException(400, { message: problem });
    const row = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      if (before.status !== "active") {
        throw new HTTPException(409, { message: "Tunda isolir hanya untuk layanan yang sedang aktif" });
      }
      if (before.isFasum) throw new HTTPException(409, { message: "Layanan fasum tidak pernah diisolir" });
      const [updated] = await tx
        .update(subscriptions)
        .set({ isolationDeferredUntil: until, isolationDeferReason: reason, isolationDeferredBy: user.id, isolationDeferredAt: new Date() })
        .where(eq(subscriptions.id, id))
        .returning();
      await audit(c, tx, {
        action: "subscription.isolation_defer",
        entityType: "subscription",
        entityId: id,
        before: { isolationDeferredUntil: before.isolationDeferredUntil, isolationDeferReason: before.isolationDeferReason },
        after: { isolationDeferredUntil: until, isolationDeferReason: reason },
      });
      return updated!;
    });
    return c.json(subscriptionPublic(row));
  })

  /** Batalkan tunda isolir (admin & kasir). */
  .delete("/:id/isolation-deferral", canDeferIsolation, v("param", uuidParam), async (c) => {
    const { id } = c.req.valid("param");
    const row = await db.transaction(async (tx) => {
      const before = await loadSubscriptionForUpdate(tx, id);
      if (!before.isolationDeferredUntil) throw new HTTPException(409, { message: "Layanan ini tidak sedang ditunda isolirnya" });
      const [updated] = await tx.update(subscriptions).set(CLEAR_DEFERRAL).where(eq(subscriptions.id, id)).returning();
      await audit(c, tx, {
        action: "subscription.isolation_defer_clear",
        entityType: "subscription",
        entityId: id,
        before: { isolationDeferredUntil: before.isolationDeferredUntil, isolationDeferReason: before.isolationDeferReason },
        after: { isolationDeferredUntil: null },
      });
      return updated!;
    });
    return c.json(subscriptionPublic(row));
  });

/** Status password PPPoE untuk respons (tanpa nilai apa pun). */
function passwordState(row: SubscriptionRow) {
  return {
    id: row.id,
    pppoeUsername: row.pppoeUsername,
    hasPppoePassword: isSet(row.pppoePasswordEnc),
    pppoePasswordRotatedAt: row.pppoePasswordRotatedAt,
    pppoeSyncPending: row.pppoeSyncPending,
  };
}
