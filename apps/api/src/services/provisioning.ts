/**
 * Perencanaan aksi OLT di sisi API: memuat data layanan/pelanggan/PON/OLT, merender perintah (template
 * provisioning, reboot, WiFi, rotasi password, hapus ONU) dengan validasi ketat, dan menentukan mode
 * efektif (dry-run/live) untuk ditampilkan. Pengiriman ke OLT dilakukan apps/worker lewat antrean "olt-actions".
 */
import { oltCliProblem, resolveOltMode, type OltMode } from "@omvi/core";
import { eq, ontModels, onuDevices, olts, settings as settingsTable, sql, workOrders, type DbOrTx } from "@omvi/db";
import {
  ZteValidationError,
  buildOnuRebootCommands,
  buildOnuRemoveScript,
  buildOnuWifiCommands,
  buildPppoeRotationCommands,
  buildProvisioningInput,
  redactCliText,
  renderProvisioningTemplate,
  resolveHotspotSsid,
  validateParam,
  normalizePon,
} from "@omvi/zte";
import { HTTPException } from "hono/http-exception";
import { db } from "../db";
import { env } from "../env";
import { createSecretBox } from "../lib/secrets";
import { getSetting } from "../routes/settings";
import type { OltSecretPayload } from "./olt-actions";
import { provisioningPasswordEnc } from "./pppoe-shared";

const box = createSecretBox(env.OMVI_ENCRYPTION_KEY);

export type OltRow = typeof olts.$inferSelect;

export interface SubscriptionTarget {
  subscriptionId: string;
  status: string;
  pppoeUsername: string;
  pppoePasswordEnc: string | null;
  onuIndex: number | null;
  customer: { id: string; code: string; name: string };
  ponPortId: string | null;
  /** Kode PON ERP "1.1.1". */
  ponCode: string | null;
  /** Format CLI "1/1/1". */
  cliPon: string | null;
  olt: OltRow | null;
}

/** Muat layanan beserta PON/OLT-nya (port PON langsung di layanan, atau dari area ODP). */
export async function loadSubscriptionTarget(tx: DbOrTx, subscriptionId: string): Promise<SubscriptionTarget> {
  const { rows } = await tx.execute(sql`
    select s.id, s.status, s.pppoe_username as "pppoeUsername", s.pppoe_password_enc as "pppoePasswordEnc",
           s.onu_index as "onuIndex", c.id as "customerId", c.code as "customerCode", c.name as "customerName",
           coalesce(pp.id, apon.id) as "ponPortId", coalesce(pp.code, apon.code) as "ponCode",
           coalesce(pp.olt_id, apon.olt_id) as "oltId"
    from subscriptions s
    join customers c on c.id = s.customer_id
    left join odp_ports op on op.id = s.odp_port_id
    left join odps d on d.id = op.odp_id
    left join rk_ports rp on rp.id = d.rk_port_id
    left join rks r on r.id = rp.rk_id
    left join areas a on a.id = r.area_id
    left join pon_ports pp on pp.id = s.pon_port_id
    left join pon_ports apon on apon.id = a.pon_port_id
    where s.id = ${subscriptionId}`);
  const row = rows[0] as
    | {
        id: string;
        status: string;
        pppoeUsername: string;
        pppoePasswordEnc: string | null;
        onuIndex: number | null;
        customerId: string;
        customerCode: string;
        customerName: string;
        ponPortId: string | null;
        ponCode: string | null;
        oltId: string | null;
      }
    | undefined;
  if (!row) throw new HTTPException(404, { message: "Layanan tidak ditemukan" });
  const [olt] = row.oltId ? await tx.select().from(olts).where(eq(olts.id, row.oltId)) : [];
  let cliPon: string | null = null;
  if (row.ponCode) {
    try {
      cliPon = normalizePon(row.ponCode);
    } catch {
      cliPon = null;
    }
  }
  return {
    subscriptionId: row.id,
    status: row.status,
    pppoeUsername: row.pppoeUsername,
    pppoePasswordEnc: row.pppoePasswordEnc,
    onuIndex: row.onuIndex,
    customer: { id: row.customerId, code: row.customerCode, name: row.customerName },
    ponPortId: row.ponPortId,
    ponCode: row.ponCode,
    cliPon,
    olt: olt ?? null,
  };
}

