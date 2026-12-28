/** Blok Pengaturan › Portal pelanggan (/portal): nonaktif bawaan; nonaktif = /portal menjawab 404. */
import { DEFAULT_PORTAL_SETTINGS, type PortalSettings } from "@omvi/core";
import { useState } from "react";
import { Checkbox, StatusTag } from "../ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";
import { blockDomId } from "./anchors";
import { BlockNote, SaveBar, SettingsBlock } from "./settings-layout";

export function PortalSettingsCard({ value, canEdit }: { value: Partial<PortalSettings> | undefined; canEdit: boolean }) {
  const initial: PortalSettings = { ...DEFAULT_PORTAL_SETTINGS, ...value };
  const [draft, setDraft] = useState<PortalSettings>(initial);
  const dirty = !sameJson(draft, initial);
  const save = useApiMutation({
    fn: () => api("/settings/portal", { method: "PUT", body: draft }),
    invalidate: [["settings"], ["go-live"]],
    success: "Portal pelanggan disimpan",
  });
  const set = (patch: Partial<PortalSettings>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <SettingsBlock
      id={blockDomId("portal")}
      title="Portal pelanggan"
      description="Pelanggan melihat tagihan, riwayat bayar, lapor gangguan, dan ganti WiFi. Selama dinonaktifkan, /portal dan /api/portal menjawab 404. Kode OTP hanya terkirim bila kirim otomatis WhatsApp aktif; selama belum, staf membuat link login dari profil pelanggan."
      status={<StatusTag meta={initial.enabled ? { label: "Aktif", family: "success" } : { label: "Nonaktif", family: "neutral" }} />}
      saveBar={canEdit && <SaveBar blockKey="portal" dirty={dirty} saving={save.isPending} onSave={() => save.mutate(undefined)} onReset={() => setDraft(initial)} />}
    >
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        <Checkbox label="Portal pelanggan aktif" checked={draft.enabled} disabled={!canEdit} onChange={(e) => set({ enabled: e.target.checked })} />
        <Checkbox label="Kirim kode login (OTP) lewat WhatsApp" checked={draft.otpViaWhatsapp} disabled={!canEdit} onChange={(e) => set({ otpViaWhatsapp: e.target.checked })} />
        <Checkbox label="Pelanggan boleh lapor gangguan" checked={draft.allowTicket} disabled={!canEdit} onChange={(e) => set({ allowTicket: e.target.checked })} />
        <Checkbox label="Pelanggan boleh ganti nama/password WiFi" checked={draft.allowWifiChange} disabled={!canEdit} onChange={(e) => set({ allowWifiChange: e.target.checked })} />
      </div>
      {!canEdit && <BlockNote className="mt-4">Hanya Owner / Super Admin yang dapat mengubah pengaturan portal.</BlockNote>}
    </SettingsBlock>
  );
}
