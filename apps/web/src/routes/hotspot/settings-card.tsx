/** Kartu Pengaturan › Voucher hotspot: router bawaan, URL login/DNS di kartu, izin jual, komisi reseller, jarak baca pemakaian. */
import { DEFAULT_HOTSPOT_SETTINGS, type HotspotSettings } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Field, Input, Select } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";
import type { RouterDevice } from "../../lib/types";

export function HotspotSettingsCard({ value, canEdit, routers }: { value: Partial<HotspotSettings> | undefined; canEdit: boolean; routers: RouterDevice[] }) {
  const initial: HotspotSettings = { ...DEFAULT_HOTSPOT_SETTINGS, ...value };
  const [d, setD] = useState<HotspotSettings>(initial);
  const dirty = JSON.stringify(d) !== JSON.stringify(initial);
  const set = <K extends keyof HotspotSettings>(k: K, v: HotspotSettings[K]) => setD((x) => ({ ...x, [k]: v }));
  const save = useApiMutation({
    fn: () => api("/settings/hotspot", { method: "PUT", body: d }),
    invalidate: [["settings"], ["hotspot"]],
    success: "Pengaturan voucher hotspot disimpan",
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Voucher hotspot</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Pengiriman voucher ke router mengikuti dry-run global MikroTik dan mode live per router. SSID di kartu mengikuti template SSID dan nomor WhatsApp admin (Perusahaan).
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="Router bawaan profil baru">
          {(id) => (
            <Select id={id} disabled={!canEdit} value={d.routerId ?? ""} onChange={(e) => set("routerId", e.target.value || null)}>
              <option value="">Pilih manual</option>
              {routers.filter((r) => r.active).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Server hotspot di router" hint="Kosong = “all”. Isi bila router punya beberapa server hotspot.">
          {(id) => <Input id={id} disabled={!canEdit} value={d.server} onChange={(e) => set("server", e.target.value)} placeholder="hotspot-vlan999" />}
        </Field>
        <Field label="URL halaman login hotspot" hint="Untuk QR login otomatis di kartu, mis. http://wifi.contoh.test/login. Kosong = tanpa QR.">
          {(id) => <Input id={id} disabled={!canEdit} value={d.loginUrl} onChange={(e) => set("loginUrl", e.target.value)} placeholder="http://wifi.contoh.test/login" />}
        </Field>
        <Field label="Nama DNS hotspot (dicetak di kartu)">
          {(id) => <Input id={id} disabled={!canEdit} value={d.dnsName} onChange={(e) => set("dnsName", e.target.value)} placeholder="wifi.contoh.test" />}
        </Field>
        <Field label="Catatan di kartu (maks. 120 karakter)" className="sm:col-span-2">
          {(id) => <Input id={id} disabled={!canEdit} maxLength={120} value={d.cardNote} onChange={(e) => set("cardNote", e.target.value)} />}
        </Field>
        <Field label="Komisi reseller (%)" hint="0 = tanpa komisi. Dihitung dari total penjualan yang menyebut reseller.">
          {(id) => <Input id={id} type="number" min={0} max={50} disabled={!canEdit} value={d.resellerCommissionPercent} onChange={(e) => set("resellerCommissionPercent", Number(e.target.value))} />}
        </Field>
        <Field label="Baca pemakaian dari router tiap (menit)" hint="0 = mati. Untuk menandai voucher aktif / habis / kedaluwarsa.">
          {(id) => <Input id={id} type="number" min={0} max={1440} disabled={!canEdit} value={d.usageIntervalMinutes} onChange={(e) => set("usageIntervalMinutes", Number(e.target.value))} />}
        </Field>
        <div className="sm:col-span-2">
          <Checkbox
            label="Izinkan menjual voucher yang belum terbukti ada di router (tidak disarankan; pelanggan bisa menerima kode yang belum aktif)"
            disabled={!canEdit}
            checked={d.allowSaleUnsynced}
            onChange={(e) => set("allowSaleUnsynced", e.target.checked)}
          />
        </div>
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
