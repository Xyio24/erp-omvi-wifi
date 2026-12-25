/**
 * Zona saklar live di Pengaturan > Jaringan & pengaman: dry-run MikroTik, dry-run OLT ZTE, dan tugas tulis ACS.
 * Setiap baris menulis keadaannya dengan kata-kata ("Router TIDAK diubah"), bukan hanya warna, dan mengubahnya
 * lewat satu tombol: membuka saklar = tombol merah + konfirmasi merusak dengan mode LIVE; kembali ke simulasi =
 * tombol biasa tanpa konfirmasi (selalu aman). Nilai lain di kunci setting yang sama ikut dikirim apa adanya.
 *
 * Saklar global ini syarat perlu, bukan cukup: router/OLT baru benar-benar diubah bila mode live perangkatnya juga
 * menyala (Router MikroTik, Topologi). Mode efektif per perangkat diambil dari /api/system/device-modes yang memang
 * boleh dibaca peran halaman ini (owner, super admin, admin, NOC).
 */
import { DEFAULT_GENIEACS_SETTINGS } from "@omvi/core";
import type { ReactNode } from "react";
import { api } from "../../lib/api";
import type { DeviceModes } from "../../lib/device-modes";
import { useApiMutation } from "../../lib/queries";
import { Button, ModeChip, StatusGlyph } from "../ui";
import { useConfirm } from "../ui/confirm-dialog";
import { DANGER_ZONE_ID } from "./anchors";
import { BlockNote, SettingsBlock } from "./settings-layout";

type SettingValue = Record<string, unknown> | undefined;

export interface LiveSwitchesProps {
  mikrotik: SettingValue;
  zte: SettingValue;
  genieacs: SettingValue;
  canEdit: boolean;
  /** Mode efektif per perangkat; undefined = belum/tidak tersedia. */
  deviceModes: DeviceModes | undefined;
}

/** Keadaan satu saklar dalam kata-kata. Murni (diuji). */
export function liveSwitchState(kind: "router" | "olt" | "acs", open: boolean): { title: string; sentence: string } {
  const device = kind === "router" ? "Router" : kind === "olt" ? "OLT" : "ONT lewat ACS";
  if (!open) {
    return {
      title: `${device} TIDAK diubah`,
      sentence:
        kind === "acs"
          ? "Reboot dan ganti WiFi lewat ACS hanya dicatat sebagai simulasi."
          : `Semua perintah tulis ke ${kind === "router" ? "router" : "OLT"} hanya dicatat sebagai simulasi, apa pun mode live perangkatnya.`,
    };
  }
  return {
    title: kind === "acs" ? "ONT DIUBAH sungguhan lewat ACS" : `${device} dengan mode live DIUBAH sungguhan`,
    sentence:
      kind === "acs"
        ? "Reboot dan ganti WiFi lewat ACS benar-benar dikirim ke ONT pelanggan."
        : `Perintah tulis dikirim ke ${kind === "router" ? "router" : "OLT"} yang mode live-nya menyala. Perangkat lain tetap simulasi.`,
  };
}

function SwitchRow({
  label,
  open,
  kind,
  devices,
  canEdit,
  pending,
  onOpen,
  onClose,
  openLabel,
  extra,
}: {
  label: string;
  open: boolean;
  kind: "router" | "olt" | "acs";
  devices: ReactNode;
  canEdit: boolean;
  pending: boolean;
  onOpen: () => void;
  onClose: () => void;
  openLabel: string;
  extra?: ReactNode;
}) {
  const state = liveSwitchState(kind, open);
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-sm font-medium text-ink">{label}</p>
        <p className="mt-1 flex items-center gap-2 text-base font-semibold text-ink">
          {open ? <StatusGlyph shape="square" className="text-danger" /> : <StatusGlyph shape="ring" className="text-ink-muted" />}
          {state.title}
        </p>
        <p className="mt-0.5 text-sm text-ink-muted">{state.sentence}</p>
        {devices && <div className="mt-2 flex flex-wrap items-center gap-1.5">{devices}</div>}
        {extra}
      </div>
      {canEdit &&
        (open ? (
          <Button size="sm" variant="outline" loading={pending} onClick={onClose}>
            Kembali ke simulasi
          </Button>
        ) : (
          <Button size="sm" variant="danger" loading={pending} onClick={onOpen}>
            {openLabel}
          </Button>
        ))}
    </li>
  );
}

