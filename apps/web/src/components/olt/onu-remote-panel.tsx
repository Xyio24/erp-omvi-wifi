/**
 * Panel aksi OLT/ONU untuk satu layanan (tab Perangkat di profil pelanggan, halaman Provisioning):
 * daftarkan ONU, detail & redaman, reboot ONU, ganti WiFi, hapus ONU (hanya dari WO dismantle + ketik ID
 * pelanggan), dan rotasi password PPPoE. Semua lewat antrean worker; simulasi sampai owner mengaktifkan live.
 *
 * Setiap dialog tulis menampilkan mode efektif (ModeStrip) dan tombolnya mengikuti mode: "Reboot ONU (LIVE)"
 * merah bila OLT LIVE, "Simulasikan reboot" biru bila simulasi. Rotasi menyentuh OLT dan router, jadi dialognya
 * menampilkan mode keduanya ("OLT: LIVE / Router: Simulasi"); mode router dari useDeviceModes dengan aturan
 * konservatif yang sama dengan profil pelanggan (ada router LIVE = LIVE).
 */
import { PPPOE_ROTATION_STATUS_LABELS, rotationRetryStep, type PppoeRotationStatus } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Gauge, KeyRound, PlugZap, Power, RefreshCw, Trash2, Wifi } from "lucide-react";
import { useState } from "react";
import { Button, Dialog, ErrorBlock, Field, Input, LoadingState, ModeChip, ModeStrip, Select, StatusTag } from "../ui";
import { routerMode } from "../../routes/customers/topology-hops";
import { api } from "../../lib/api";
import { useDeviceModes } from "../../lib/device-modes";
import { OLT_KEYS, subscriptionOltQuery, type OltRun, type Rotation } from "../../lib/olt";
import { usePppoeMode } from "../../lib/pppoe";
import { meQuery, useApiMutation } from "../../lib/queries";
import type { DeviceMode, StatusMeta } from "../../lib/status";
import { formatDateTime } from "../../lib/utils";
import { DeviceNotice, SectionLabel } from "./device-notice";
import { deviceLabel, modeEntry, oltModeEntry, rotationChainMode, writeActionLabel, writeActionVariant } from "./modes";
import { ModeBanner, ProvisionFlow } from "./provision-flow";
import { ModeBadge, RunDialog, RunStatusBadge } from "./run-view";

/**
 * Status rotasi password PPPoE (peta lokal, bukan di lib/status.ts, karena bergantung pada @omvi/core).
 * Label tag dipendekkan supaya tidak terpotong di HP; penjelasan lengkap dari @omvi/core tampil sebagai kalimat
 * (ROTATION_EXPLAIN). Setengah jalan (ONU sudah, router belum / tidak pasti / gagal) = bahaya karena pelanggan
 * bisa offline; menunggu = jam netral; simulasi netral (tidak ada yang salah).
 */
export const ROTATION_STATUS: Record<PppoeRotationStatus, StatusMeta> = {
  pending: { label: "Menunggu ONU", family: "neutral", glyph: "clock" },
  onu_done: { label: "ONU sudah, router belum", family: "danger" },
  completed: { label: "Selesai", family: "success" },
  failed: { label: "Gagal di ONU", family: "danger" },
  onu_unsure: { label: "Hasil ONU tidak pasti", family: "danger" },
  simulated: { label: "Simulasi", family: "neutral" },
  cancelled: { label: "Dibatalkan", family: "neutral" },
};

/** Kalimat lengkap per status (sumber: PPPOE_ROTATION_STATUS_LABELS). */
export const ROTATION_EXPLAIN: Record<PppoeRotationStatus, string> = PPPOE_ROTATION_STATUS_LABELS;

export function RotationBadge({ rotation }: { rotation: Pick<Rotation, "status"> }) {
  return <StatusTag map={ROTATION_STATUS} value={rotation.status} />;
}

type Dialogs = "provision" | "wifi" | "remove" | "reboot" | "rotate" | null;

