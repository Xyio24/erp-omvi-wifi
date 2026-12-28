/**
 * Blok Pengaturan › Voucher hotspot: router bawaan, URL login/DNS di kartu, izin jual, komisi reseller, jarak baca
 * pemakaian. Memakai SettingsBlock dan bilah simpan per blok (hanya tampil bila ada perubahan); isian divalidasi
 * dengan skema @omvi/core yang sama dengan API, jadi alasan Simpan nonaktif tertulis di bilah.
 */
import { DEFAULT_HOTSPOT_SETTINGS, hotspotSettingsSchema, type HotspotSettings } from "@omvi/core";
import { useState } from "react";
import { blockDomId } from "../../components/settings/anchors";
import { BlockNote, SaveBar, SettingsBlock } from "../../components/settings/settings-layout";
import { Checkbox, Field, Input, Select, StatusTag } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import { sameJson } from "../../lib/same-json";
import type { RouterDevice } from "../../lib/types";

/** Alasan isian belum bisa disimpan (pesan pertama dari skema), atau null. Murni (diuji). */
export function hotspotSettingsProblem(d: HotspotSettings): string | null {
  const r = hotspotSettingsSchema.safeParse(d);
  if (r.success) return null;
  const issue = r.error.issues[0];
  const field = issue ? FIELD_LABELS[String(issue.path[0]) as keyof HotspotSettings] : undefined;
  return field ? `${field}: ${issue!.message}` : (issue?.message ?? "Isian belum valid");
}

const FIELD_LABELS: Record<keyof HotspotSettings, string> = {
  routerId: "Router bawaan",
  server: "Server hotspot",
  loginUrl: "URL halaman login",
  dnsName: "Nama DNS",
  cardNote: "Catatan di kartu",
  allowSaleUnsynced: "Izin jual",
  resellerCommissionPercent: "Komisi reseller",
  usageIntervalMinutes: "Baca pemakaian",
};

export function HotspotSettingsCard({ value, canEdit, routers }: { value: Partial<HotspotSettings> | undefined; canEdit: boolean; routers: RouterDevice[] }) {
  const initial: HotspotSettings = { ...DEFAULT_HOTSPOT_SETTINGS, ...value };
  const [d, setD] = useState<HotspotSettings>(initial);
  const dirty = !sameJson(d, initial);
  const set = <K extends keyof HotspotSettings>(k: K, v: HotspotSettings[K]) => setD((x) => ({ ...x, [k]: v }));
  const save = useApiMutation({
    fn: () => api("/settings/hotspot", { method: "PUT", body: d }),
    invalidate: [["settings"], ["hotspot"]],
    success: "Pengaturan voucher hotspot disimpan",
  });
  return (
    <SettingsBlock
      id={blockDomId("hotspot")}
      title="Voucher hotspot"
      description="Pengiriman voucher ke router mengikuti saklar global MikroTik dan izin live per router. SSID di kartu mengikuti template SSID dan nomor WhatsApp admin (Perusahaan)."
      status={
        initial.allowSaleUnsynced ? (
          <StatusTag meta={{ label: "Boleh jual sebelum di router", family: "warning" }} />
        ) : (
          <StatusTag meta={{ label: "Jual setelah ada di router", family: "success" }} />
        )
      }
      saveBar={
        canEdit && (
          <SaveBar
            blockKey="hotspot"
            dirty={dirty}
            saving={save.isPending}
            problem={hotspotSettingsProblem(d)}
            saveLabel="Simpan voucher hotspot"
            onSave={() => save.mutate(undefined)}
            onReset={() => setD(initial)}
          />
        )
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Router bawaan profil baru">
          {(id) => (
            <Select id={id} disabled={!canEdit} value={d.routerId ?? ""} onChange={(e) => set("routerId", e.target.value || null)}>
              <option value="">Pilih manual</option>
              {routers
                .filter((r) => r.active)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Server hotspot di router" hint="Kosong = “all”. Isi bila router punya beberapa server hotspot.">
          {(id, describedBy) => <Input id={id} aria-describedby={describedBy} disabled={!canEdit} value={d.server} onChange={(e) => set("server", e.target.value)} placeholder="hotspot-vlan999" />}
        </Field>
        <Field label="URL halaman login hotspot" hint="Untuk QR login otomatis di kartu, mis. http://wifi.contoh.test/login. Kosong = tanpa QR.">
          {(id, describedBy) => (
            <Input id={id} aria-describedby={describedBy} disabled={!canEdit} value={d.loginUrl} onChange={(e) => set("loginUrl", e.target.value)} placeholder="http://wifi.contoh.test/login" />
          )}
        </Field>
        <Field label="Nama DNS hotspot (dicetak di kartu)">
          {(id) => <Input id={id} disabled={!canEdit} value={d.dnsName} onChange={(e) => set("dnsName", e.target.value)} placeholder="wifi.contoh.test" />}
        </Field>
        <Field label="Catatan di kartu (maks. 120 karakter)" className="sm:col-span-2">
          {(id) => <Input id={id} disabled={!canEdit} maxLength={120} value={d.cardNote} onChange={(e) => set("cardNote", e.target.value)} />}
        </Field>
        <Field label="Komisi reseller (%)" hint="0 = tanpa komisi. Dihitung dari total penjualan yang menyebut reseller.">
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              type="number"
              min={0}
              max={50}
              disabled={!canEdit}
              value={d.resellerCommissionPercent}
              onChange={(e) => set("resellerCommissionPercent", Number(e.target.value))}
            />
          )}
        </Field>
        <Field label="Baca pemakaian dari router tiap (menit)" hint="0 = mati. Untuk menandai voucher aktif, habis, atau kedaluwarsa.">
          {(id, describedBy) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              type="number"
              min={0}
              max={1440}
              disabled={!canEdit}
              value={d.usageIntervalMinutes}
              onChange={(e) => set("usageIntervalMinutes", Number(e.target.value))}
            />
          )}
        </Field>
        <div className="space-y-1 sm:col-span-2">
          <Checkbox
            label="Izinkan menjual voucher yang belum terbukti ada di router"
            disabled={!canEdit}
            checked={d.allowSaleUnsynced}
            onChange={(e) => set("allowSaleUnsynced", e.target.checked)}
          />
          <BlockNote>Tidak disarankan: pelanggan bisa menerima kode yang belum aktif di router.</BlockNote>
        </div>
      </div>
    </SettingsBlock>
  );
}
