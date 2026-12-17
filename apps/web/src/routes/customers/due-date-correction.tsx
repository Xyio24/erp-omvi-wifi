/**
 * Koreksi jatuh tempo layanan (keputusan owner #53). Dibuka dari menu "Aksi lain" kartu Layanan profil pelanggan,
 * hanya untuk owner/super admin. Hanya mengganti tanggal jatuh tempo: tidak membuat pembayaran/kas, tidak mengubah
 * status isolir, dan tidak mengirim perintah ke router atau ONU (Buka isolir / Isolir sekarang tetap aksi terpisah).
 * Alasan wajib dan tercatat di audit.
 */
import { addDays, DUE_DATE_CORRECTION_MAX_FUTURE_DAYS, DUE_DATE_CORRECTION_MAX_PAST_DAYS, DUE_DATE_CORRECTION_MIN_REASON, dueDateCorrectionBlockedReason, isLocalDate, todayLocal } from "@omvi/core";
import { useState } from "react";
import { Button, Dialog, Field, Input, Textarea } from "../../components/ui";
import { useConfirm } from "../../components/ui/confirm-dialog";
import { api } from "../../lib/api";
import { CUSTOMER_KEYS, useApiMutation } from "../../lib/queries";
import type { SubscriptionDetail } from "../../lib/types";
import { formatDate } from "../../lib/utils";
import { RouterModeLine, useRouterMode } from "./router-mode";
import { Notice } from "./shared";

/** Koreksi hanya untuk owner/super admin, layanan berbayar yang aktif atau isolir. */
export function canCorrectDueDate(isSuper: boolean, sub: Pick<SubscriptionDetail, "isFasum" | "status">): boolean {
  return isSuper && !sub.isFasum && (sub.status === "active" || sub.status === "isolated");
}

export function DueDateCorrectionDialog({ sub, onClose }: { sub: SubscriptionDetail; onClose: () => void }) {
  const today = todayLocal();
  const [nextDueDate, setNextDueDate] = useState(sub.nextDueDate ?? today);
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const { confirm } = useConfirm();
  const mode = useRouterMode();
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
  const current = sub.nextDueDate ? formatDate(sub.nextDueDate) : "–";

  async function submit() {
    setTouched(true);
    if (problem || !reasonOk) return;
    // Konfirmasi tanpa akhiran LIVE: koreksi ini tidak menulis ke perangkat apa pun
    const ok = await confirm({
      title: "Simpan koreksi jatuh tempo?",
      message: `Jatuh tempo ${sub.pppoeUsername} berubah dari ${current} menjadi ${formatDate(nextDueDate)}. Router dan ONU tidak diubah.`,
      confirmLabel: "Simpan koreksi",
    });
    if (ok) save.mutate(undefined);
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Koreksi jatuh tempo"
      description={`Layanan ${sub.pppoeUsername}. Jatuh tempo sekarang ${current}.`}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button loading={save.isPending} disabled={nextDueDate === (sub.nextDueDate ?? "")} onClick={() => void submit()}>
            Simpan koreksi
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Notice tone="warning">
          Hanya mengubah tanggal jatuh tempo. Tidak ada pembayaran atau baris kas yang dibuat, dan status isolir tidak berubah otomatis: gunakan Buka
          isolir atau Isolir sekarang bila perlu. Koreksi tercatat di audit.
        </Notice>
        <div className="space-y-1">
          <RouterModeLine mode={mode} />
          <p className="text-xs text-ink-muted">Koreksi ini sendiri tidak mengirim perintah ke router atau ONU.</p>
        </div>
        <Field
          label="Jatuh tempo baru"
          hint={`Dari ${DUE_DATE_CORRECTION_MAX_PAST_DAYS} hari ke belakang sampai ${DUE_DATE_CORRECTION_MAX_FUTURE_DAYS} hari ke depan`}
          error={nextDueDate !== (sub.nextDueDate ?? "") || touched ? (problem ?? undefined) : undefined}
        >
          {(id, describedBy) => (
            <Input
              id={id}
              type="date"
              min={addDays(today, -DUE_DATE_CORRECTION_MAX_PAST_DAYS)}
              max={addDays(today, DUE_DATE_CORRECTION_MAX_FUTURE_DAYS)}
              value={nextDueDate}
              onChange={(e) => setNextDueDate(e.target.value)}
              aria-describedby={describedBy}
            />
          )}
        </Field>
        <Field
          label="Alasan (wajib)"
          hint={`Minimal ${DUE_DATE_CORRECTION_MIN_REASON} karakter`}
          error={touched && !reasonOk ? `Tulis alasan minimal ${DUE_DATE_CORRECTION_MIN_REASON} karakter` : undefined}
        >
          {(id, describedBy) => (
            <Textarea
              id={id}
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              aria-required
              aria-invalid={(touched && !reasonOk) || undefined}
              aria-describedby={describedBy}
              placeholder="Mis. salah input saat migrasi; pelanggan sudah bayar sampai tanggal ini"
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
