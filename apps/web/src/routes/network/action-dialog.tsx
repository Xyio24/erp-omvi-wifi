/**
 * Dialog konfirmasi aksi jaringan (isolir, buka isolir, putus sesi, sinkron/nonaktifkan secret, adopsi).
 * Selalu menampilkan pratinjau: mode efektif router (ModeStrip), selisih (sebelum -> sesudah) dan perintah
 * RouterOS yang akan dijalankan worker. Pratinjau membaca router terdaftar (hanya perintah baca) bila terjangkau.
 * Dipakai di tab Layanan profil pelanggan dan di halaman Rekonsiliasi MikroTik.
 *
 * Tombol setuju mengikuti mode: LIVE = merah dengan akhiran "(LIVE)" (helper kit confirmButtonLabel); simulasi =
 * "Simulasikan ..." untuk aksi yang hanya menyentuh router. Isolir dan buka isolir tetap memakai kata kerjanya
 * karena status layanan di ERP berubah sungguhan walau router disimulasikan.
 * Perintah tulis lewat antrean worker dengan batas tulis per menit (gelombang 6): hasilnya "Diantrekan" (jam,
 * netral), bukan peringatan.
 */
import { SUBSCRIPTION_STATUS_LABELS } from "@omvi/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { CommandBlock, DeviceNotice, SectionLabel } from "../../components/olt/device-notice";
import { modeEntry } from "../../components/olt/modes";
import { Button, Checkbox, Dialog, ErrorBlock, LoadingState, ModeStrip, StatusGlyph, StatusTag } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";
import { networkPreviewQuery } from "../../lib/queries";
import { DEVICE_RUN_STATUS } from "../../lib/status";
import type { NetworkActionResponse, NetworkJobAction, SecretFieldChange } from "../../lib/types";
import { NETWORK_ACTION_TEXT, networkConfirmButton, resultMessage } from "./modes";

export { NETWORK_ACTION_TEXT } from "./modes";

const FIELD_LABEL: Record<SecretFieldChange["field"], string> = { profile: "Profil", disabled: "Status", comment: "Komentar", password: "Password" };

function formatChangeValue(field: SecretFieldChange["field"], value: string | null): string {
  if (value === null) return "–";
  if (field === "disabled") return value === "true" ? "nonaktif" : "aktif";
  return value;
}

/** Kode penolakan keselamatan: aksi tidak mungkin berhasil sampai masalahnya diperbaiki, jadi tombol dinonaktifkan. */
const BLOCKING_CODES = new Set(["not_managed", "duplicate_secret", "owned_by_other"]);

