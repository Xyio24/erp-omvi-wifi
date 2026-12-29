/**
 * Pengaturan > WhatsApp: laporan harian kestabilan koneksi ke grup NOC. Otomatis tiap 16.00 WIB (bisa dimatikan),
 * dan tombol "Kirim laporan sekarang" untuk laporan manual. Pesannya dibuat worker di antrean pesan grup NOC,
 * jadi mengikuti aturan yang sama dengan notifikasi alarm: selama kirim otomatis WhatsApp mati, pesan ditahan.
 */
import { DEFAULT_NOC_REPORT_SETTINGS, type NocReportSettings } from "@omvi/core";
import { useState } from "react";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";
import { Button, Checkbox, StatusTag } from "../ui";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

export const NOC_REPORT_BLOCK_KEY = "noc_report";

export function NocReportCard({
  value,
  canEdit,
  canSend,
  autoSendOn,
}: {
  value: Partial<NocReportSettings> | undefined;
  /** Mengubah jadwal otomatis: Owner dan Super Admin. */
  canEdit: boolean;
  /** Mengirim laporan manual: Admin, NOC, Owner, Super Admin. */
  canSend: boolean;
  /** Kirim otomatis WhatsApp menyala? Bila tidak, laporan tertahan di antrean pesan. */
  autoSendOn: boolean;
}) {
  const initial: NocReportSettings = { ...DEFAULT_NOC_REPORT_SETTINGS, ...value };
  const [draft, setDraft] = useState<NocReportSettings>(initial);
  const dirty = !sameJson(draft, initial);

  const save = useApiMutation({
    fn: () => api(`/settings/${NOC_REPORT_BLOCK_KEY}`, { method: "PUT", body: draft }),
    invalidate: [["settings"]],
    success: "Pengaturan laporan harian disimpan",
  });
  const send = useApiMutation({
    fn: () => api("/noc-report/send", { method: "POST" }),
    invalidate: [["messages"]],
    success: autoSendOn
      ? "Laporan sedang disusun. Pesannya muncul di Pesan WhatsApp lalu dikirim ke grup NOC."
      : "Laporan sedang disusun. Kirim otomatis WhatsApp masih mati, jadi pesannya muncul di Pesan WhatsApp dengan status Ditahan.",
  });

  return (
    <SettingsBlock
      id={blockDomId(NOC_REPORT_BLOCK_KEY)}
      title="Laporan harian NOC"
      description="Ringkasan kestabilan koneksi semua pelanggan selama 24 jam terakhir: persentase online, gangguan, pelanggan yang sering putus, redaman ONU, dan tiket otomatis. Dikirim ke grup NOC tanpa nama dan nomor pelanggan."
      status={<StatusTag meta={initial.enabled ? { label: "Terjadwal 16.00 WIB", family: "success" } : { label: "Jadwal mati", family: "neutral" }} />}
      saveBar={canEdit && <SaveBar blockKey={NOC_REPORT_BLOCK_KEY} dirty={dirty} saving={save.isPending} onSave={() => save.mutate(undefined)} onReset={() => setDraft(initial)} />}
    >
      <div className="space-y-4">
        <Checkbox label="Kirim otomatis setiap hari pukul 16.00 WIB" checked={draft.enabled} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
        {canSend && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" loading={send.isPending} onClick={() => send.mutate(undefined)}>
              Kirim laporan sekarang
            </Button>
            <span className="text-sm text-ink-muted">Berlaku untuk 24 jam terakhir sampai saat ini, tidak mengubah jadwal.</span>
          </div>
        )}
        {!autoSendOn && (
          <BlockNote>Kirim otomatis WhatsApp masih mati. Laporan tetap dibuat dan tampil di Pesan WhatsApp dengan status Ditahan sampai kirim otomatis dinyalakan.</BlockNote>
        )}
        <BlockNote>Grup tujuan diatur di blok Grup NOC. Bila Chat ID belum diisi, laporan dilewati dan tercatat di log worker.</BlockNote>
        {!canEdit && <BlockNote>Hanya Owner dan Super Admin yang dapat mengubah jadwal otomatis.</BlockNote>}
      </div>
    </SettingsBlock>
  );
}
