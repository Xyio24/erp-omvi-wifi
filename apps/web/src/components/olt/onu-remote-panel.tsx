/**
 * Panel aksi OLT/ONU untuk satu layanan (tab Perangkat di profil pelanggan, halaman Provisioning):
 * daftarkan ONU, detail & redaman, reboot ONU, ganti WiFi, hapus ONU (hanya dari WO dismantle + ketik ID
 * pelanggan), dan rotasi password PPPoE. Semua lewat antrean worker; dry-run sampai owner mengaktifkan live.
 */
import { PPPOE_ROTATION_STATUS_LABELS, rotationRetryStep } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { Gauge, KeyRound, PlugZap, Power, RefreshCw, Trash2, Wifi } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, ErrorBlock, Field, Input, LoadingBlock, Select } from "../ui";
import { api } from "../../lib/api";
import { OLT_KEYS, subscriptionOltQuery, type OltRun, type Rotation } from "../../lib/olt";
import { usePppoeMode } from "../../lib/pppoe";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { ModeBanner, ProvisionFlow } from "./provision-flow";
import { ModeBadge, RunDialog, RunStatusBadge } from "./run-view";

export function RotationBadge({ rotation }: { rotation: Pick<Rotation, "status"> }) {
  const tone = rotation.status === "completed" ? "green" : rotation.status === "onu_done" ? "red" : rotation.status === "onu_unsure" ? "red" : rotation.status === "failed" ? "red" : rotation.status === "simulated" ? "amber" : "slate";
  return <Badge tone={tone}>{PPPOE_ROTATION_STATUS_LABELS[rotation.status]}</Badge>;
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

  if (q.isPending) return <LoadingBlock label="Memuat status OLT…" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const hasOnu = d.onuIndex !== null;
  const rotation = d.rotation?.open ? d.rotation : null;
  const step = rotation ? rotationRetryStep(rotation.status) : null;

  return (
    <div className="space-y-3">
      {d.olt ? <ModeBanner effective={d.olt.effective} oltName={d.olt.name} /> : <p className="text-sm text-amber-700">Layanan ini belum terhubung ke OLT (area belum punya port PON).</p>}

      {rotation && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <div className="flex flex-wrap items-center gap-2">
            <b>Rotasi password PPPoE</b> <RotationBadge rotation={rotation} />
          </div>
          {rotation.status === "onu_done" && <p className="mt-1">ONU sudah memakai password baru, router belum. Pelanggan bisa offline sampai langkah router selesai.</p>}
          {rotation.status === "onu_unsure" && <p className="mt-1">Perintah sudah terkirim ke ONU tetapi hasilnya tidak terverifikasi, jadi ONU mungkin sudah memakai password baru. Periksa ONU, lalu ulangi langkah ONU (password yang sama). Rotasi ini tidak bisa dibatalkan.</p>}
          {rotation.error && <p className="mt-1 text-xs">{rotation.error}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {step && (
              <Button size="sm" variant="danger" loading={retry.isPending} onClick={() => retry.mutate(rotation.id)}>
                <RefreshCw className="size-3.5" /> {step === "router" ? "Ulangi langkah router" : "Ulangi langkah ONU"}
              </Button>
            )}
            {(rotation.status === "failed" || rotation.status === "pending") && (
              <Button size="sm" variant="outline" loading={cancel.isPending} onClick={() => cancel.mutate(rotation.id)}>
                Batalkan rotasi
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!hasOnu ? (
          <Button size="sm" disabled={!d.olt} onClick={() => setDialog("provision")}>
            <PlugZap className="size-4" /> Daftarkan ONU
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" loading={detail.isPending} onClick={() => detail.mutate(undefined)}>
              <Gauge className="size-4" /> Detail & redaman
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("reboot")}>
              <Power className="size-4" /> Reboot ONU
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("wifi")}>
              <Wifi className="size-4" /> Ganti WiFi
            </Button>
            {!sharedPassword && (
              <Button size="sm" variant="outline" disabled={Boolean(rotation)} onClick={() => setDialog("rotate")}>
                <KeyRound className="size-4" /> Rotasi password PPPoE
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setDialog("remove")}>
              <Trash2 className="size-4" /> Hapus ONU
            </Button>
          </>
        )}
      </div>

      {d.runs.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Riwayat aksi OLT</p>
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {d.runs.slice(0, 5).map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => setRunId(r.id)} className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                  <span className="font-medium text-slate-800">{r.label}</span>
                  <RunStatusBadge status={r.status} />
                  <ModeBadge mode={r.mode} />
                  <span className="ml-auto text-xs text-slate-500">{formatDateTime(r.createdAt)}</span>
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
        title="Reboot ONU?"
        description="ONU dimulai ulang; pelanggan offline beberapa menit."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button loading={reboot.isPending} onClick={() => reboot.mutate(undefined)}>Reboot</Button>
          </>
        }
      >
        {d.olt && <ModeBanner effective={d.olt.effective} oltName={d.olt.name} />}
      </Dialog>

      <Dialog
        open={dialog === "wifi"}
        onClose={() => setDialog(null)}
        title="Ganti WiFi pelanggan"
        description="Kosongkan isian yang tidak ingin diubah. SSID tanpa spasi; password 8-63 karakter."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button loading={doWifi.isPending} disabled={!wifi.ssid.trim() && !wifi.password} onClick={() => doWifi.mutate(undefined)}>Terapkan</Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="SSID baru">{(id) => <Input id={id} value={wifi.ssid} onChange={(e) => setWifi({ ...wifi, ssid: e.target.value })} maxLength={32} />}</Field>
          <Field label="Password WiFi baru">{(id) => <Input id={id} type="password" autoComplete="new-password" value={wifi.password} onChange={(e) => setWifi({ ...wifi, password: e.target.value })} maxLength={63} />}</Field>
        </div>
      </Dialog>

      <Dialog
        open={dialog === "rotate"}
        onClose={() => setDialog(null)}
        title="Rotasi password PPPoE?"
        description="Urutan aman: password baru dipasang di ONU dulu, diverifikasi, baru router MikroTik menyusul."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button loading={rotate.isPending} onClick={() => rotate.mutate(undefined)}>Mulai rotasi</Button>
          </>
        }
      >
        {d.olt && <ModeBanner effective={d.olt.effective} oltName={d.olt.name} />}
        <p className="mt-3 text-sm text-slate-600">
          Rotasi nyata hanya berjalan bila OLT <b>dan</b> router sama-sama live; selain itu seluruh rantai disimulasikan dan dicatat. Bila langkah router gagal, status menjadi
          &quot;ONU sudah, router belum&quot; dan bisa diulang dari sini.
        </p>
      </Dialog>

      <Dialog
        open={dialog === "remove"}
        onClose={() => setDialog(null)}
        title="Hapus ONU dari OLT?"
        description="Hanya dari work order dismantle. Registrasi ONU dan konfigurasinya dihapus dari OLT."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button variant="danger" loading={remove.isPending} disabled={!removeForm.workOrderId || !removeForm.confirm.trim()} onClick={() => remove.mutate(undefined)}>Hapus ONU</Button>
          </>
        }
      >
        <div className="space-y-4">
          {d.olt && <ModeBanner effective={d.olt.effective} oltName={d.olt.name} />}
          {d.dismantleOrders.length === 0 ? (
            <p className="text-sm text-amber-700">Belum ada work order dismantle yang berjalan untuk layanan ini. Buat WO dismantle dulu.</p>
          ) : (
            <Field label="Work order dismantle">
              {(id) => (
                <Select id={id} value={removeForm.workOrderId} onChange={(e) => setRemoveForm({ ...removeForm, workOrderId: e.target.value })}>
                  <option value="">Pilih…</option>
                  {d.dismantleOrders.map((w) => (
                    <option key={w.id} value={w.id}>{w.code} ({w.status})</option>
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
