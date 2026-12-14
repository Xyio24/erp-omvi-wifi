/**
 * Dialog konfirmasi aksi jaringan (isolir, buka isolir, putus sesi, sinkron/nonaktifkan secret, adopsi).
 * Selalu menampilkan pratinjau dry-run: selisih (sebelum -> sesudah) dan perintah RouterOS yang akan
 * dijalankan worker. Pratinjau membaca router terdaftar (hanya perintah baca) bila terjangkau.
 * Dipakai di tab Layanan profil pelanggan dan di halaman Rekonsiliasi MikroTik.
 */
import { SUBSCRIPTION_STATUS_LABELS } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Checkbox, Dialog, ErrorBlock, LoadingBlock } from "../../components/ui";
import { api } from "../../lib/api";
import { networkPreviewQuery, useApiMutation } from "../../lib/queries";
import type { NetworkActionResponse, NetworkJobAction, SecretFieldChange } from "../../lib/types";

export const NETWORK_ACTION_TEXT: Record<NetworkJobAction, { label: string; confirm: string; danger?: boolean }> = {
  isolate: { label: "Isolir sekarang", confirm: "Isolir", danger: true },
  restore: { label: "Buka isolir", confirm: "Buka isolir" },
  kick_session: { label: "Putus sesi", confirm: "Putus sesi", danger: true },
  sync_secret: { label: "Sinkron secret", confirm: "Sinkronkan" },
  disable_secret: { label: "Nonaktifkan secret", confirm: "Nonaktifkan", danger: true },
  adopt_secret: { label: "Adopsi secret", confirm: "Adopsi" },
};

const FIELD_LABEL: Record<SecretFieldChange["field"], string> = { profile: "Profil", disabled: "Status", comment: "Komentar", password: "Password" };

function formatChangeValue(field: SecretFieldChange["field"], value: string | null): string {
  if (value === null) return "–";
  if (field === "disabled") return value === "true" ? "nonaktif" : "aktif";
  return value;
}

/** Kode penolakan keselamatan: aksi tidak mungkin berhasil sampai masalahnya diperbaiki, jadi tombol dinonaktifkan. */
const BLOCKING_CODES = new Set(["not_managed", "duplicate_secret", "owned_by_other"]);

