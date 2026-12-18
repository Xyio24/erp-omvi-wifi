/**
 * Kartu "Perangkat (ACS)" di profil pelanggan (per layanan): inform terakhir, model/firmware, SSID, klien
 * terhubung dan status WAN dari GenieACS (TR-069), plus aksi segarkan, reboot, dan ganti WiFi lewat ACS.
 * Hanya tampil bila integrasi GenieACS menyala. Tugas tulis disimulasikan sampai owner menyalakan "Tugas tulis live";
 * tombol aksi tulis menyebut modenya ("Reboot ONT (LIVE)" lawan "Simulasikan reboot ONT").
 */
import { activeWifiClients, acsWifiBands, type AcsWifiBandChoice } from "@omvi/core";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Power, Router as RouterIcon, Wifi } from "lucide-react";
import { useState } from "react";
import { Button, Dialog, ErrorBlock, FactList, Field, Input, LoadingState, ModeChip, ModeStrip, Select, StatusTag } from "../ui";
import { api } from "../../lib/api";
import { ACS_KEYS, acsSubscriptionQuery, formatUptime, type AcsRun } from "../../lib/acs";
import { useApiMutation } from "../../lib/queries";
import { formatDateTime } from "../../lib/utils";
import { DeviceNotice, SectionLabel, TAP_LINK } from "../olt/device-notice";
import { writeActionLabel, writeActionVariant } from "../olt/modes";
import { acsMode, acsModeEntry } from "./modes";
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

  if (q.isPending) return <LoadingState label="Memuat perangkat ACS…" className="py-3" />;
  if (q.isError) return <ErrorBlock error={q.error} onRetry={() => void q.refetch()} />;
  const { enabled, device, runs, writeMode, wifiViaAcs } = q.data;
  if (!enabled) return null;

  const mode = acsMode(writeMode);
  const snap = device?.snapshot ?? null;
  const bands = snap ? acsWifiBands(snap.wifi) : [];
  const wan = snap?.wan.find((w) => w.kind === "pppoe") ?? snap?.wan[0] ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink">
          <RouterIcon className="size-4 text-ink-muted" aria-hidden /> Perangkat (ACS)
        </p>
        <ModeChip mode={mode} device="GenieACS" />
        {device?.stale && <StatusTag meta={{ label: "Inform basi", family: "warning" }} />}
      </div>

      {!device ? (
        <p className="text-sm text-ink-muted">
          Belum ada perangkat ACS yang tertaut ke layanan ini. Tautkan manual di NOC &gt; Perangkat ACS bila ONT sudah terhubung ke GenieACS.
        </p>
      ) : (
        <>
          <FactList
            layout="stack"
            facts={[
              { label: "Inform terakhir", value: device.lastInformAt ? formatDateTime(device.lastInformAt) : "belum pernah" },
              {
                label: "Model / firmware",
                value: `${[device.manufacturer, device.productClass].filter(Boolean).join(" ") || "–"} · ${device.softwareVersion ?? "–"}`,
              },
              { label: "Uptime ONT", value: formatUptime(snap?.uptimeSec ?? null) },
              { label: "SN", value: device.serialNumber, mono: true },
              {
                label: "WAN",
                value: wan ? (
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <StatusTag meta={{ label: wan.status ?? (wan.connected ? "Terhubung" : "Terputus"), family: wan.connected ? "success" : "danger" }} />
                    {wan.username && <span className="font-mono text-xs">{wan.username}</span>}
                    {wan.externalIp && <span className="font-mono text-xs">{wan.externalIp}</span>}
                    {!wan.connected && wan.lastError && <span className="text-xs text-danger">{wan.lastError}</span>}
                  </span>
                ) : null,
              },
              {
                label: "Daya optik ONT",
                value: snap?.optical ? (
                  <span className="tabular-nums">
                    RX {snap.optical.rxDbm ?? "–"} dBm · TX {snap.optical.txDbm ?? "–"} dBm
                  </span>
                ) : (
                  "tidak dilaporkan"
                ),
              },
              {
                label: "SSID WiFi",
                value:
                  snap && snap.wifi.length > 0 ? (
                    <span className="flex flex-wrap gap-1.5">
                      {snap.wifi.map((w) => (
                        <StatusTag
                          key={w.index}
                          meta={{
                            label: `${w.ssid} · ${BAND_LABELS[w.band]}${w.enabled === false ? " (nonaktif)" : ""}`,
                            family: w.enabled === false ? "neutral" : "info",
                          }}
                        />
                      ))}
                    </span>
                  ) : null,
              },
            ]}
          />

          <div>
            <SectionLabel>
              Klien terhubung ({snap?.hostCount ?? 0}, WiFi aktif {snap ? activeWifiClients(snap) : 0})
            </SectionLabel>
            {snap && snap.hosts.length > 0 ? (
              <ul
                tabIndex={0}
                aria-label="Klien terhubung"
                className="max-h-48 divide-y divide-outline overflow-auto rounded-control border border-outline text-sm"
              >
                {snap.hosts.map((h, i) => (
                  <li key={`${h.mac ?? i}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
                    <span className="font-medium text-ink">{h.name ?? "(tanpa nama)"}</span>
                    <span className="font-mono text-xs text-ink-muted">{h.ip ?? "–"}</span>
                    <span className="font-mono text-xs text-ink-muted">{h.mac ?? ""}</span>
                    <StatusTag meta={{ label: h.medium === "wifi" ? "WiFi" : h.medium === "ethernet" ? "Kabel" : "Lain", family: "neutral" }} />
                    {h.active === false && <StatusTag meta={{ label: "tidak aktif", family: "neutral" }} />}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-muted">Tidak ada data klien (tekan Segarkan, atau ONT belum melaporkan).</p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" loading={refresh.isPending} onClick={() => refresh.mutate(undefined)}>
              <RefreshCw className="size-3.5" aria-hidden /> Segarkan
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog("reboot")}>
              <Power className="size-3.5" aria-hidden /> Reboot ONT (ACS)
            </Button>
            {wifiViaAcs ? (
              <Button size="sm" variant="outline" disabled={bands.length === 0} onClick={() => setDialog("wifi")}>
                <Wifi className="size-3.5" aria-hidden /> Ganti WiFi (ACS)
              </Button>
            ) : (
              <span className="self-center text-xs text-ink-muted">Ganti WiFi saat ini lewat OLT (Pengaturan &gt; GenieACS).</span>
            )}
          </div>
        </>
      )}

      {runs.length > 0 && (
        <details>
          <summary className="text-sm font-medium text-ink pointer-coarse:py-3">Riwayat aksi ACS ({runs.length})</summary>
          <ul className="mt-1 divide-y divide-outline rounded-control border border-outline text-sm">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <button type="button" className={TAP_LINK} onClick={() => setRunId(r.id)} aria-label={`Lihat hasil ${r.label}, ${formatDateTime(r.createdAt)}`}>
                  {r.label}
                </button>
                <AcsRunStatusBadge status={r.status} />
                <AcsModeBadge mode={r.mode} status={r.status} />
                <span className="text-xs text-ink-muted">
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
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button variant={mode === "dry_run" ? "primary" : "danger"} loading={reboot.isPending} onClick={() => reboot.mutate(undefined)}>
              {writeActionLabel(mode, "Reboot ONT", "Simulasikan reboot ONT")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <ModeStrip devices={[acsModeEntry(writeMode)]} />
          <p className="text-sm text-ink">
            {mode === "dry_run"
              ? "Simulasi: tidak ada yang dikirim ke ONT; hasilnya hanya dicatat."
              : "ONT akan restart dan internet pelanggan terputus beberapa menit."}
          </p>
        </div>
      </Dialog>

      <Dialog
        open={dialog === "wifi"}
        onClose={() => setDialog(null)}
        title="Ganti WiFi lewat ACS"
        description="Hanya SSID dan password WiFi utama yang diubah. Kosongkan kolom yang tidak ingin diganti."
        footer={
          <>
            <Button variant="outline" onClick={() => setDialog(null)}>
              Batal
            </Button>
            <Button variant={writeActionVariant(mode)} loading={doWifi.isPending} disabled={!wifi.ssid.trim() && !wifi.password} onClick={() => doWifi.mutate(undefined)}>
              {writeActionLabel(mode, "Ganti WiFi", "Simulasikan ganti WiFi")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <ModeStrip devices={[acsModeEntry(writeMode)]} />
          {mode === "live" && <DeviceNotice tone="warning">Perangkat pelanggan yang memakai WiFi ini akan terputus dan perlu masuk ulang dengan data baru.</DeviceNotice>}
          <Field label="Band">
            {(id) => (
              <Select id={id} value={wifi.band} onChange={(e) => setWifi({ ...wifi, band: e.target.value as AcsWifiBandChoice })}>
                <option value="all">Semua band ({bands.map((b) => BAND_LABELS[b]).join(" + ") || "–"})</option>
                {bands.map((b) => (
                  <option key={b} value={b}>
                    {BAND_LABELS[b]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="SSID baru (opsional)" hint="Maksimal 32 karakter.">
            {(id, describedBy) => <Input id={id} aria-describedby={describedBy} maxLength={32} value={wifi.ssid} onChange={(e) => setWifi({ ...wifi, ssid: e.target.value })} />}
          </Field>
          <Field label="Password WiFi baru (opsional)" hint="8-63 karakter. Tidak ditampilkan lagi setelah dikirim.">
            {(id, describedBy) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                type="password"
                autoComplete="new-password"
                maxLength={63}
                value={wifi.password}
                onChange={(e) => setWifi({ ...wifi, password: e.target.value })}
              />
            )}
          </Field>
        </div>
      </Dialog>
    </div>
  );
}