/** Layanan harus punya PON & OLT (dari ODP/area atau yang sudah tersimpan). */
export function requirePonAndOlt(t: SubscriptionTarget): { olt: OltRow; ponPortId: string; ponCode: string; cliPon: string } {
  if (t.status === "terminated") throw new HTTPException(409, { message: "Layanan sudah berhenti" });
  if (!t.ponPortId || !t.ponCode || !t.cliPon || !t.olt) {
    throw new HTTPException(409, { message: "Layanan ini belum punya port PON/OLT: lengkapi area & ODP-nya (area harus terhubung ke port PON) dulu" });
  }
  return { olt: t.olt, ponPortId: t.ponPortId, ponCode: t.ponCode, cliPon: t.cliPon };
}

/** Aksi baca ke OLT butuh kredensial CLI terisi. */
export function requireOltCredentials(olt: OltRow): void {
  const problem = oltCliProblem({ mgmtHost: olt.mgmtHost, cliUsername: olt.cliUsername, hasCliPassword: Boolean(olt.cliPasswordEnc) });
  if (problem) throw new HTTPException(409, { message: `OLT '${olt.name}': ${problem}. Lengkapi di Topologi › OLT.` });
}

/** Ambil dryRun dari satu kunci pengaturan; tidak ada/rusak = true (aman). */
async function readDryRun(key: "zte" | "provisioning"): Promise<boolean> {
  const [row] = await db.select({ value: settingsTable.value }).from(settingsTable).where(eq(settingsTable.key, key));
  const value = row?.value as { dryRun?: unknown } | null | undefined;
  return typeof value?.dryRun === "boolean" ? value.dryRun : true;
}

export interface EffectiveOltMode {
  mode: OltMode;
  reason: string | null;
  zteDryRun: boolean;
  provisioningDryRun: boolean;
  oltLive: boolean;
}

export async function effectiveOltMode(olt: Pick<OltRow, "name" | "liveMode">): Promise<EffectiveOltMode> {
  const [zteDryRun, provisioningDryRun] = await Promise.all([readDryRun("zte"), readDryRun("provisioning")]);
  const r = resolveOltMode({ zteDryRun, provisioningDryRun, oltLive: olt.liveMode }, `OLT '${olt.name}'`);
  return { ...r, zteDryRun, provisioningDryRun, oltLive: olt.liveMode };
}

