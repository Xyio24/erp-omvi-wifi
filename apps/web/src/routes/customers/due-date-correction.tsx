/**
 * Koreksi jatuh tempo layanan (keputusan owner #53). Tombol di kartu Layanan profil pelanggan, hanya untuk
 * owner/super admin. Hanya mengganti tanggal jatuh tempo: tidak membuat pembayaran/kas dan tidak mengubah
 * status isolir (Buka isolir / Isolir sekarang tetap tombol terpisah). Alasan wajib dan tercatat di audit.
 */
import { addDays, DUE_DATE_CORRECTION_MAX_FUTURE_DAYS, DUE_DATE_CORRECTION_MAX_PAST_DAYS, DUE_DATE_CORRECTION_MIN_REASON, dueDateCorrectionBlockedReason, isLocalDate, todayLocal } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { CalendarCog } from "lucide-react";
import { useState } from "react";
import { Button, Dialog, Field, Input, Textarea } from "../../components/ui";
import { api } from "../../lib/api";
import { CUSTOMER_KEYS, meQuery, useApiMutation } from "../../lib/queries";
import type { SubscriptionDetail } from "../../lib/types";
import { formatDate } from "../../lib/utils";

export function DueDateCorrectionButton({ sub }: { sub: SubscriptionDetail }) {
  const me = useQuery(meQuery);
  const [open, setOpen] = useState(false);
  const isSuper = Boolean(me.data?.roles.some((r) => r === "owner" || r === "super_admin"));
  if (!isSuper || sub.isFasum || (sub.status !== "active" && sub.status !== "isolated")) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <CalendarCog className="size-3.5" /> Koreksi jatuh tempo
      </Button>
      {open && <DueDateCorrectionDialog sub={sub} onClose={() => setOpen(false)} />}
    </>
  );
}

function DueDateCorrectionDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const today = todayLocal();
  const [nextDueDate, setNextDueDate] = useState(sub.nextDueDate ?? today);
  const [reason, setReason] = useState("");
  const save = useApiMutation({
    fn: () => api(`/subscriptions/${sub.id}/due-date`, { method: "POST", body: { nextDueDate, reason: reason.trim() } }),
    invalidate: CUSTOMER_KEYS,
    success: "Jatuh tempo dikoreksi",
    onSuccess: onClose,
  });
  const problem = isLocalDate(nextDueDate)
    ? dueDateCorrectionBlockedReason({ status: sub.status, isFasum: sub.isFasum, current: sub.nextDueDate, next: nextDueDate, today })
    : "Tanggal belum valid";
  const reasonOk = reason.trim().length >= DUE_DATE_CORRECTION_MIN_REASON;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Koreksi jatuh tempo"
      description={`Layanan ${sub.pppoeUsername}. Jatuh tempo sekarang ${sub.nextDueDate ? formatDate(sub.nextDueDate) : "–"}.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={Boolean(problem) || !reasonOk} onClick={() => save.mutate(undefined)}>
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Hanya mengubah tanggal jatuh tempo. Tidak ada pembayaran atau baris kas yang dibuat, dan status isolir tidak berubah otomatis: gunakan
          Buka isolir / Isolir sekarang bila perlu. Koreksi tercatat di audit.
        </p>
        <Field
          label="Jatuh tempo baru"
          hint={`Dari ${DUE_DATE_CORRECTION_MAX_PAST_DAYS} hari ke belakang sampai ${DUE_DATE_CORRECTION_MAX_FUTURE_DAYS} hari ke depan`}
          error={nextDueDate !== (sub.nextDueDate ?? "") ? (problem ?? undefined) : undefined}
        >
          {(id) => (
            <Input
              id={id}
              type="date"
              min={addDays(today, -DUE_DATE_CORRECTION_MAX_PAST_DAYS)}
              max={addDays(today, DUE_DATE_CORRECTION_MAX_FUTURE_DAYS)}
              value={nextDueDate}
              onChange={(e) => setNextDueDate(e.target.value)}
            />
          )}
        </Field>
        <Field label="Alasan (wajib)" hint={`Minimal ${DUE_DATE_CORRECTION_MIN_REASON} karakter`}>
          {(id) => <Textarea id={id} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Mis. salah input saat migrasi; pelanggan sudah bayar sampai tanggal ini" />}
        </Field>
      </div>
    </Dialog>
  );
}
