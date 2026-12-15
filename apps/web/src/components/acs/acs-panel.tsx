/**
 * Kartu "Perangkat (ACS)" di profil pelanggan (per layanan): inform terakhir, model/firmware, SSID, klien
 * terhubung dan status WAN dari GenieACS (TR-069), plus aksi segarkan, reboot, dan ganti WiFi lewat ACS.
 * Hanya tampil bila integrasi GenieACS menyala. Tugas tulis dry-run sampai owner menyalakan "Tugas tulis live".
 */
import { activeWifiClients, acsWifiBands, type AcsWifiBandChoice } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Power, Router as RouterIcon, Wifi } from "lucide-react";
import { useState } from "react";
import { Badge, Button, Dialog, ErrorBlock, Field, Input, Select } from "../ui";
import { api } from "../../lib/api";
import { ACS_KEYS, acsSubscriptionQuery, formatUptime, type AcsRun } from "../../lib/acs";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { AcsModeBadge, AcsRunDialog, AcsRunStatusBadge } from "./run-view";

const BAND_LABELS: Record<string, string> = { "2.4": "2,4 GHz", "5": "5 GHz", unknown: "?" };

export function AcsPanel({ subscriptionId }: { subscriptionId: string }) {
  const q = useQuery(acsSubscriptionQuery(subscriptionId));
  const [dialog, setDialog] = useState<"wifi" | "reboot" | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [wifi, setWifi] = useState<{ ssid: string; password: string; band: AcsWifiBandChoice }>({ ssid: "", password: "", band: "all" });

  const after = (run: AcsRun) => {
    setDialog(null);
    setRunId(run.id);
  };
  const post = (path: string, body?: unknown) => api<AcsRun>(`/acs/subscriptions/${subscriptionId}${path}`, { method: "POST", body });
  const refresh = useApiMutation({ fn: () => post("/refresh"), invalidate: [...ACS_KEYS], onSuccess: after });
  const reboot = useApiMutation({ fn: () => post("/reboot"), invalidate: [...ACS_KEYS], onSuccess: after });
  const doWifi = useApiMutation({
    fn: () => post("/wifi", { ssid: wifi.ssid.trim() || null, password: wifi.password || null, band: wifi.band }),
    invalidate: [...ACS_KEYS],
    onSuccess: (r) => {
      setWifi({ ssid: "", password: "", band: "all" });
      after(r);
    },
  });

  if (q.isPending) return null;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { enabled, device, runs, writeMode, wifiViaAcs } = q.data;
  if (!enabled) return null;

  const snap = device?.snapshot ?? null;
  const bands = snap ? acsWifiBands(snap.wifi) : [];
  const wan = snap?.wan.find((w) => w.kind === "pppoe") ?? snap?.wan[0] ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
          <RouterIcon className="size-4 text-slate-500" /> Perangkat (ACS)
        </p>
        <AcsModeBadge mode={writeMode} />
        {device?.stale && <Badge tone="amber">Inform basi</Badge>}
      </div>

      {!device ? (
        <p className="text-sm text-slate-500">Belum ada perangkat ACS yang tertaut ke layanan ini. Tautkan manual di NOC &gt; Perangkat ACS bila ONT sudah terhubung ke GenieACS.</p>
      ) : (
        <>
          <dl className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
            <Row label="Inform terakhir">{device.lastInformAt ? formatDateTime(device.lastInformAt) : "belum pernah"}</Row>
            <Row label="Model / firmware">
              {[device.manufacturer, device.productClass].filter(Boolean).join(" ") || "–"} · {device.softwareVersion ?? "–"}
            </Row>
            <Row label="Uptime ONT">{formatUptime(snap?.uptimeSec ?? null)}</Row>
            <Row label="SN">
              <span className="font-mono">{device.serialNumber ?? "–"}</span>
            </Row>
            <Row label="WAN">
              {wan ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <Badge tone={wan.connected ? "green" : "red"}>{wan.status ?? (wan.connected ? "Terhubung" : "Terputus")}</Badge>
                  {wan.username && <span className="font-mono text-xs">{wan.username}</span>}
                  {wan.externalIp && <span className="font-mono text-xs">{wan.externalIp}</span>}
                  {!wan.connected && wan.lastError && <span className="text-xs text-red-700">{wan.lastError}</span>}
                </span>
              ) : (
                "–"
              )}
            </Row>
            <Row label="Daya optik ONT">
              {snap?.optical ? `RX ${snap.optical.rxDbm ?? "–"} dBm · TX ${snap.optical.txDbm ?? "–"} dBm` : "tidak dilaporkan"}
            </Row>
            <Row label="SSID WiFi" wide>
              {snap && snap.wifi.length > 0 ? (
                <span className="flex flex-wrap gap-1.5">
                  {snap.wifi.map((w) => (
                    <Badge key={w.index} tone={w.enabled === false ? "slate" : "blue"}>
                      {w.ssid} · {BAND_LABELS[w.band]}
                      {w.enabled === false ? " (nonaktif)" : ""}
                    </Badge>
                  ))}
                </span>
              ) : (
                "–"
              )}
            </Row>
          </dl>

          <div>
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
              Klien terhubung ({snap?.hostCount ?? 0}, WiFi aktif {snap ? activeWifiClients(snap) : 0})
            </p>
            {snap && snap.hosts.length > 0 ? (
              <ul className="max-h-48 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200 text-sm">
                {snap.hosts.map((h, i) => (
                  <li key={`${h.mac ?? i}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
                    <span className="font-medium text-slate-800">{h.name ?? "(tanpa nama)"}</span>
                    <span className="font-mono text-xs text-slate-500">{h.ip ?? "–"}</span>
                    <span className="font-mono text-xs text-slate-400">{h.mac ?? ""}</span>
                    <Badge tone={h.medium === "wifi" ? "blue" : "slate"}>{h.medium === "wifi" ? "WiFi" : h.medium === "ethernet" ? "Kabel" : "Lain"}</Badge>
                    {h.active === false && <Badge tone="slate">tidak aktif</Badge>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">Tidak ada data klien (tekan Segarkan, atau ONT belum melaporkan).</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" loading={refresh.isPending} onClick={() => refresh.mutate(undefined)}>
              <RefreshCw className="size-3.5" /> Segarkan
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("reboot")}>
              <Power className="size-3.5" /> Reboot ONT (ACS)
            </Button>
            {wifiViaAcs ? (
              <Button size="sm" variant="outline" disabled={bands.length === 0} onClick={() => setDialog("wifi")}>
                <Wifi className="size-3.5" /> Ganti WiFi (ACS)
              </Button>
            ) : (
              <span className="self-center text-xs text-slate-500">Ganti WiFi saat ini lewat OLT (Pengaturan &gt; GenieACS).</span>
            )}
          </div>
        </>
      )}

      {runs.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-medium uppercase tracking-wide text-slate-500">Riwayat aksi ACS ({runs.length})</summary>
          <ul className="mt-1 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => setRunId(r.id)}>
                  {r.label}
                </button>
                <AcsRunStatusBadge status={r.status} />
                <AcsModeBadge mode={r.mode} />
                <span className="text-xs text-slate-500">
                  {r.actorLabel} · {formatDateTime(r.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {runId && <AcsRunDialog runId={runId} onClose={() => setRunId(null)} />}

      <Dialog
        open={dialog === "reboot"}
        onClose={() => setDialog(null)}
        title="Reboot ONT lewat ACS"
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button variant="danger" loading={reboot.isPending} onClick={() => reboot.mutate(undefined)}>Reboot</Button>
          </>
        }
      >
        <p className="text-sm text-slate-700">
          ONT akan restart dan internet pelanggan terputus beberapa menit.{" "}
          {writeMode === "live" ? <b>Mode LIVE: perintah benar-benar dikirim ke ONT.</b> : "Saat ini dry-run: tidak ada yang dikirim ke ONT."}
        </p>
      </Dialog>

      <Dialog
        open={dialog === "wifi"}
        onClose={() => setDialog(null)}
        title="Ganti WiFi lewat ACS"
        description="Hanya SSID dan password WiFi utama yang diubah. Kosongkan kolom yang tidak ingin diganti."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>Batal</Button>
            <Button loading={doWifi.isPending} disabled={!wifi.ssid.trim() && !wifi.password} onClick={() => doWifi.mutate(undefined)}>
              {writeMode === "live" ? "Kirim ke ONT" : "Jalankan (dry-run)"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Band">
            {(id) => (
              <Select id={id} value={wifi.band} onChange={(e) => setWifi({ ...wifi, band: e.target.value as AcsWifiBandChoice })}>
                <option value="all">Semua band ({bands.map((b) => BAND_LABELS[b]).join(" + ") || "–"})</option>
                {bands.map((b) => (
                  <option key={b} value={b}>{BAND_LABELS[b]}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="SSID baru" hint="Maksimal 32 karakter.">
            {(id) => <Input id={id} maxLength={32} value={wifi.ssid} onChange={(e) => setWifi({ ...wifi, ssid: e.target.value })} />}
          </Field>
          <Field label="Password WiFi baru" hint="8-63 karakter. Tidak ditampilkan lagi setelah dikirim.">
            {(id) => <Input id={id} type="password" autoComplete="new-password" maxLength={63} value={wifi.password} onChange={(e) => setWifi({ ...wifi, password: e.target.value })} />}
          </Field>
        </div>
      </Dialog>
    </div>
  );
}

function Row({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-slate-800">{children}</dd>
    </div>
  );
}
