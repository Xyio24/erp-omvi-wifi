/** Kartu Pengaturan › Alarm NOC: debounce, korelasi, tiket otomatis, dan notifikasi grup NOC. */
import { ALARM_ACTION_SCOPES, ALARM_SCOPE_LABELS, DEFAULT_ALARM_SETTINGS, type AlarmSettings } from "@omvi/core";
import { Save } from "lucide-react";
import { useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Checkbox, Field, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { useApiMutation } from "../../lib/queries";

type Scope = (typeof ALARM_ACTION_SCOPES)[number];

function ScopeChecks({ label, hint, value, onChange, disabled }: { label: string; hint: string; value: Scope[]; onChange: (v: Scope[]) => void; disabled: boolean }) {
  return (
    <div className="space-y-1.5 sm:col-span-2">
      <p className="text-sm font-medium text-slate-700">{label}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {ALARM_ACTION_SCOPES.map((s) => (
          <Checkbox
            key={s}
            label={ALARM_SCOPE_LABELS[s]}
            disabled={disabled}
            checked={value.includes(s)}
            onChange={(e) => onChange(e.target.checked ? [...value, s] : value.filter((x) => x !== s))}
          />
        ))}
      </div>
      <p className="text-xs text-slate-500">{hint}</p>
    </div>
  );
}

export function AlarmSettingsCard({ value, canEdit }: { value: Partial<AlarmSettings> | undefined; canEdit: boolean }) {
  const initial: AlarmSettings = { ...DEFAULT_ALARM_SETTINGS, ...value };
  const [draft, setDraft] = useState<AlarmSettings>(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const save = useApiMutation({
    fn: () => api("/settings/alarms", { method: "PUT", body: draft }),
    invalidate: [["settings"], ["alarms"]],
    success: "Pengaturan alarm disimpan",
  });
  const num = (key: keyof AlarmSettings, label: string, min: number, max: number, hint?: string) => (
    <Field label={label} hint={hint}>
      {(id) => (
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          disabled={!canEdit}
          value={draft[key] as number}
          onChange={(e) => setDraft((d) => ({ ...d, [key]: Number(e.target.value) }))}
        />
      )}
    </Field>
  );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Alarm NOC</CardTitle>
          <p className="mt-1 text-sm text-slate-500">
            Mesin alarm membaca data poller NOC (aktifkan di kartu Poller NOC). Alarm ONU baru muncul setelah beberapa siklus poll berturut-turut dan padam setelah beberapa siklus baik, supaya
            gangguan putus-nyambung tidak membanjiri NOC. Bila banyak ONU di satu ODP/RK/PON LOS bersamaan, yang muncul satu alarm lokasi, bukan puluhan alarm ONU.
          </p>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Checkbox label="Mesin alarm aktif" disabled={!canEdit} checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} />
        </div>
        {num("debounceCycles", "Siklus sebelum alarm muncul", 1, 10, "Sampel baru berturut-turut yang bermasalah (bawaan 2).")}
        {num("clearCycles", "Siklus sebelum alarm padam", 1, 10, "Sampel baik berturut-turut (bawaan 2).")}
        {num("correlationPercent", "Ambang korelasi (%)", 50, 100, "Persentase ONU aktif yang LOS bersamaan agar ODP/RK/PON dinyatakan putus (bawaan 80).")}
        {num("minOnus", "Minimal ONU aktif", 2, 50, "Di bawah jumlah ini tidak ada korelasi, hanya alarm ONU.")}
        <ScopeChecks
          label="Tiket otomatis untuk lingkup"
          hint="Satu tiket per gangguan (alarm akar). Alarm ONU di bawahnya ikut tiket yang sama. Alarm dalam pemeliharaan terencana tidak dibuatkan tiket."
          value={draft.autoTicketScopes}
          onChange={(v) => setDraft((d) => ({ ...d, autoTicketScopes: v }))}
          disabled={!canEdit}
        />
        {num("autoTicketDelayMinutes", "Tunda tiket (menit)", 0, 1440, "Alarm harus terbuka selama ini sebelum tiket dibuat.")}
        <div className="flex items-end pb-1">
          <Checkbox
            label="Selesaikan tiket otomatis saat semua alarm pulih"
            disabled={!canEdit}
            checked={draft.autoResolveTicket}
            onChange={(e) => setDraft((d) => ({ ...d, autoResolveTicket: e.target.checked }))}
          />
        </div>
        <ScopeChecks
          label="Umumkan ke grup WhatsApp NOC untuk lingkup"
          hint="Pesan ALARM_NOC / ALARM_NOC_PULIH. Selama kirim otomatis WhatsApp mati, pesan menunggu di menu Pesan WhatsApp (status ditahan)."
          value={draft.notifyScopes}
          onChange={(v) => setDraft((d) => ({ ...d, notifyScopes: v }))}
          disabled={!canEdit}
        />
        {num("notifyMinIntervalMinutes", "Jeda minimal pesan per lokasi (menit)", 1, 1440, "Satu lokasi (mis. satu ODP) paling banyak satu pesan per jeda ini.")}
        {num("digestThreshold", "Ringkasan bila alarm sekaligus ≥", 2, 50, "Banyak alarm dalam satu siklus dikirim sebagai satu pesan ringkasan.")}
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