export function NetworkActionDialog({
  subscriptionId,
  action,
  subject,
  onClose,
}: {
  subscriptionId: string;
  action: NetworkJobAction;
  /** Mis. "PLG-001 · Pelanggan Contoh (pppoe-user)". */
  subject: string;
  onClose: () => void;
}) {
  const text = NETWORK_ACTION_TEXT[action];
  const preview = useQuery(networkPreviewQuery(subscriptionId, action));
  const [syncPassword, setSyncPassword] = useState(false);
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: () =>
      api<NetworkActionResponse>(`/network/subscriptions/${subscriptionId}/actions`, {
        method: "POST",
        body: { action, ...(action === "sync_secret" && syncPassword ? { syncPassword: true } : {}) },
      }),
    onSuccess: async (r) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["customers"] }), qc.invalidateQueries({ queryKey: ["network"] })]);
      // Diantrekan = jam netral (bukan centang hijau: router belum berubah saat toast tampil)
      if (r.queued) toast(resultMessage(r), { icon: <StatusGlyph shape="clock" className="size-4 text-ink-soft" /> });
      else toast.error(resultMessage(r));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = preview.data;
  // Hanya berlaku bila selisih dibaca dari router sungguhan; tanpa itu keputusan diserahkan ke worker
  const refused = Boolean(p?.fromRouter && p.outcome.status === "failed" && p.outcome.errorCode && BLOCKING_CODES.has(p.outcome.errorCode));
  const button = networkConfirmButton(action, p?.mode, p?.router?.name ?? null);
  const strip = p?.router
    ? [
        modeEntry(
          "Router",
          p.router.name,
          p.mode,
          p.mode === "live" ? "LIVE: perintah dikirim ke router sungguhan" : `Simulasi: perintah dicatat, router tidak diubah${p.modeReason ? ` (${p.modeReason})` : ""}`,
        ),
      ]
    : undefined;

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={`${text.label}?`}
      description={subject}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Batal
          </Button>
          <Button variant={button.variant} loading={run.isPending} disabled={!p || !p.allowed || refused} onClick={() => run.mutate()}>
            {button.label}
          </Button>
        </>
      }
    >
      {preview.isPending ? (
        <LoadingState label="Menyiapkan pratinjau…" />
      ) : preview.isError ? (
        <ErrorBlock error={preview.error} onRetry={() => void preview.refetch()} />
      ) : (
        <div className="space-y-3 text-sm text-ink">
          <ModeStrip devices={strip} />
          {p!.router ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-ink-muted">Router:</span>
              <span className="font-medium">
                {p!.router.name} <span className="font-mono text-xs text-ink-muted">({p!.router.host})</span>
              </span>
            </p>
          ) : (
            <DeviceNotice tone="warning">{p!.routerProblem ?? "Router PPPoE belum dipilih."}</DeviceNotice>
          )}
          {p!.readError && (
            <DeviceNotice tone="warning">
              {p!.readError}. Pratinjau memakai data contoh; worker tetap memeriksa router saat menjalankan aksi.
            </DeviceNotice>
          )}
          {refused && (
            <DeviceNotice tone="danger">
              {p!.detail}
              {p!.outcome.errorCode === "not_managed" && action !== "adopt_secret" && " Router tidak akan diubah. Minta NOC mengadopsi secret ini (tombol Adopsi secret) lebih dulu."}
            </DeviceNotice>
          )}
          {p!.blockedReason && <DeviceNotice tone="danger">{p!.blockedReason}</DeviceNotice>}
          {p!.statusChangeTo && (
            <DeviceNotice tone="info">
              Status layanan di ERP ikut diubah: {SUBSCRIPTION_STATUS_LABELS[p!.status]} → {SUBSCRIPTION_STATUS_LABELS[p!.statusChangeTo]}
              {p!.mode === "dry_run" ? ", walau router disimulasikan." : "."}
            </DeviceNotice>
          )}
          {(action === "sync_secret" || action === "restore" || action === "isolate") && (
            <p>
              Username PPPoE <span className="font-mono">{p!.pppoeUsername}</span>
              {p!.profile && (
                <>
                  {" "}
                  · profil <span className="font-mono">{p!.profile}</span>
                </>
              )}
              {action === "sync_secret" && !p!.hasPassword && <span className="text-warning-ink"> · password PPPoE belum diisi (secret lama dipakai, secret baru tidak bisa dibuat)</span>}
            </p>
          )}
          {p!.changes.length > 0 && (
            <div>
              <SectionLabel>Perubahan di router (sebelum → sesudah)</SectionLabel>
              <ul className="space-y-0.5 rounded-control border border-outline bg-surface-raised px-3 py-2 text-xs">
                {p!.changes.map((c) => (
                  <li key={c.field}>
                    <span className="font-medium text-ink">{FIELD_LABEL[c.field]}:</span>{" "}
                    <span className="font-mono text-ink-muted">{formatChangeValue(c.field, c.before)}</span> →{" "}
                    <span className="font-mono text-ink">{c.field === "password" ? "***" : formatChangeValue(c.field, c.after)}</span>
                  </li>
                ))}
              </ul>
              {action === "adopt_secret" && <p className="mt-1 text-xs text-ink-muted">Adopsi hanya menambah penanda di komentar; profil, password, dan kolom lain tidak berubah.</p>}
            </div>
          )}
          {action === "sync_secret" && p!.hasPassword && (
            <Checkbox label="Tulis juga password PPPoE ERP ke secret yang sudah ada di router" checked={syncPassword} onChange={(e) => setSyncPassword(e.target.checked)} />
          )}
          <div>
            <SectionLabel>Perintah RouterOS (pratinjau)</SectionLabel>
            {p!.commands.length ? <CommandBlock label="Perintah RouterOS" commands={p!.commands} maxHeight="max-h-56" /> : <p className="text-ink-muted">Tidak ada perintah tulis.</p>}
            <p className="mt-1 text-xs text-ink-muted">
              {p!.fromRouter ? "Selisih dibaca dari router (hanya baca)." : ".id seperti *DRY1 hanya contoh."} Worker membaca router lagi saat menjalankan aksi. Password selalu
              disamarkan.
            </p>
          </div>
          <p className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <StatusTag meta={DEVICE_RUN_STATUS.queued!} />
            Aksi masuk antrean worker dan dicatat (riwayat isolir / log audit). Tulis ke router dibatasi per menit; bila router tidak terjangkau, worker mencoba ulang
            otomatis.
          </p>
        </div>
      )}
    </Dialog>
  );
}
