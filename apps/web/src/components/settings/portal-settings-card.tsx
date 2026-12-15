/** Kartu Pengaturan › Portal pelanggan (/portal): nonaktif bawaan; nonaktif = /portal menjawab 404. */
import { DEFAULT_PORTAL_SETTINGS, type PortalSettings } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox } from "../ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

export function PortalSettingsCard({ value, canEdit }: { value: Partial<PortalSettings> | undefined; canEdit: boolean }) {
  const initial: PortalSettings = { ...DEFAULT_PORTAL_SETTINGS, ...value };
  const [draft, setDraft] = useState<PortalSettings>(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useApiMutation({
    fn: () => api("/settings/portal", { method: "PUT", body: draft }),
    invalidate: [["settings"]],
    success: "Portal pelanggan disimpan",
  });
  const set = (patch: Partial<PortalSettings>) => setDraft((d) => ({ ...d, ...patch }));
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Portal pelanggan</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Halaman /portal untuk pelanggan: lihat tagihan, riwayat bayar, lapor gangguan, dan ganti WiFi. Selama dinonaktifkan, /portal dan /api/portal menjawab 404.
            Kode OTP hanya terkirim bila kirim otomatis WhatsApp aktif; selama belum, staf membuat link login dari profil pelanggan.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        <Checkbox label="Portal pelanggan aktif" checked={draft.enabled} disabled={!canEdit} onChange={(e) => set({ enabled: e.target.checked })} />
        <Checkbox label="Kirim kode login (OTP) lewat WhatsApp" checked={draft.otpViaWhatsapp} disabled={!canEdit} onChange={(e) => set({ otpViaWhatsapp: e.target.checked })} />
        <Checkbox label="Pelanggan boleh lapor gangguan" checked={draft.allowTicket} disabled={!canEdit} onChange={(e) => set({ allowTicket: e.target.checked })} />
        <Checkbox label="Pelanggan boleh ganti nama/password WiFi" checked={draft.allowWifiChange} disabled={!canEdit} onChange={(e) => set({ allowWifiChange: e.target.checked })} />
        {canEdit && (
          <div className="flex justify-end sm:col-span-2">
            <Button size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(undefined)}>
              <Save className="size-3.5" /> Simpan
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