/** Ubah ZteValidationError menjadi 400 dengan pesan per parameter. */
export function zteRule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ZteValidationError) {
      throw new HTTPException(400, { message: e.issues.map((i) => `${i.param}: ${i.message}`).join("; ") });
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------

export interface ProvisionPlanInput {
  sn: string;
  onuIndex: number;
  workOrderId?: string | null;
}

export interface ProvisionPlan {
  target: SubscriptionTarget;
  olt: OltRow;
  ponPortId: string;
  ponCode: string;
  cliPon: string;
  sn: string;
  onuIndex: number;
  onuName: string;
  templateSource: "default" | "override";
  templateModel: string | null;
  /** Perintah asli (berisi password): jangan dikirim ke browser kecuali pemirsa boleh membuka password. */
  commands: string[];
  /** Perintah dengan password disamarkan. */
  preview: string[];
  secrets: string[];
  pppoePassword: string;
  warnings: string[];
}

/** Model ONT untuk template override: dari tahap 1 WO, atau dari aset ONU dengan SN yang sama. */
async function resolveOntModel(tx: DbOrTx, sn: string, workOrderId: string | null | undefined) {
  let modelId: string | null = null;
  if (workOrderId) {
    const [wo] = await tx.select({ submission: workOrders.submission }).from(workOrders).where(eq(workOrders.id, workOrderId));
    const stage1 = (wo?.submission as { stage1?: { ontModelId?: string | null } } | null | undefined)?.stage1;
    modelId = stage1?.ontModelId ?? null;
  }
  if (!modelId) {
    const [device] = await tx.select({ modelId: onuDevices.modelId }).from(onuDevices).where(eq(onuDevices.gponSn, sn));
    modelId = device?.modelId ?? null;
  }
  if (!modelId) return null;
  const [model] = await tx.select({ name: ontModels.name, template: ontModels.provisioningTemplate }).from(ontModels).where(eq(ontModels.id, modelId));
  return model ?? null;
}

/** WO yang dipakai harus milik layanan ini dan masih berjalan. */
export async function requireWorkOrderFor(tx: DbOrTx, workOrderId: string, subscriptionId: string, types: readonly string[]) {
  const [wo] = await tx
    .select({ id: workOrders.id, type: workOrders.type, status: workOrders.status, subscriptionId: workOrders.subscriptionId, code: workOrders.code })
    .from(workOrders)
    .where(eq(workOrders.id, workOrderId));
  if (!wo) throw new HTTPException(404, { message: "Work order tidak ditemukan" });
  if (wo.subscriptionId !== subscriptionId) throw new HTTPException(409, { message: "Work order ini bukan untuk layanan tersebut" });
  if (!types.includes(wo.type)) throw new HTTPException(409, { message: `Jenis work order ${wo.type} tidak sesuai untuk aksi ini` });
  if (wo.status === "closed" || wo.status === "cancelled") throw new HTTPException(409, { message: "Work order sudah selesai atau dibatalkan" });
  return wo;
}

export async function planProvision(tx: DbOrTx, subscriptionId: string, input: ProvisionPlanInput): Promise<ProvisionPlan> {
  const target = await loadSubscriptionTarget(tx, subscriptionId);
  const { olt, ponPortId, ponCode, cliPon } = requirePonAndOlt(target);
  if (target.onuIndex !== null) {
    throw new HTTPException(409, { message: `Layanan ini sudah punya ONU (nomor ${target.onuIndex}). Hapus ONU lama dulu (WO dismantle) sebelum mendaftarkan yang baru` });
  }
  // Mode bersama + layanan menunggu pasang: password bersama (409 menunjuk Pengaturan bila belum diisi);
  // selain itu password tersimpan milik layanan (mode unik: harus sudah dibuat di profil pelanggan).
  const passwordEnc = await provisioningPasswordEnc(tx, target);
  if (input.workOrderId) await requireWorkOrderFor(tx, input.workOrderId, subscriptionId, ["psb", "relocate", "device_swap"]);

  const snCheck = validateParam("sn", input.sn);
  if (!snCheck.ok) throw new HTTPException(400, { message: `SN: ${snCheck.message}` });
  const sn = snCheck.value;

  // Nomor ONU tidak boleh dipakai layanan lain di PON yang sama
  const clash = await tx.execute(sql`
    select 1 from subscriptions where pon_port_id = ${ponPortId} and onu_index = ${input.onuIndex}
      and status <> 'terminated' and id <> ${subscriptionId} limit 1`);
  if (clash.rows.length > 0) throw new HTTPException(409, { message: `Nomor ONU ${input.onuIndex} di PON ${ponCode} sudah dipakai layanan lain` });

  const [provisioning, company] = await Promise.all([
    getSetting("provisioning"),
    getSetting("company"),
  ]);
  const password = box.decrypt(passwordEnc);
  const model = await resolveOntModel(tx, sn, input.workOrderId);
  const data = {
    pon: cliPon,
    onuIndex: input.onuIndex,
    sn,
    customerId: target.customer.code,
    customerName: target.customer.name,
    pppoeUsername: target.pppoeUsername,
    pppoePassword: password,
  };
  const settings = { ...provisioning, adminNumber: company.adminWhatsapp };
  const ssidWarnings = buildSsidWarnings(settings.ssidTemplate, settings.adminNumber, target.customer.code);
  const rendered = zteRule(() => renderProvisioningTemplate(buildProvisioningInput(data, settings), { template: model?.template ?? null }));
  return {
    target,
    olt,
    ponPortId,
    ponCode,
    cliPon,
    sn,
    onuIndex: input.onuIndex,
    onuName: String(rendered.values.name ?? ""),
    templateSource: rendered.source,
    templateModel: model?.name ?? null,
    commands: rendered.commands,
    preview: rendered.preview,
    secrets: rendered.secrets,
    pppoePassword: password,
    warnings: ssidWarnings,
  };
}

function buildSsidWarnings(ssidTemplate: string, adminNumber: string | null | undefined, customerCode: string): string[] {
  return resolveHotspotSsid({ ssidTemplate, adminNumber }, customerCode).warnings;
}

export function provisionPayload(plan: ProvisionPlan): OltSecretPayload {
  return { commands: plan.commands, secrets: plan.secrets, pppoePassword: plan.pppoePassword };
}

// ---------------------------------------------------------------------------
// Aksi jarak jauh ONU
// ---------------------------------------------------------------------------

export interface OnuTarget {
  target: SubscriptionTarget;
  olt: OltRow;
  ponPortId: string;
  ponCode: string;
  cliPon: string;
  onuIndex: number;
  /**
   * SN ONU yang tercatat untuk layanan ini (inventaris, provisioning terakhir, atau WO PSB); null = tidak diketahui.
   * Worker membandingkannya dengan SN yang benar-benar ada di nomor ONU itu sebelum menulis ke OLT.
   */
  expectedSn: string | null;
}

/**
 * SN ONU yang seharusnya ada di nomor ONU layanan. Urutan sumber: ONT terpasang di inventaris, provisioning
 * berhasil terakhir (run live), lalu isian SN di WO PSB terakhir.
 */
export async function resolveExpectedSn(tx: DbOrTx, subscriptionId: string): Promise<string | null> {
  const { rows } = await tx.execute(sql`
    select coalesce(
      (select d.gpon_sn from subscriptions s join onu_devices d on d.id = s.onu_device_id where s.id = ${subscriptionId}),
      (select r.params ->> 'sn' from olt_action_runs r
         where r.subscription_id = ${subscriptionId} and r.action = 'provision' and r.status = 'ok'
         order by r.created_at desc limit 1),
      (select w.submission #>> '{stage1,ontSn}' from work_orders w
         where w.subscription_id = ${subscriptionId} and w.type = 'psb' and w.status <> 'cancelled'
           and coalesce(w.submission #>> '{stage1,ontSn}', '') <> ''
         order by w.created_at desc limit 1)
    ) as sn`);
  const sn = (rows[0] as { sn: string | null } | undefined)?.sn;
  return sn && sn.trim() ? sn.trim().toUpperCase() : null;
}

/** Layanan harus sudah punya ONU terdaftar (nomor ONU tercatat). */
export async function loadOnuTarget(tx: DbOrTx, subscriptionId: string): Promise<OnuTarget> {
  const target = await loadSubscriptionTarget(tx, subscriptionId);
  const p = requirePonAndOlt(target);
  if (target.onuIndex === null) throw new HTTPException(409, { message: "ONU layanan ini belum terdaftar di OLT (nomor ONU kosong). Lakukan provisioning dulu" });
  return { target, ...p, onuIndex: target.onuIndex, expectedSn: await resolveExpectedSn(tx, subscriptionId) };
}

export function rebootPlan(t: OnuTarget): OltSecretPayload {
  return { commands: zteRule(() => buildOnuRebootCommands(t.cliPon, t.onuIndex)), secrets: [] };
}

export function wifiPlan(t: OnuTarget, change: { ssid?: string | null; password?: string | null }): OltSecretPayload {
  const commands = zteRule(() => buildOnuWifiCommands(t.cliPon, t.onuIndex, change));
  return { commands, secrets: change.password ? [change.password] : [] };
}

export function removePlan(t: OnuTarget): OltSecretPayload {
  return { commands: zteRule(() => buildOnuRemoveScript(t.cliPon, t.onuIndex)), secrets: [] };
}

// ---------------------------------------------------------------------------
// Rotasi password PPPoE
// ---------------------------------------------------------------------------

export async function rotationPayload(t: OnuTarget, password: string): Promise<OltSecretPayload> {
  const provisioning = await getSetting("provisioning");
  const commands = zteRule(() =>
    buildPppoeRotationCommands(t.cliPon, t.onuIndex, { username: t.target.pppoeUsername, password, vlanProfile: provisioning.vlanProfile }),
  );
  return { commands, secrets: [password], pppoePassword: password };
}

/** Pratinjau perintah yang disamarkan (aman disimpan & ditampilkan). */
export function maskedCommands(payload: OltSecretPayload): string[] {
  return payload.commands.map((c) => redactCliText(c, payload.secrets));
}
