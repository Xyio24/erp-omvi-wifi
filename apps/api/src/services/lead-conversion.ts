/**
 * Konversi lead -> pelanggan + layanan "Menunggu pasang" + WO PSB (pengganti "Jadwal New" +
 * submitFormPelanggan). Semua langkah di SATU transaksi milik pemanggil: bila port ODP ternyata
 * sudah dipakai (dicek di awal & dijaga unique index subscriptions_odp_port_live), seluruhnya batal.
 *
 * Bila WO PSB dibatalkan, layanan dihentikan dan lead kembali "Dijadwalkan" (lihat
 * cancelSideEffects). Konversi ulang memakai data pelanggan yang sama (convertedCustomerId) dan
 * menambah layanan baru, sehingga ID pelanggan tidak terbuang dan tidak pernah diterbitkan ulang.
 */
import { assertLeadTransition, isLeadStatus } from "@omvi/core";
import { eq, type DbOrTx } from "@omvi/db";
import { customers, leads } from "@omvi/db/schema";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import {
  billingCycleDays,
  createCustomerWithSubscription,
  insertSubscription,
  requireFreePort,
  type SubscriptionInputT,
} from "../routes/customers";
import { audit } from "../lib/audit";
import type { AuthedEnv } from "../types";
import { insertWorkOrder, requireTechnicians, resolveWorkOrder, woRule } from "./work-orders";

export const ConvertLeadInput = z.object({
  odpPortId: z.uuid("Port ODP wajib dipilih"),
  packageId: z.uuid("Paket wajib dipilih"),
  technicianIds: z.array(z.uuid("ID teknisi tidak valid")).min(1, "Pilih minimal satu teknisi").max(10, "maksimal 10 teknisi"),
  leadTechnicianId: z.uuid("ID teknisi tidak valid").nullish(),
  scheduledDate: z.iso.date("Tanggal jadwal wajib diisi (YYYY-MM-DD)"),
  notes: z
    .string()
    .trim()
    .max(2000, "maksimal 2000 karakter")
    .transform((s) => (s === "" ? null : s))
    .nullish(),
});
export type ConvertLeadInputT = z.infer<typeof ConvertLeadInput>;

export async function convertLeadToPsb(c: Context<AuthedEnv>, tx: DbOrTx, leadId: string, input: ConvertLeadInputT) {
  const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for("update");
  if (!lead) throw new HTTPException(404, { message: "Lead tidak ditemukan" });
  if (!isLeadStatus(lead.status)) throw new HTTPException(409, { message: "Status lead tidak dikenal" });
  woRule(() => assertLeadTransition(lead.status, "converted", "work_order"));

  const technicians = await requireTechnicians(tx, input.technicianIds);
  const cycleDays = await billingCycleDays();
  const subInput: SubscriptionInputT = {
    packageId: input.packageId,
    odpPortId: input.odpPortId,
    status: "pending_install",
    isFasum: false,
    psbDate: null,
    nextDueDate: null,
    pppoeUsername: null,
    pppoePassword: null,
  };

  // Konversi ulang (WO PSB sebelumnya dibatalkan): pakai pelanggan yang sama
  const [existing] = lead.convertedCustomerId
    ? await tx.select().from(customers).where(eq(customers.id, lead.convertedCustomerId))
    : [];
  let customer: typeof customers.$inferSelect;
  let subscription: Awaited<ReturnType<typeof insertSubscription>>;
  let warnings: string[] = [];
  if (existing) {
    const port = await requireFreePort(tx, input.odpPortId);
    customer = existing;
    subscription = await insertSubscription(c, tx, { customerId: existing.id, customerCode: existing.code, input: subInput, port, cycleDays });
  } else {
    const created = await createCustomerWithSubscription(c, tx, {
      customer: {
        name: lead.name,
        phone: lead.phone,
        address: lead.address,
        location: lead.location,
        locationRaw: lead.locationRaw,
        closingByStaffId: lead.closingByStaffId,
        closingByLabel: lead.closingByLabel,
        cashbackProgram: lead.cashbackInfo ? lead.cashbackInfo.slice(0, 120) : null,
        notes: lead.notes,
      },
      subscription: subInput,
      cycleDays,
      auditExtra: { fromLeadId: lead.id },
    });
    customer = created.customer;
    subscription = created.subscription;
    warnings = created.warnings;
  }

  const resolved = await resolveWorkOrder(tx, "psb", {
    subscriptionId: subscription.id,
    requestedDate: lead.requestedInstallDate,
    closingByStaffId: lead.closingByStaffId,
    closingByLabel: lead.closingByLabel,
  });
  const { workOrder, dispatch } = await insertWorkOrder(c, tx, {
    type: "psb",
    scheduledDate: input.scheduledDate,
    notes: input.notes,
    resolved,
    technicians,
    leadTechnicianId: input.leadTechnicianId,
    leadId: lead.id,
    createdNote: `Dibuat dari lead ${lead.name}`,
  });

  await tx.update(leads).set({ status: "converted", convertedCustomerId: customer.id }).where(eq(leads.id, lead.id));
  await audit(c, tx, {
    action: "lead.convert",
    entityType: "lead",
    entityId: lead.id,
    before: { status: lead.status, convertedCustomerId: lead.convertedCustomerId },
    after: {
      status: "converted",
      convertedCustomerId: customer.id,
      subscriptionId: subscription.id,
      workOrderId: workOrder.id,
      workOrderCode: workOrder.code,
    },
  });

  return { leadId: lead.id, customer, subscription, workOrder, dispatch, warnings };
}