export function OnuRemotePanel({
  subscriptionId,
  customerCode,
  canReveal,
}: {
  subscriptionId: string;
  customerCode: string;
  canReveal: boolean;
}) {
  const q = useQuery(subscriptionOltQuery(subscriptionId));
  const me = useQuery(meQuery);
  // Hanya owner/super admin/admin/NOC yang memicu permintaan mode perangkat (sama dengan peran panel ini)
  const router = routerMode(useDeviceModes(me.data?.roles));
  // Mode password bersama: rotasi password per layanan dinonaktifkan
  const sharedPassword = usePppoeMode() === "shared";
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [wifi, setWifi] = useState({ ssid: "", password: "" });
  const [removeForm, setRemoveForm] = useState({ workOrderId: "", confirm: "" });

  const after = (r: OltRun | { run: OltRun | null }) => {
    const run = "run" in r ? r.run : r;
    setDialog(null);
    if (run) setRunId(run.id);
  };
  const post = (path: string, body?: unknown) => api<OltRun>(`/olt/subscriptions/${subscriptionId}${path}`, { method: "POST", body });
  const detail = useApiMutation({ fn: () => post("/onu/detail"), invalidate: [...OLT_KEYS], onSuccess: after });
  const reboot = useApiMutation({ fn: () => post("/onu/reboot"), invalidate: [...OLT_KEYS], onSuccess: after });
  const doWifi = useApiMutation({
    fn: () => post("/onu/wifi", { ssid: wifi.ssid.trim() || null, password: wifi.password || null }),
    invalidate: [...OLT_KEYS],
    onSuccess: (r) => {
      setWifi({ ssid: "", password: "" });
      after(r);
    },
  });
  const remove = useApiMutation({ fn: () => post("/onu/remove", removeForm), invalidate: [...OLT_KEYS, ["customers"]], onSuccess: after });
  const rotate = useApiMutation({
    fn: () => api<{ run: OltRun }>(`/olt/subscriptions/${subscriptionId}/rotate-pppoe`, { method: "POST" }),
    invalidate: [...OLT_KEYS, ["customers"]],
    onSuccess: after,
  });
  const retry = useApiMutation({
    fn: (rotationId: string) => api<{ run: OltRun | null }>(`/olt/rotations/${rotationId}/retry`, { method: "POST" }),
    invalidate: [...OLT_KEYS, ["network"]],
    success: "Rotasi diulang",
    onSuccess: after,
  });
  const cancel = useApiMutation({
    fn: (rotationId: string) => api(`/olt/rotations/${rotationId}/cancel`, { method: "POST" }),
    invalidate: [...OLT_KEYS],
    success: "Rotasi dibatalkan",
  });

  if (q.isPending) return <LoadingState label="Memuat status OLT…" className="py-4" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const hasOnu = d.onuIndex !== null;
  const rotation = d.rotation?.open ? d.rotation : null;
  const step = rotation ? rotationRetryStep(rotation.status) : null;
  const oltMode: DeviceMode = d.olt?.effective.mode ?? "unknown";
  const oltName = d.olt ? deviceLabel("OLT", d.olt.name) : "OLT";
  const chain = rotationChainMode(oltMode, router.mode);
  const chainStrip = [
    d.olt ? oltModeEntry(d.olt) : modeEntry("OLT", "layanan ini", "unknown", "OLT: layanan belum terhubung ke OLT"),
    router.device
      ? modeEntry("Router", router.device, router.mode, router.sentence)
      : modeEntry("Router", "PPPoE", "unknown", "Router: mode dicek ulang oleh worker saat rotasi berjalan"),
  ];
  const retryMode: DeviceMode = step === "router" ? router.mode : oltMode;

  return (
    <div className="space-y-3">
      {d.olt ? (
        <ModeBanner effective={d.olt.effective} oltName={d.olt.name} />
      ) : (
        <DeviceNotice tone="warning">Layanan ini belum terhubung ke OLT (area belum punya port PON).</DeviceNotice>
      )}

      {rotation && (
        <DeviceNotice tone={ROTATION_STATUS[rotation.status].family === "danger" ? "danger" : "neutral"}>
          <div className="flex flex-wrap items-center gap-2">
            <b>Rotasi password PPPoE</b> <RotationBadge rotation={rotation} />
          </div>
          {rotation.status === "failed" && <p className="mt-1">{ROTATION_EXPLAIN.failed}.</p>}
          {rotation.status === "pending" && <p className="mt-1">Menunggu worker memasang password baru di ONU.</p>}
          {rotation.status === "onu_done" && <p className="mt-1">ONU sudah memakai password baru, router belum. Pelanggan bisa offline sampai langkah router selesai.</p>}
          {rotation.status === "onu_unsure" && (
            <p className="mt-1">
              Perintah sudah terkirim ke ONU tetapi hasilnya tidak terverifikasi, jadi ONU mungkin sudah memakai password baru. Periksa ONU, lalu ulangi langkah ONU
              (password yang sama). Rotasi ini tidak bisa dibatalkan.
            </p>
          )}
          {rotation.error && <p className="mt-1 text-xs">{rotation.error}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {step && (
              <>
                <ModeChip mode={retryMode} device={step === "router" ? (router.device ?? undefined) : oltName} />
                <Button size="sm" variant={writeActionVariant(retryMode)} loading={retry.isPending} onClick={() => retry.mutate(rotation.id)}>
                  <RefreshCw className="size-3.5" aria-hidden />{" "}
                  {writeActionLabel(retryMode, step === "router" ? "Ulangi langkah router" : "Ulangi langkah ONU", step === "router" ? "Simulasikan langkah router" : "Simulasikan langkah ONU")}
                </Button>
              </>
            )}
            {(rotation.status === "failed" || rotation.status === "pending") && (
              <Button size="sm" variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate(rotation.id)}>
                Batalkan rotasi
              </Button>
            )}
          </div>
        </DeviceNotice>
      )}

      <div className="flex flex-wrap gap-2">
        {!hasOnu ? (
          <Button size="sm" disabled={!d.olt} onClick={() => setDialog("provision")}>
            <PlugZap className="size-4" aria-hidden /> Daftarkan ONU
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" loading={detail.isPending} onClick={() => detail.mutate(undefined)}>
              <Gauge className="size-4" aria-hidden /> Detail & redaman
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("reboot")}>
              <Power className="size-4" aria-hidden /> Reboot ONU
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("wifi")}>
              <Wifi className="size-4" aria-hidden /> Ganti WiFi
            </Button>
            {!sharedPassword && (
              <Button size="sm" variant="outline" disabled={Boolean(rotation)} onClick={() => setDialog("rotate")}>
                <KeyRound className="size-4" aria-hidden /> Rotasi password PPPoE
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setDialog("remove")}>
              <Trash2 className="size-4" aria-hidden /> Hapus ONU
            </Button>
          </>
        )}
      </div>

      {d.runs.length > 0 && (
        <div>
          <SectionLabel>Riwayat aksi OLT</SectionLabel>
          <ul className="divide-y divide-outline rounded-control border border-outline" aria-label="Riwayat aksi OLT">
            {d.runs.slice(0, 5).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setRunId(r.id)}
                  aria-label={`Lihat hasil: ${r.label}, ${formatDateTime(r.createdAt)}`}
                  className="flex min-h-11 w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-raised"
                >
                  <span className="font-medium text-ink">{r.label}</span>
                  <RunStatusBadge status={r.status} />
                  <ModeBadge mode={r.mode} status={r.status} />
                  <span className="ml-auto text-xs text-ink-muted">{formatDateTime(r.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {runId && <RunDialog runId={runId} onClose={() => setRunId(null)} />}

      <Dialog open={dialog === "provision"} onClose={() => setDialog(null)} size="lg" title="Daftarkan ONU" description="Scan, pilih SN, pratinjau perintah, lalu jalankan.">
        {dialog === "provision" && <ProvisionFlow subscriptionId={subscriptionId} canReveal={canReveal} onDone={() => setDialog(null)} />}
      </Dialog>

      <Dialog
        open={dialog === "reboot"}
        onClose={() => setDialog(null)}
        dismissOnBackdrop
        title="Reboot ONU?"
        description="ONU dimulai ulang; pelanggan offline beberapa menit."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button variant={writeActionVariant(oltMode)} loading={reboot.isPending} onClick={() => reboot.mutate(undefined)}>
              {writeActionLabel(oltMode, "Reboot ONU", "Simulasikan reboot")}
            </Button>
          </>
        }
      >
        {d.olt ? <ModeBanner effective={d.olt.effective} oltName={d.olt.name} /> : <ModeStrip devices={undefined} />}
      </Dialog>

      <Dialog
        open={dialog === "wifi"}
        onClose={() => setDialog(null)}
        title="Ganti WiFi pelanggan"
        description="Kosongkan isian yang tidak ingin diubah. SSID tanpa spasi; password 8-63 karakter."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button variant={writeActionVariant(oltMode)} loading={doWifi.isPending} disabled={!wifi.ssid.trim() && !wifi.password} onClick={() => doWifi.mutate(undefined)}>
              {writeActionLabel(oltMode, "Ganti WiFi", "Simulasikan ganti WiFi")}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {d.olt ? <ModeBanner effective={d.olt.effective} oltName={d.olt.name} /> : <ModeStrip devices={undefined} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="SSID baru (opsional)">{(id) => <Input id={id} value={wifi.ssid} onChange={(e) => setWifi({ ...wifi, ssid: e.target.value })} maxLength={32} autoComplete="off" />}</Field>
            <Field label="Password WiFi baru (opsional)" hint="8-63 karakter.">
              {(id, describedBy) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  type="password"
                  autoComplete="new-password"
                  value={wifi.password}
                  onChange={(e) => setWifi({ ...wifi, password: e.target.value })}
                  maxLength={63}
                />
              )}
            </Field>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={dialog === "rotate"}
        onClose={() => setDialog(null)}
        title="Rotasi password PPPoE?"
        description="Urutan aman: password baru dipasang di ONU dulu, diverifikasi, baru router MikroTik menyusul."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button variant={writeActionVariant(chain.mode)} loading={rotate.isPending} onClick={() => rotate.mutate(undefined)}>
              {writeActionLabel(chain.mode, "Mulai rotasi", "Simulasikan rotasi")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <ModeStrip devices={chainStrip} />
          <p className="text-sm text-ink">
            <b>{chain.text}.</b> {chain.sentence}
          </p>
          <p className="text-sm text-ink-muted">
            Bila langkah router gagal, status menjadi &quot;ONU sudah, router belum&quot; dan bisa diulang dari sini.
          </p>
        </div>
      </Dialog>

      <Dialog
        open={dialog === "remove"}
        onClose={() => setDialog(null)}
        title="Hapus ONU dari OLT?"
        description="Hanya dari work order dismantle. Registrasi ONU dan konfigurasinya dihapus dari OLT."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button
              variant={oltMode === "dry_run" ? "primary" : "danger"}
              loading={remove.isPending}
              disabled={!removeForm.workOrderId || !removeForm.confirm.trim()}
              onClick={() => remove.mutate(undefined)}
            >
              {writeActionLabel(oltMode, "Hapus ONU", "Simulasikan hapus ONU")}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {d.olt ? <ModeBanner effective={d.olt.effective} oltName={d.olt.name} /> : <ModeStrip devices={undefined} />}
          {d.dismantleOrders.length === 0 ? (
            <DeviceNotice tone="warning">Belum ada work order dismantle yang berjalan untuk layanan ini. Buat WO dismantle dulu.</DeviceNotice>
          ) : (
            <Field label="Work order dismantle">
              {(id) => (
                <Select id={id} value={removeForm.workOrderId} onChange={(e) => setRemoveForm({ ...removeForm, workOrderId: e.target.value })}>
                  <option value="">Pilih work order dismantle</option>
                  {d.dismantleOrders.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.status})
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label={`Ketik ID pelanggan (${customerCode}) untuk konfirmasi`}>
            {(id) => <Input id={id} value={removeForm.confirm} onChange={(e) => setRemoveForm({ ...removeForm, confirm: e.target.value })} autoComplete="off" />}
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