export function LiveSwitchesBlock({ mikrotik, zte, genieacs, canEdit, deviceModes }: LiveSwitchesProps) {
  const { confirm } = useConfirm();
  const mk = { dryRun: true, defaultRouterId: null, writeRateLimitPerMinute: 60, ...mikrotik };
  const olt = { dryRun: true, ...zte };
  const acs = { ...DEFAULT_GENIEACS_SETTINGS, ...genieacs };
  const routerOpen = mk.dryRun === false;
  const oltOpen = olt.dryRun === false;
  const acsOpen = acs.liveWrites === true;

  const put = useApiMutation({
    fn: ({ key, body }: { key: "mikrotik" | "zte" | "genieacs"; body: Record<string, unknown> }) => api(`/settings/${key}`, { method: "PUT", body }),
    invalidate: [["settings"], ["network"], ["system", "device-modes"], ["acs"], ["go-live"]],
    success: "Saklar disimpan",
  });
  const pendingKey = put.isPending ? put.variables?.key : undefined;

  const liveRouters = deviceModes?.routers.filter((r) => r.liveMode) ?? [];
  const liveOlts = deviceModes?.olts.filter((o) => o.effectiveMode === "live") ?? [];

  async function openRouter() {
    const names = liveRouters.map((r) => r.name).join(", ");
    const ok = await confirm({
      title: "Izinkan perintah tulis ke router?",
      message: `Isolir, buka isolir, dan sinkron secret akan benar-benar mengubah router yang mode live-nya menyala${names ? ` (sekarang: ${names})` : " (sekarang belum ada)"}.`,
      confirmLabel: "Izinkan tulis ke router",
      destructive: true,
      mode: { live: true, device: names || "router dengan mode live" },
    });
    if (ok) put.mutate({ key: "mikrotik", body: { ...mk, dryRun: false } });
  }
  async function openOlt() {
    const names = deviceModes?.olts.map((o) => o.name).join(", ");
    const ok = await confirm({
      title: "Izinkan perintah tulis ke OLT?",
      message: `Provisioning, reboot, ganti WiFi, hapus ONU, dan rotasi password PPPoE akan benar-benar mengubah OLT yang mode live-nya menyala${names ? ` (OLT terdaftar: ${names})` : ""}.`,
      confirmLabel: "Izinkan tulis ke OLT",
      destructive: true,
      mode: { live: true, device: "OLT dengan mode live" },
    });
    if (ok) put.mutate({ key: "zte", body: { ...olt, dryRun: false } });
  }
  async function openAcs() {
    const ok = await confirm({
      title: "Nyalakan tugas tulis live ACS?",
      message: "Reboot dan ganti WiFi lewat ACS akan BENAR-BENAR dikirim ke ONT pelanggan.",
      confirmLabel: "Nyalakan tugas tulis ACS",
      destructive: true,
      mode: { live: true, device: "ONT lewat GenieACS" },
    });
    if (ok) put.mutate({ key: "genieacs", body: { ...acs, liveWrites: true } });
  }

  const routerChips = deviceModes ? (
    deviceModes.routers.length === 0 ? (
      <BlockNote>Belum ada router terdaftar.</BlockNote>
    ) : (
      deviceModes.routers.map((r) => <ModeChip key={r.id} mode={routerOpen && r.liveMode ? "live" : "dry_run"} device={r.name} />)
    )
  ) : (
    <ModeChip mode="unknown" />
  );
  const oltChips = deviceModes ? (
    deviceModes.olts.length === 0 ? (
      <BlockNote>Belum ada OLT terdaftar.</BlockNote>
    ) : (
      deviceModes.olts.map((o) => <ModeChip key={o.id} mode={o.effectiveMode} device={o.name} />)
    )
  ) : (
    <ModeChip mode="unknown" />
  );

  return (
    <SettingsBlock
      id={DANGER_ZONE_ID}
      title="Saklar perangkat live"
      description="Menentukan apakah aksi ERP benar-benar mengubah router, OLT, dan ONT pelanggan. Bawaan semuanya simulasi. Buka saklar hanya setelah prasyarat di docs/mikrotik.md dan docs/genieacs.md selesai dan simulasi sudah diuji."
      className="border-danger"
    >
      <ul className="divide-y divide-outline">
        <SwitchRow
          label="MikroTik (aksi jaringan)"
          kind="router"
          open={routerOpen}
          devices={routerChips}
          canEdit={canEdit}
          pending={pendingKey === "mikrotik"}
          onOpen={() => void openRouter()}
          onClose={() => put.mutate({ key: "mikrotik", body: { ...mk, dryRun: true } })}
          openLabel="Izinkan tulis ke router"
          extra={
            routerOpen && liveRouters.length === 0 ? (
              <BlockNote className="mt-2">Belum ada router dengan mode live, jadi sampai itu dinyalakan di menu Router MikroTik tidak ada yang berubah.</BlockNote>
            ) : null
          }
        />
        <SwitchRow
          label="OLT ZTE (provisioning dan aksi ONU)"
          kind="olt"
          open={oltOpen}
          devices={oltChips}
          canEdit={canEdit}
          pending={pendingKey === "zte"}
          onOpen={() => void openOlt()}
          onClose={() => put.mutate({ key: "zte", body: { ...olt, dryRun: true } })}
          openLabel="Izinkan tulis ke OLT"
          extra={
            <BlockNote className="mt-2">
              Scan ONU baru dan tes koneksi tetap membaca OLT dalam kedua keadaan. Ini satu-satunya saklar global untuk OLT; mode live per OLT ada di Topologi FTTH.
              {oltOpen && liveOlts.length === 0 ? " Belum ada OLT dengan mode live." : ""}
            </BlockNote>
          }
        />
        <SwitchRow
          label="GenieACS (tugas tulis ke ONT)"
          kind="acs"
          open={acsOpen}
          devices={acs.enabled ? null : <BlockNote>Integrasi GenieACS belum aktif; saklar ini baru berpengaruh setelah diaktifkan di blok GenieACS.</BlockNote>}
          canEdit={canEdit}
          pending={pendingKey === "genieacs"}
          onOpen={() => void openAcs()}
          onClose={() => put.mutate({ key: "genieacs", body: { ...acs, liveWrites: false } })}
          openLabel="Nyalakan tugas tulis ACS"
        />
      </ul>
      {!canEdit && <BlockNote className="mt-4">Hanya Owner / Super Admin yang dapat mengubah saklar ini. Perubahan tercatat di audit log.</BlockNote>}
    </SettingsBlock>
  );
}