function resultMessage(r: NetworkActionResponse): string {
  const label = NETWORK_ACTION_TEXT[r.action].label;
  const status = r.statusChanged ? ` Status layanan sekarang ${SUBSCRIPTION_STATUS_LABELS[r.status].toLowerCase()}.` : "";
  if (!r.queued) return `${label}: antrean jaringan tidak tersedia, kegagalan dicatat.${status}`;
  return r.dryRun ? `${label} diantrekan (dry-run: perintah hanya dicatat).${status}` : `${label} diantrekan ke router.${status}`;
}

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
  const run = useApiMutation({
    fn: () =>
      api<NetworkActionResponse>(`/network/subscriptions/${subscriptionId}/actions`, {
        method: "POST",
        body: { action, ...(action === "sync_secret" && syncPassword ? { syncPassword: true } : {}) },
      }),
    invalidate: [["customers"], ["network"]],
    success: resultMessage,
    onSuccess: onClose,
  });
  const p = preview.data;
  // Hanya berlaku bila selisih dibaca dari router sungguhan; tanpa itu keputusan diserahkan ke worker
  const refused = Boolean(p?.fromRouter && p.outcome.status === "failed" && p.outcome.errorCode && BLOCKING_CODES.has(p.outcome.errorCode));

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
          <Button
            variant={text.danger ? "danger" : "primary"}
            loading={run.isPending}
            disabled={!p || !p.allowed || refused}
            onClick={() => run.mutate(undefined)}
          >
            {text.confirm}
          </Button>
        </>
      }
    >
      {preview.isPending ? (
        <LoadingBlock label="Menyiapkan pratinjau…" />
      ) : preview.isError ? (
        <ErrorBlock error={preview.error} onRetry={() => void preview.refetch()} />
      ) : (
        <div className="space-y-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            {p!.mode === "dry_run" ? <Badge tone="amber">Dry-run: router tidak diubah</Badge> : <Badge tone="red">Live: router akan diubah</Badge>}
            <span className="text-slate-500">Router:</span>
            {p!.router ? (
              <span className="font-medium">
                {p!.router.name} <span className="font-mono text-xs text-slate-500">({p!.router.host})</span>
              </span>
            ) : (
              <span className="text-amber-700">{p!.routerProblem}</span>
            )}
          </p>
          {p!.mode === "dry_run" && p!.modeReason && <p className="text-xs text-slate-500">Mode dry-run karena {p!.modeReason}.</p>}
          {p!.readError && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <Info className="mt-0.5 size-4 shrink-0" /> {p!.readError}. Pratinjau memakai data contoh; worker tetap memeriksa router saat menjalankan aksi.
            </p>
          )}
          {refused && (
            <p className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-red-800">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                {p!.detail}
                {p!.outcome.errorCode === "not_managed" && action !== "adopt_secret" && " Router tidak akan diubah. Minta NOC mengadopsi secret ini (tombol Adopsi secret) lebih dulu."}
              </span>
            </p>
          )}
          {p!.blockedReason && (
            <p className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-red-800">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {p!.blockedReason}
            </p>
          )}
          {p!.statusChangeTo && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <Info className="mt-0.5 size-4 shrink-0" />
              Status layanan di ERP ikut diubah: {SUBSCRIPTION_STATUS_LABELS[p!.status]} → {SUBSCRIPTION_STATUS_LABELS[p!.statusChangeTo]}.
            </p>
          )}
          {(action === "sync_secret" || action === "restore" || action === "isolate") && (
            <p className="text-slate-600">
              Username PPPoE <span className="font-mono">{p!.pppoeUsername}</span>
              {p!.profile && (
                <>
                  {" "}
                  · profil <span className="font-mono">{p!.profile}</span>
                </>
              )}
              {action === "sync_secret" && !p!.hasPassword && <span className="text-amber-700"> · password PPPoE belum diisi (secret lama dipakai, secret baru tidak bisa dibuat)</span>}
            </p>
          )}
          {p!.changes.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Perubahan di router (sebelum → sesudah)</p>
              <ul className="space-y-0.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                {p!.changes.map((c) => (
                  <li key={c.field}>
                    <span className="font-medium text-slate-700">{FIELD_LABEL[c.field]}:</span>{" "}
                    <span className="font-mono text-slate-500">{formatChangeValue(c.field, c.before)}</span> →{" "}
                    <span className="font-mono text-slate-900">{c.field === "password" ? "***" : formatChangeValue(c.field, c.after)}</span>
                  </li>
                ))}
              </ul>
              {action === "adopt_secret" && <p className="mt-1 text-xs text-slate-500">Adopsi hanya menambah penanda di komentar; profil, password, dan kolom lain tidak berubah.</p>}
            </div>
          )}
          {action === "sync_secret" && p!.hasPassword && (
            <Checkbox
              label="Tulis juga password PPPoE ERP ke secret yang sudah ada di router"
              checked={syncPassword}
              onChange={(e) => setSyncPassword(e.target.checked)}
            />
          )}
          <div>
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Perintah RouterOS (pratinjau)</p>
            {p!.commands.length ? (
              <pre className="max-h-56 overflow-auto rounded-md bg-slate-900 px-3 py-2 font-mono text-xs leading-relaxed text-slate-100">
                {p!.commands.join("\n")}
              </pre>
            ) : (
              <p className="text-slate-500">Tidak ada perintah tulis.</p>
            )}
            <p className="mt-1 text-xs text-slate-500">
              {p!.fromRouter ? "Selisih dibaca dari router (hanya baca)." : ".id seperti *DRY1 hanya contoh."} Worker membaca router lagi saat menjalankan aksi. Password selalu disamarkan.
            </p>
          </div>
          <p className="text-xs text-slate-500">
            Aksi dijalankan worker lewat antrean dan dicatat (riwayat isolir / log audit). Bila router tidak terjangkau, worker mencoba ulang otomatis.
          </p>
        </div>
      )}
    </Dialog>
  );
}
