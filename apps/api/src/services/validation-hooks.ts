/**
 * Sambungan antarmodul untuk validasi work order (titik perluasan registerValidatedHook).
 *
 * Helpdesk: WO yang tervalidasi menyelesaikan tiket berjalan yang tertaut ke WO itu (di transaksi validasi
 * yang sama, jadi validasi yang batal juga membatalkan penyelesaian tiket), lalu SETELAH commit pesan
 * TIKET_SELESAI diantrekan (mode manual dihormati; kegagalan pesan hanya dicatat, tidak membatalkan apa pun).
 */
import type { WoType } from "@omvi/core";
import { registerValidatedHook } from "./work-order-validation";
import { notifyTicketsResolved, resolveTicketForWorkOrder, type ResolveForWorkOrderResult } from "./tickets";

/** Jenis WO yang dibuat dari tiket ("Buat WO gangguan"); jenis lain tidak pernah tertaut ke tiket. */
const TICKET_WO_TYPES: readonly WoType[] = ["gangguan"];

/** Tiket yang diselesaikan di transaksi validasi, diteruskan ke langkah setelah commit (per ID WO). */
const resolvedByWorkOrder = new Map<string, ResolveForWorkOrderResult["resolved"]>();

let registered: (() => void)[] | null = null;

/** Pasang hook validasi lintas modul. Aman dipanggil berkali-kali (pemasangan lama dicabut dulu, jadi tidak ganda). */
export function registerWorkOrderValidationHooks(): () => void {
  for (const off of registered ?? []) off();
  {
    registered = TICKET_WO_TYPES.map((type) =>
      registerValidatedHook(type, {
        inTransaction: async ({ tx, workOrder, actor }) => {
          const r = await resolveTicketForWorkOrder(tx, workOrder.id, actor);
          if (r.resolved.length > 0) resolvedByWorkOrder.set(workOrder.id, r.resolved);
          else resolvedByWorkOrder.delete(workOrder.id);
        },
        afterCommit: async ({ workOrder, actor }) => {
          const rows = resolvedByWorkOrder.get(workOrder.id);
          resolvedByWorkOrder.delete(workOrder.id);
          if (!rows?.length) return;
          const results = await notifyTicketsResolved(rows, actor);
          const failed = results.filter((x) => !x.ok);
          if (failed.length > 0) console.warn(`[tiket] ${failed.length} pesan TIKET_SELESAI tidak diantrekan setelah validasi WO ${workOrder.code}`);
        },
      }),
    );
  }
  return () => {
    for (const off of registered ?? []) off();
    registered = null;
    resolvedByWorkOrder.clear();
  };
}
